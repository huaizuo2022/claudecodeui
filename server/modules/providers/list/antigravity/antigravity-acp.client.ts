import type { ChildProcess } from 'node:child_process';
import readline from 'node:readline';

import spawn from 'cross-spawn';

import type { AnyRecord } from '@/shared/types.js';
import { readObjectRecord, readOptionalString, stripAnsiSequences } from '@/shared/utils.js';

/** Default timeout for short ACP control RPC calls (`initialize`, `session/new`, `session/set_config_option`). */
const DEFAULT_CONTROL_TIMEOUT_MS = 60_000;

/**
 * Longer timeout for `session/load`, which replays full Antigravity brain
 * transcripts (including large image/tool histories) before acknowledging.
 */
const DEFAULT_LOAD_SESSION_TIMEOUT_MS = 180_000;

/** Grace period after SIGTERM before forcing SIGKILL on an ACP subprocess. */
const CLOSE_KILL_GRACE_MS = 3_000;

/** Max stderr tail retained to explain unexpected ACP exits. */
const STDERR_TAIL_LIMIT = 4_000;

type JsonRpcId = number | string;

type JsonRpcMessage = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
};

export type AcpConfigOptionValue = {
  value: string;
  name?: string;
  description?: string;
};

export type AcpConfigOption = {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: AcpConfigOptionValue[];
};

export type AcpHttpMcpServer = {
  type: 'http';
  name: string;
  url: string;
  headers?: Array<{ name: string; value: string }>;
};

export type AcpStdioMcpServer = {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
};

export type AcpMcpServer = AcpHttpMcpServer | AcpStdioMcpServer;

export type AcpSessionOpenOptions = {
  timeoutMs?: number;
  mcpServers?: AcpMcpServer[];
  systemPromptAppend?: string;
};

export type AcpSessionInfo = {
  sessionId: string;
  models?: {
    availableModels?: Array<{ modelId: string; name?: string }>;
    currentModelId?: string;
  };
  modes?: {
    currentModeId?: string;
    availableModes?: Array<{ id: string; name?: string; description?: string }>;
  };
  configOptions?: AcpConfigOption[];
};

export type AcpPermissionOption = {
  optionId: string;
  name: string;
  kind?: string;
};

export type AcpPermissionRequestParams = {
  sessionId?: string;
  toolCall?: AnyRecord;
  options?: AcpPermissionOption[];
};

export type AcpPromptContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export type AcpPromptResult = {
  stopReason?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedReadTokens?: number;
    cachedWriteTokens?: number;
    thoughtTokens?: number;
    totalTokens?: number;
  };
};

type PendingRpcRequest = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
};

/**
 * Per-session callbacks registered on a shared multiplexed `AntigravityAcpClient`.
 *
 * Used by `antigravity-runtime.provider.ts` so multiple concurrent sessions can
 * share a single warm `agy acp` subprocess without cross-talk.
 */
export type AntigravityAcpSessionHandlers = {
  onSessionUpdate?: (sessionId: string | null, update: AnyRecord) => void;
  onPermissionRequest?: (
    params: AcpPermissionRequestParams,
  ) => Promise<{ outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }>;
};

export type AntigravityAcpClientHandlers = AntigravityAcpSessionHandlers & {
  onStderr?: (text: string) => void;
  onClose?: (error: Error) => void;
};

export type AntigravityAcpClientOptions = AntigravityAcpClientHandlers & {
  cwd: string;
  extraArgs?: string[];
  env?: NodeJS.ProcessEnv;
  spawnProcess?: typeof spawn;
};

function formatRpcError(method: string, error: { code?: number; message?: string } | undefined): Error {
  const message = error?.message?.trim() || `ACP request "${method}" failed`;
  return new Error(error?.code !== undefined ? `${message} (code ${error.code})` : message);
}

/**
 * Stdio JSON-RPC 2.0 client for `agy acp` (Agent Client Protocol v1).
 *
 * Used by `antigravity-runtime.provider.ts` to run live Antigravity turns,
 * stream updates, switch model/effort/mode, steer active turns, cancel work,
 * and bridge interactive `session/request_permission` prompts to the chat UI.
 */
export class AntigravityAcpClient {
  private readonly child: ChildProcess;
  private readonly lineReader: readline.Interface | null;
  private readonly pendingRequests = new Map<JsonRpcId, PendingRpcRequest>();
  private nextRequestId = 1;
  private closed = false;
  private closeError: Error | null = null;
  private stderrBuffer = '';
  private onSessionUpdate?: (sessionId: string | null, update: AnyRecord) => void;
  private onPermissionRequest?: AntigravityAcpClientOptions['onPermissionRequest'];
  private onStderr?: (text: string) => void;
  private onClose?: (error: Error) => void;
  private readonly sessionHandlers = new Map<string, AntigravityAcpSessionHandlers>();
  private readonly closeListeners = new Set<(error: Error) => void>();

  constructor(options: AntigravityAcpClientOptions) {
    this.onSessionUpdate = options.onSessionUpdate;
    this.onPermissionRequest = options.onPermissionRequest;
    this.onStderr = options.onStderr;
    this.onClose = options.onClose;

    const spawnFn = options.spawnProcess ?? spawn;
    const args = ['acp', ...(options.extraArgs ?? [])];
    this.child = spawnFn('agy', args, {
      cwd: options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: options.env ?? { ...process.env },
    });

    this.lineReader = this.child.stdout
      ? readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity })
      : null;

    this.lineReader?.on('line', (line) => {
      this.handleStdoutLine(line);
    });

    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', (chunk: string) => {
      this.stderrBuffer = (this.stderrBuffer + chunk).slice(-STDERR_TAIL_LIMIT);
      const cleaned = stripAnsiSequences(chunk);
      if (cleaned.trim()) {
        this.onStderr?.(cleaned);
      }
    });

    this.child.on('error', (error: Error) => {
      this.handleTransportClosed(error);
    });

    this.child.on('close', (code, signal) => {
      const detail = stripAnsiSequences(this.stderrBuffer).trim();
      const reason = signal
        ? `Antigravity ACP server exited via ${signal}`
        : `Antigravity ACP server exited with code ${code ?? 'unknown'}`;
      this.handleTransportClosed(new Error(detail ? `${reason}: ${detail}` : reason));
    });
  }

  /** Reports whether this ACP subprocess transport is closed. */
  isClosed(): boolean {
    return this.closed || this.child.exitCode !== null || this.child.killed;
  }

  /** Rebinds live update/permission/close callbacks when reusing a pooled ACP session across turns. */
  setHandlers(handlers: AntigravityAcpClientHandlers): void {
    this.onSessionUpdate = handlers.onSessionUpdate;
    this.onPermissionRequest = handlers.onPermissionRequest;
    this.onStderr = handlers.onStderr;
    this.onClose = handlers.onClose;
  }

  /**
   * Registers callbacks scoped to a single ACP `sessionId` on a shared process.
   * Returns a disposer that removes only this registration.
   */
  registerSessionHandlers(sessionId: string, handlers: AntigravityAcpSessionHandlers): () => void {
    this.sessionHandlers.set(sessionId, handlers);
    return () => {
      if (this.sessionHandlers.get(sessionId) === handlers) {
        this.sessionHandlers.delete(sessionId);
      }
    };
  }

  /**
   * Subscribes to unexpected transport close events on a shared process.
   * Returns an unsubscribe callback.
   */
  addCloseListener(listener: (error: Error) => void): () => void {
    if (this.closed) {
      listener(this.closeError ?? new Error('Antigravity ACP client closed.'));
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  /** Performs the ACP v1 `initialize` handshake. */
  async initialize(timeoutMs = DEFAULT_CONTROL_TIMEOUT_MS): Promise<AnyRecord> {
    const result = await this.sendRequest(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: {
          name: 'claudecodeui',
          version: '1.0.0',
        },
      },
      timeoutMs,
    );
    return readObjectRecord(result) ?? {};
  }

  /** Creates a new ACP session rooted in `cwd`. */
  async newSession(
    cwd: string,
    optionsOrTimeout: number | AcpSessionOpenOptions = DEFAULT_CONTROL_TIMEOUT_MS,
  ): Promise<AcpSessionInfo> {
    const opts: AcpSessionOpenOptions =
      typeof optionsOrTimeout === 'number' ? { timeoutMs: optionsOrTimeout } : optionsOrTimeout;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS;
    const params: Record<string, unknown> = {
      cwd,
      mcpServers: opts.mcpServers ?? [],
    };
    if (opts.systemPromptAppend?.trim()) {
      params._meta = {
        antigravity: {
          systemPrompt: { append: opts.systemPromptAppend.trim() },
        },
      };
    }
    const result = await this.sendRequest('session/new', params, timeoutMs);
    const record = readObjectRecord(result);
    const sessionId = readOptionalString(record?.sessionId);
    if (!sessionId) {
      throw new Error('Antigravity ACP session/new did not return a sessionId.');
    }
    return record as AcpSessionInfo;
  }

  /** Loads an existing ACP session by its provider-native session id. */
  async loadSession(
    sessionId: string,
    cwd: string,
    optionsOrTimeout: number | AcpSessionOpenOptions = DEFAULT_LOAD_SESSION_TIMEOUT_MS,
  ): Promise<AcpSessionInfo> {
    const opts: AcpSessionOpenOptions =
      typeof optionsOrTimeout === 'number' ? { timeoutMs: optionsOrTimeout } : optionsOrTimeout;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_LOAD_SESSION_TIMEOUT_MS;
    const params: Record<string, unknown> = {
      sessionId,
      cwd,
      mcpServers: opts.mcpServers ?? [],
    };
    if (opts.systemPromptAppend?.trim()) {
      params._meta = {
        antigravity: {
          systemPrompt: { append: opts.systemPromptAppend.trim() },
        },
      };
    }
    const result = await this.sendRequest('session/load', params, timeoutMs);
    const record = readObjectRecord(result) ?? {};
    return {
      ...record,
      sessionId: readOptionalString(record.sessionId) ?? sessionId,
    } as AcpSessionInfo;
  }

  /** Forks an existing ACP session natively via `session/fork` (`agy >= 1.5.23`). */
  async forkSession(
    sessionId: string,
    cwd: string,
    options: { upToAnchorId?: string; timeoutMs?: number } = {},
  ): Promise<AcpSessionInfo> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_LOAD_SESSION_TIMEOUT_MS;
    const params: Record<string, unknown> = {
      sessionId,
      cwd,
      mcpServers: [],
    };
    if (options.upToAnchorId) {
      params._meta = {
        jetbrains: { air: { fork: { version: 1, messageId: options.upToAnchorId } } },
      };
    }
    const result = await this.sendRequest('session/fork', params, timeoutMs);
    const record = readObjectRecord(result);
    const forkedSessionId = readOptionalString(record?.sessionId);
    if (!forkedSessionId) {
      throw new Error('Antigravity ACP session/fork did not return a sessionId.');
    }
    return {
      ...record,
      sessionId: forkedSessionId,
    } as AcpSessionInfo;
  }

  /** Updates one ACP session configuration option (`model`, `thought_level`, or `mode`). */
  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
    timeoutMs = DEFAULT_CONTROL_TIMEOUT_MS,
  ): Promise<AcpConfigOption[]> {
    const result = await this.sendRequest(
      'session/set_config_option',
      { sessionId, configId, value },
      timeoutMs,
    );
    const record = readObjectRecord(result);
    return Array.isArray(record?.configOptions) ? (record.configOptions as AcpConfigOption[]) : [];
  }

  /** Sends a user prompt turn and resolves when the ACP turn finishes. */
  async prompt(sessionId: string, prompt: AcpPromptContentBlock[]): Promise<AcpPromptResult> {
    // Model turns can legitimately run for many minutes; no fixed RPC timeout.
    const result = await this.sendRequest('session/prompt', { sessionId, prompt }, 0);
    return (readObjectRecord(result) ?? {}) as AcpPromptResult;
  }

  /** Sends an ACP `session/cancel` notification to stop the active turn. */
  cancelSession(sessionId: string): void {
    this.sendNotification('session/cancel', { sessionId });
  }

  /** Gracefully stops the ACP subprocess and rejects any unfinished requests. */
  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.closeError ??= new Error('Antigravity ACP client closed.');
    this.rejectAllPending(this.closeError);
    this.sessionHandlers.clear();
    this.closeListeners.clear();

    try {
      this.lineReader?.close();
    } catch {
      // Already closed.
    }

    try {
      this.child.stdin?.end();
    } catch {
      // Pipe already gone.
    }

    if (this.child.exitCode !== null || this.child.killed) {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };

      const killTimer = setTimeout(() => {
        try {
          this.child.kill('SIGKILL');
        } catch {
          // Process already exited.
        }
        done();
      }, CLOSE_KILL_GRACE_MS);
      killTimer.unref?.();

      this.child.once('close', done);
      this.child.once('exit', done);

      try {
        this.child.kill('SIGTERM');
      } catch {
        done();
      }
    });
  }

  private sendRequest(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(this.closeError ?? new Error('Antigravity ACP client is closed.'));
    }

    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const pending: PendingRpcRequest = { method, resolve, reject };
      if (timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          this.pendingRequests.delete(id);
          reject(new Error(`Antigravity ACP request "${method}" timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
        pending.timer.unref?.();
      }
      this.pendingRequests.set(id, pending);
      this.writeMessage({ jsonrpc: '2.0', id, method, params });
    });
  }

  private sendNotification(method: string, params: unknown): void {
    if (this.closed) {
      return;
    }
    this.writeMessage({ jsonrpc: '2.0', method, params });
  }

  private writeMessage(payload: Record<string, unknown>): void {
    if (!this.child.stdin || this.child.stdin.destroyed || !this.child.stdin.writable) {
      return;
    }
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // Close handler will reject pending requests.
    }
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }

    let message: JsonRpcMessage;
    try {
      message = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      return;
    }

    // Response to one of our outgoing requests.
    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pendingRequests.get(message.id);
      if (!pending) {
        return;
      }
      this.pendingRequests.delete(message.id);
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      if (message.error) {
        pending.reject(formatRpcError(pending.method, message.error));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    // Server-to-client request requiring a JSON-RPC response (e.g. permission approval).
    if (message.id !== undefined && typeof message.method === 'string') {
      void this.handleServerRequest(message.id, message.method, message.params);
      return;
    }

    // Server notification (session/update).
    if (message.method === 'session/update') {
      const params = readObjectRecord(message.params);
      const sessionId = readOptionalString(params?.sessionId) ?? null;
      const update = readObjectRecord(params?.update);
      if (update) {
        const scopedHandler = sessionId ? this.sessionHandlers.get(sessionId)?.onSessionUpdate : undefined;
        if (scopedHandler) {
          scopedHandler(sessionId, update);
        } else {
          this.onSessionUpdate?.(sessionId, update);
        }
      }
    }
  }

  private async handleServerRequest(id: JsonRpcId, method: string, params: unknown): Promise<void> {
    if (method === 'session/request_permission') {
      const requestParams = (readObjectRecord(params) ?? {}) as AcpPermissionRequestParams;
      const sessionId = readOptionalString(requestParams.sessionId);
      const permissionHandler = (sessionId
        ? this.sessionHandlers.get(sessionId)?.onPermissionRequest
        : undefined) ?? this.onPermissionRequest;
      if (!permissionHandler) {
        this.writeMessage({
          jsonrpc: '2.0',
          id,
          result: { outcome: { outcome: 'cancelled' } },
        });
        return;
      }

      try {
        const response = await permissionHandler(requestParams);
        this.writeMessage({ jsonrpc: '2.0', id, result: response });
      } catch (error) {
        this.writeMessage({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : 'Failed to handle permission request',
          },
        });
      }
      return;
    }

    this.writeMessage({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Unsupported ACP client method "${method}".`,
      },
    });
  }

  private handleTransportClosed(error: Error): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.closeError = error;
    this.rejectAllPending(error);
    this.sessionHandlers.clear();
    this.onClose?.(error);
    const listeners = Array.from(this.closeListeners);
    this.closeListeners.clear();
    for (const listener of listeners) {
      try {
        listener(error);
      } catch {
        // Ignore listener errors during transport shutdown.
      }
    }
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }
}

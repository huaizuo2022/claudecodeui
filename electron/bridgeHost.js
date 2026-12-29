import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const DEFAULT_PORT = 3001;
const MARKER_PATH = path.join(os.homedir(), '.cloudcli', 'local-server.json');

function requestJson(url, { method = 'GET', headers = {}, body = null, timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    const parsed = new URL(url);
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        timeout: timeoutMs,
        headers: {
          Accept: 'application/json',
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            json = null;
          }
          resolve({
            ok: (res.statusCode || 500) >= 200 && (res.statusCode || 500) < 300,
            status: res.statusCode || 0,
            json,
          });
        });
      },
    );

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, json: null });
    });
    req.on('error', () => {
      resolve({ ok: false, status: 0, json: null });
    });

    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isPortListening(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function formatTailError(stderrTail, exitCode, exitSignal) {
  const lines = String(stderrTail || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const lastLine = lines.length > 0 ? lines[lines.length - 1].slice(0, 220) : '';
  const status = exitSignal ? `signal ${exitSignal}` : `code ${exitCode ?? 'unknown'}`;
  return lastLine
    ? `本机 Airhelm Bridge 提前退出（${status}）：${lastLine}`
    : `本机 Airhelm Bridge 提前退出（${status}）`;
}

/**
 * Manages discovery, optional auto-launch, loopback JWT exchange, and
 * on-demand mobile pairing APIs against the local Airhelm Bridge (`127.0.0.1`).
 */
export class BridgeHost {
  constructor({ appRoot }) {
    this.appRoot = appRoot;
    this.managedChild = null;
    this.activePort = DEFAULT_PORT;
    this.baseUrl = `http://127.0.0.1:${DEFAULT_PORT}`;
    this.jwtToken = null;
    this.lastError = null;
    this.cachedShellEnv = null;
    this.running = false;
    this.inFlightBoot = null;
    this.inFlightProbe = null;
  }

  getStatusSnapshot() {
    return {
      running: this.running,
      port: this.activePort,
      baseUrl: this.baseUrl,
      managed: Boolean(this.managedChild),
      authenticated: Boolean(this.jwtToken),
      lastError: this.lastError,
    };
  }

  async readMarker() {
    try {
      const raw = await fs.readFile(MARKER_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      const port = Number.parseInt(String(parsed.port || DEFAULT_PORT), 10) || DEFAULT_PORT;
      return {
        port,
        pid: parsed.pid || null,
        localToken: typeof parsed.localToken === 'string' && parsed.localToken ? parsed.localToken : null,
        appRoot: typeof parsed.appRoot === 'string' && parsed.appRoot ? parsed.appRoot : null,
      };
    } catch {
      return null;
    }
  }

  async probeHealth(port, timeoutMs = 2000) {
    const res = await requestJson(`http://127.0.0.1:${port}/health`, { timeoutMs });
    return Boolean(res.ok && res.json?.status === 'ok');
  }

  async resolveLoginShellEnv() {
    if (this.cachedShellEnv) return this.cachedShellEnv;
    const merged = { ...process.env };
    const shell = process.env.SHELL || '/bin/zsh';
    try {
      const { stdout } = await execFileAsync(shell, ['-lc', 'env -0'], {
        timeout: 4000,
        maxBuffer: 2 * 1024 * 1024,
      });
      for (const entry of stdout.split('\0')) {
        const eq = entry.indexOf('=');
        if (eq > 0) {
          merged[entry.slice(0, eq)] = entry.slice(eq + 1);
        }
      }
    } catch {
      // Fallback to inherited environment + common Homebrew paths.
    }

    const home = merged.HOME || os.homedir();
    const extraDirs = [
      path.join(home, '.hermes', 'node', 'bin'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.volta', 'bin'),
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ];
    const currentSegments = (merged.PATH || '').split(':').filter(Boolean);
    merged.PATH = Array.from(new Set([...extraDirs, ...currentSegments])).join(':');
    this.cachedShellEnv = merged;
    return merged;
  }

  async findExecutable(name, env) {
    for (const dir of (env.PATH || '').split(':')) {
      if (!dir) continue;
      const candidate = path.join(dir, name);
      if (await fileExists(candidate)) return candidate;
    }
    return null;
  }

  async resolveServerCommand(env, previousAppRoot) {
    const nodeBin = await this.findExecutable('node', env);
    const candidateRoots = [
      previousAppRoot,
      this.appRoot,
      path.join(os.homedir(), 'Dev', 'claudecodeui'),
    ].filter(Boolean);

    for (const root of candidateRoots) {
      const serverEntry = path.join(root, 'dist-server', 'server', 'index.js');
      if (await fileExists(serverEntry)) {
        if (nodeBin) {
          return { command: nodeBin, args: [serverEntry], cwd: root, extraEnv: {} };
        }
        return {
          command: process.execPath,
          args: [serverEntry],
          cwd: root,
          extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
        };
      }
    }

    const airhelmBin = await this.findExecutable('airhelm', env);
    if (airhelmBin) {
      return { command: airhelmBin, args: [], cwd: os.homedir(), extraEnv: {} };
    }

    const npxBin = await this.findExecutable('npx', env);
    if (npxBin) {
      return { command: npxBin, args: ['-y', 'airhelm'], cwd: os.homedir(), extraEnv: {} };
    }

    return null;
  }

  async exchangeLocalToken(port, localToken) {
    if (!localToken) return null;
    const res = await requestJson(`http://127.0.0.1:${port}/api/auth/local-exchange`, {
      method: 'POST',
      body: { token: localToken },
      timeoutMs: 4000,
    });
    if (res.ok && typeof res.json?.token === 'string' && res.json.token) {
      this.jwtToken = res.json.token;
      return this.jwtToken;
    }
    return null;
  }

  async ensureReady({ autoLaunch = true } = {}) {
    if (this.inFlightBoot) {
      return this.inFlightBoot;
    }

    if (!autoLaunch) {
      if (this.inFlightProbe) {
        return this.inFlightProbe;
      }
      const probePromise = this.#probeExistingOnce().finally(() => {
        if (this.inFlightProbe === probePromise) {
          this.inFlightProbe = null;
        }
      });
      this.inFlightProbe = probePromise;
      return probePromise;
    }

    const bootPromise = this.#ensureReadyWithLaunch().finally(() => {
      if (this.inFlightBoot === bootPromise) {
        this.inFlightBoot = null;
      }
    });
    this.inFlightBoot = bootPromise;
    return bootPromise;
  }

  async #tryAttachExisting(candidatePorts, timeoutMs = 4500) {
    for (const port of candidatePorts) {
      if (await this.probeHealth(port, timeoutMs)) {
        this.activePort = port;
        this.baseUrl = `http://127.0.0.1:${port}`;
        this.running = true;
        this.lastError = null;
        const freshMarker = await this.readMarker();
        if (freshMarker?.port === port && freshMarker.localToken) {
          await this.exchangeLocalToken(port, freshMarker.localToken);
        }
        return { ok: true, baseUrl: this.baseUrl, port, jwtToken: this.jwtToken };
      }
    }
    return null;
  }

  async #waitForHealthyPort(port, deadline, probeTimeoutMs = 4500, pollIntervalMs = 500) {
    while (Date.now() < deadline) {
      if (await this.probeHealth(port, probeTimeoutMs)) {
        let freshMarker = await this.readMarker();
        if (!freshMarker?.localToken) {
          await new Promise((r) => setTimeout(r, 250));
          freshMarker = await this.readMarker();
        }
        this.activePort = port;
        this.baseUrl = `http://127.0.0.1:${port}`;
        this.running = true;
        this.lastError = null;
        if (freshMarker?.localToken) {
          await this.exchangeLocalToken(port, freshMarker.localToken);
        }
        return { ok: true, baseUrl: this.baseUrl, port, jwtToken: this.jwtToken };
      }
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
    return null;
  }

  async #probeExistingOnce() {
    const marker = await this.readMarker();
    const candidatePorts = Array.from(new Set([marker?.port, this.activePort, DEFAULT_PORT].filter(Boolean)));
    const attached = await this.#tryAttachExisting(candidatePorts, 4000);
    if (attached) return attached;
    this.running = false;
    this.lastError = '本机 Airhelm Bridge 未运行';
    return { ok: false, error: this.lastError };
  }

  async #ensureReadyWithLaunch() {
    if (this.inFlightProbe) {
      const existing = await this.inFlightProbe;
      if (existing.ok) return existing;
    }

    const marker = await this.readMarker();
    const candidatePorts = Array.from(new Set([marker?.port, this.activePort, DEFAULT_PORT].filter(Boolean)));

    // Probe briefly twice so a LaunchAgent restart or short GC pause doesn't trigger a duplicate spawn.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const attached = await this.#tryAttachExisting(candidatePorts, 4500);
      if (attached) return attached;
      if (attempt < 1) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }

    const port = DEFAULT_PORT;
    if (await isPortListening(port)) {
      const attached = await this.#waitForHealthyPort(port, Date.now() + 25_000, 4500, 500);
      if (attached) return attached;
      this.running = false;
      this.lastError = `本机 Airhelm Bridge 端口 ${port} 已被占用但健康检查超时，请检查后台 Bridge 进程`;
      return { ok: false, error: this.lastError };
    }

    const env = await this.resolveLoginShellEnv();
    const spec = await this.resolveServerCommand(env, marker?.appRoot);
    if (!spec) {
      this.running = false;
      this.lastError = '未找到本地 Airhelm Bridge 或 Node.js 22+';
      return { ok: false, error: this.lastError };
    }

    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: {
        ...env,
        ...spec.extraEnv,
        SERVER_PORT: String(port),
        HOST: '0.0.0.0',
        // Local desktop mode: zero reverse-proxy tunnel on startup.
        AIRHELM_RELAY: '0',
        AIRHELM_PAIR: '0',
        AIRHELM_RELAY_AUTO_RESTORE: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.managedChild = child;

    // Drain stdout and stderr immediately so the child can never deadlock on a full 64 KB macOS pipe.
    let stderrTail = '';
    child.stdout?.resume();
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => {
      stderrTail = `${stderrTail}${chunk}`.slice(-2048);
    });

    let exitedEarly = false;
    let exitCode = null;
    let exitSignal = null;
    let spawnError = null;
    child.once('error', (error) => {
      spawnError = error;
      exitedEarly = true;
      if (this.managedChild === child) {
        this.managedChild = null;
      }
    });
    child.once('exit', (code, signal) => {
      exitedEarly = true;
      exitCode = code;
      exitSignal = signal;
      if (this.managedChild === child) {
        this.managedChild = null;
      }
    });

    // Keep polling even if our spawned child exits early (e.g. EADDRINUSE because
    // the LaunchAgent finished binding port 3001 right as we spawned).
    const deadline = Date.now() + 30_000;
    let earlyExitGraceUntil = 0;
    while (Date.now() < deadline) {
      if (await this.probeHealth(port, 4000)) {
        let freshMarker = await this.readMarker();
        if (!freshMarker?.localToken) {
          await new Promise((r) => setTimeout(r, 250));
          freshMarker = await this.readMarker();
        }
        this.activePort = port;
        this.baseUrl = `http://127.0.0.1:${port}`;
        this.running = true;
        this.lastError = null;
        if (freshMarker?.localToken) {
          await this.exchangeLocalToken(port, freshMarker.localToken);
        }
        return { ok: true, baseUrl: this.baseUrl, port, jwtToken: this.jwtToken };
      }
      if (exitedEarly) {
        const isAddrInUse = stderrTail.includes('EADDRINUSE');
        if (earlyExitGraceUntil === 0) {
          earlyExitGraceUntil = Date.now() + (isAddrInUse ? 15_000 : 1_500);
        } else if (Date.now() > earlyExitGraceUntil) {
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    this.running = false;
    if (spawnError) {
      this.lastError = `启动本机 Airhelm Bridge 失败：${spawnError.message}`;
    } else if (exitedEarly && !stderrTail.includes('EADDRINUSE')) {
      this.lastError = formatTailError(stderrTail, exitCode, exitSignal);
    } else {
      this.lastError = '启动本机 Airhelm Bridge 超时';
    }
    return { ok: false, error: this.lastError };
  }

  async ensureJwt() {
    if (this.jwtToken) return this.jwtToken;
    const marker = await this.readMarker();
    if (marker?.localToken) {
      return this.exchangeLocalToken(this.activePort, marker.localToken);
    }
    return null;
  }

  async getRelayStatus() {
    const token = await this.ensureJwt();
    if (!token) return null;
    const res = await requestJson(`${this.baseUrl}/api/relay/status`, {
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 4000,
    });
    return res.ok ? res.json : null;
  }

  async createPairingSession(mode = 'lan') {
    const token = await this.ensureJwt();
    if (!token) {
      return { ok: false, error: '本机 Bridge 未完成免登认证' };
    }
    const res = await requestJson(`${this.baseUrl}/api/relay/pairing`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: { mode },
      timeoutMs: 18_000,
    });
    if (!res.ok || !res.json?.pairUri) {
      const rawErr = res.json?.error;
      const errMsg =
        typeof rawErr === 'string'
          ? rawErr
          : rawErr && typeof rawErr === 'object'
            ? rawErr.message || rawErr.code
            : null;
      return { ok: false, error: errMsg || res.json?.message || '生成配对码失败' };
    }
    return { ok: true, session: res.json };
  }

  async stopRelay() {
    const token = await this.ensureJwt();
    if (!token) return { ok: false, error: '未认证' };
    const res = await requestJson(`${this.baseUrl}/api/relay/stop`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 5000,
    });
    return res.ok ? { ok: true, status: res.json?.status || null } : { ok: false, error: '关闭隧道失败' };
  }

  async getRunningSessions() {
    const token = await this.ensureJwt();
    if (!token) return [];
    const res = await requestJson(`${this.baseUrl}/api/providers/sessions/running`, {
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 3500,
    });
    if (!res.ok) return [];
    const list = res.json?.data?.sessions;
    return Array.isArray(list) ? list : [];
  }

  async getUsageSummary() {
    const token = await this.ensureJwt();
    if (!token) return null;
    const res = await requestJson(`${this.baseUrl}/api/usage/summary`, {
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 15000,
    });
    return res.ok ? (res.json?.data || null) : null;
  }

  async stopManaged() {
    const child = this.managedChild;
    this.managedChild = null;
    if (!child) return;
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process already exited.
        }
        resolve();
      }, 2500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.running = false;
  }

  async restart() {
    await this.stopManaged();
    this.jwtToken = null;
    return this.ensureReady({ autoLaunch: true });
  }
}

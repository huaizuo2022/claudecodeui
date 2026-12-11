import spawn from 'cross-spawn';

import type { IProviderAuth } from '@/shared/interfaces.js';
import type { CliVersionProbe, ProviderAuthStatus } from '@/shared/types.js';
import { probeCliVersion, stripAnsiSequences } from '@/shared/utils.js';

type AntigravityLoginStatus = {
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error?: string;
};

const ENV_CREDENTIAL_KEYS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY'];

/** `agy models` performs a network check against the user's cached login. */
const AUTH_PROBE_TIMEOUT_MS = 20_000;

/**
 * Auth and installation adapter for Antigravity CLI (`agy`).
 *
 * Used by `AntigravityProvider` to serve `/api/providers/antigravity/auth/status`
 * and `/api/providers/antigravity/cli`.
 */
export class AntigravityProviderAuth implements IProviderAuth {
  checkInstalled(): CliVersionProbe {
    const probe = probeCliVersion('agy');
    return { ...probe, installed: probe.exitCode === 0 };
  }

  async getStatus(): Promise<ProviderAuthStatus> {
    const { installed, version: installedVersion } = this.checkInstalled();
    if (!installed) {
      return {
        installed: false,
        provider: 'antigravity',
        installedVersion,
        authenticated: false,
        email: null,
        method: null,
        error: 'Antigravity CLI (agy) is not installed',
      };
    }

    const envKey = ENV_CREDENTIAL_KEYS.find((key) => Boolean(process.env[key]?.trim()));
    if (envKey) {
      return {
        installed: true,
        provider: 'antigravity',
        installedVersion,
        authenticated: true,
        email: envKey,
        method: 'environment',
      };
    }

    const login = await this.probeCliCredentials();
    return {
      installed: true,
      provider: 'antigravity',
      installedVersion,
      authenticated: login.authenticated,
      email: login.email,
      method: login.method,
      error: login.authenticated ? undefined : login.error || 'Not logged in',
    };
  }

  /**
   * Probes cached `agy` credentials by asking `agy models` for the account's
   * available models. Authenticated sessions exit 0 with model slugs; signed-out
   * installs fail with an authentication error.
   */
  private probeCliCredentials(): Promise<AntigravityLoginStatus> {
    return new Promise((resolve) => {
      let settled = false;
      let child: ReturnType<typeof spawn> | undefined;

      const finish = (status: AntigravityLoginStatus) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        resolve(status);
      };

      const timeout = setTimeout(() => {
        try {
          child?.kill();
        } catch {
          // Process already exited.
        }
        finish({
          authenticated: false,
          email: null,
          method: null,
          error: 'Antigravity auth check timed out',
        });
      }, AUTH_PROBE_TIMEOUT_MS);
      timeout.unref?.();

      try {
        child = spawn('agy', ['models'], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, NO_COLOR: '1' },
        });
      } catch {
        finish({
          authenticated: false,
          email: null,
          method: null,
          error: 'Antigravity CLI (agy) not found',
        });
        return;
      }

      let stdout = '';
      let stderr = '';

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.on('error', () => {
        finish({
          authenticated: false,
          email: null,
          method: null,
          error: 'Antigravity CLI (agy) not found',
        });
      });

      child.on('close', (code) => {
        const cleanedStdout = stripAnsiSequences(stdout);
        const cleanedStderr = stripAnsiSequences(stderr).trim();

        if (code === 0 && /[a-z0-9][a-z0-9._-]+/i.test(cleanedStdout)) {
          finish({
            authenticated: true,
            email: 'Google Account',
            method: 'cli',
          });
          return;
        }

        finish({
          authenticated: false,
          email: null,
          method: null,
          error: cleanedStderr || 'Run `agy acp --login` to authenticate',
        });
      });
    });
  }
}

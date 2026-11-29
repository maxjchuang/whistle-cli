import { W2Client } from '../backends/raw/w2-client';
import { readSystemProxy, describeSystemProxy } from '../backends/raw/system-proxy';
import { CliError } from '../output/errors';

export type ProxyMode = 'system' | 'env';

export interface ProxyStatus {
  mode: ProxyMode;
  expected: {
    host: string;
    port: number;
  };
  env?: {
    http_proxy?: string;
    https_proxy?: string;
    no_proxy?: string;
  };
  active: boolean;
  /** Host/port the OS currently reports as its proxy, when one is enabled. */
  current?: {
    host: string | null;
    port: number | null;
    description: string;
  };
  raw?: {
    stdout: string;
    stderr: string;
  };
}

function ensureW2Available(res: { commandNotFound: boolean }) {
  if (!res.commandNotFound) return;
  throw new CliError({
    code: 'UNSUPPORTED_OPERATION',
    message: '`w2` command not found on PATH',
    reason: 'Proxy management relies on `w2 proxy` in v1',
    suggested_fix: 'Install whistle: `npm install -g whistle` (or add it as a devDependency).',
  });
}

function normalizeProxyValue(v: string | undefined): string | undefined {
  const s = v?.trim();
  if (!s) return undefined;
  return s;
}

function envLooksActive(expectedHost: string, expectedPort: number): boolean {
  const httpProxy = normalizeProxyValue(process.env.HTTP_PROXY || process.env.http_proxy);
  const httpsProxy = normalizeProxyValue(process.env.HTTPS_PROXY || process.env.https_proxy);
  const expected = `${expectedHost}:${expectedPort}`;
  return [httpProxy, httpsProxy].some((v) => (v ? v.includes(expected) : false));
}

export class ProxyService {
  private readonly w2: W2Client;

  constructor(w2Client?: W2Client) {
    this.w2 = w2Client ?? new W2Client();
  }

  detectMode(): ProxyMode {
    const override = (process.env.WHISTLE_CLI_PROXY_MODE || '').trim().toLowerCase();
    if (override === 'system' || override === 'env') return override as ProxyMode;
    // On Linux headless, environment variables are the most reliable user-controlled proxy.
    if (process.platform === 'linux') return 'env';
    return 'system';
  }

  /**
   * Returns the port the OS system proxy currently points at, or null when no
   * system proxy is enabled.
   *
   * NOTE: This is deliberately read-only. The previous implementation ran
   * `w2 proxy` (no args), which *configures* the system proxy instead of
   * reporting it — so merely inspecting state silently re-enabled the proxy.
   */
  async currentSystemProxyPort(instanceId?: string): Promise<number | null> {
    // Retained for API compatibility; the OS read does not need an instance id.
    void instanceId;
    const snap = await readSystemProxy();
    if (!snap.enabled) return null;
    return snap.port;
  }

  async status(expectedHost: string, expectedPort: number, instanceId?: string): Promise<ProxyStatus> {
    // Retained for API compatibility; system-proxy reads do not need an instance id.
    void instanceId;
    const mode = this.detectMode();
    if (mode === 'env') {
      return {
        mode,
        expected: { host: expectedHost, port: expectedPort },
        env: {
          http_proxy: normalizeProxyValue(process.env.HTTP_PROXY || process.env.http_proxy),
          https_proxy: normalizeProxyValue(process.env.HTTPS_PROXY || process.env.https_proxy),
          no_proxy: normalizeProxyValue(process.env.NO_PROXY || process.env.no_proxy),
        },
        active: envLooksActive(expectedHost, expectedPort),
      };
    }

    // Read-only: query the OS rather than `w2 proxy` (which mutates state).
    const snap = await readSystemProxy();
    const active = snap.enabled && snap.port === expectedPort;
    return {
      mode,
      expected: { host: expectedHost, port: expectedPort },
      active,
      current: {
        host: snap.host,
        port: snap.port,
        description: describeSystemProxy(snap),
      },
      raw: snap.raw ? { stdout: snap.raw, stderr: '' } : undefined,
    };
  }

  async setSystemProxy(port: number, instanceId?: string) {
    const res = await this.w2.proxySet(port, { instanceId });
    ensureW2Available(res);
    if (res.exitCode !== 0) {
      throw new CliError({
        code: 'UNSUPPORTED_OPERATION',
        message: 'w2 proxy set failed',
        reason: res.stderr || res.stdout || `exitCode=${res.exitCode}`,
        suggested_fix: 'Try `whistle-cli raw w2 proxy <port>` to see full output.',
      });
    }
    return res;
  }

  async offSystemProxy(instanceId?: string) {
    const res = await this.w2.proxyOff({ instanceId });
    ensureW2Available(res);
    if (res.exitCode !== 0) {
      throw new CliError({
        code: 'UNSUPPORTED_OPERATION',
        message: 'w2 proxy off failed',
        reason: res.stderr || res.stdout || `exitCode=${res.exitCode}`,
        suggested_fix: 'Try `whistle-cli raw w2 proxy 0` to see full output.',
      });
    }
    return res;
  }

  /**
   * Disable the system proxy only when it currently points at a local Whistle
   * instance. This is the consistency guarantee used when Whistle is stopped:
   * a stale system proxy pointing at a dead port breaks *every* app on the
   * machine, so stopping the service must also release the proxy.
   *
   * Returns what actually happened so callers can report it honestly.
   */
  async releaseSystemProxyIfStale(instanceId?: string): Promise<{
    released: boolean;
    reason: string;
    previous?: { host: string | null; port: number | null; description: string };
    result?: { stdout: string; stderr: string; exitCode: number; durationMs: number };
  }> {
    const snap = await readSystemProxy();

    if (!snap.enabled) {
      return { released: false, reason: 'system proxy already disabled' };
    }

    const previous = {
      host: snap.host,
      port: snap.port,
      description: describeSystemProxy(snap),
    };

    // Only release proxies that point at loopback: those are Whistle's own.
    // A user's corporate/LAN proxy must never be touched by us.
    if (!snap.loopback) {
      return {
        released: false,
        reason: `system proxy points at non-loopback host (${previous.description}); leaving it untouched`,
        previous,
      };
    }

    const res = await this.offSystemProxy(instanceId);

    // Verify the release actually took effect; a silent failure here is exactly
    // the bug that leaves the machine with a broken proxy.
    const after = await readSystemProxy();
    if (after.enabled) {
      throw new CliError({
        code: 'UNSUPPORTED_OPERATION',
        message: 'Failed to disable system proxy while stopping Whistle',
        reason: `system proxy still enabled at ${describeSystemProxy(after)} after \`w2 proxy 0\``,
        suggested_fix:
          'Disable the system proxy manually (System Settings > Network > Proxies) or run `whistle-cli proxy off --apply`.',
      });
    }

    return {
      released: true,
      reason: 'system proxy pointed at local Whistle; disabled',
      previous,
      result: {
        stdout: res.stdout,
        stderr: res.stderr,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
      },
    };
  }

  envSetGuide(expectedHost: string, expectedPort: number): { instruction: string; suggested_fix: string } {
    const hp = `http://${expectedHost}:${expectedPort}`;
    return {
      instruction: '当前平台建议用环境变量代理（无法由子进程直接修改你当前 shell 的环境）。',
      suggested_fix: `export HTTP_PROXY=${hp} HTTPS_PROXY=${hp} NO_PROXY=localhost,127.0.0.1`,
    };
  }
}

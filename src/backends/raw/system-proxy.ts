import os from 'node:os';
import { runSubprocess } from './process-runner';

/**
 * Read-only helpers for inspecting the OS-level system proxy.
 *
 * IMPORTANT: `w2 proxy` (no args) is a *mutating* command — it configures the
 * system proxy to point at Whistle. It must never be used to answer "what is the
 * current proxy?" questions. These helpers query the OS directly instead.
 */

export interface SystemProxySnapshot {
  /** True when an HTTP and/or HTTPS system proxy is enabled. */
  enabled: boolean;
  /** Proxy host, when a proxy is enabled. */
  host: string | null;
  /** Proxy port, when a proxy is enabled. */
  port: number | null;
  /** True when the proxy resolves to a loopback address (i.e. a local Whistle). */
  loopback: boolean;
  /** Raw stdout used to derive the snapshot, for diagnostics. */
  raw?: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '0.0.0.0']);

function isLoopback(host: string | null): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase();
  if (LOOPBACK_HOSTS.has(h)) return true;
  // 127.0.0.0/8
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** Exported for tests. */
export const isLoopbackHost = isLoopback;

/** Exported for tests: parse `scutil --proxy` output without running it. */
export const parseScutilProxyOutput = (stdout: string): SystemProxySnapshot => parseScutilProxy(stdout);

function parseScutilProxy(stdout: string): SystemProxySnapshot {  const dict: Record<string, string> = {};
  const re = /^\s*([A-Za-z0-9]+)\s*:\s*(.+?)\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stdout))) {
    const key = m[1];
    const value = m[2];
    if (key) dict[key] = value;
  }

  const httpOn = dict['HTTPEnable'] === '1';
  const httpsOn = dict['HTTPSEnable'] === '1';
  const enabled = httpOn || httpsOn;

  // Prefer HTTPS values (most traffic), fall back to HTTP.
  const host = (httpsOn ? dict['HTTPSProxy'] : dict['HTTPProxy']) ?? null;
  const rawPort = httpsOn ? dict['HTTPSPort'] : dict['HTTPPort'];
  const portNum = rawPort ? Number(rawPort) : NaN;

  return {
    enabled,
    host,
    port: Number.isFinite(portNum) ? portNum : null,
    loopback: isLoopback(host),
    raw: stdout,
  };
}

/**
 * Returns the active system proxy, or null when nothing is enabled.
 * Never mutates system state.
 */
export async function readSystemProxy(): Promise<SystemProxySnapshot> {
  if (process.platform === 'darwin') {
    const res = await runSubprocess('scutil', ['--proxy'], { timeoutMs: 10_000 });
    if (res.commandNotFound || res.exitCode !== 0) {
      return { enabled: false, host: null, port: null, loopback: false, raw: res.stdout };
    }
    return parseScutilProxy(res.stdout);
  }

  if (process.platform === 'win32') {
    const res = await runSubprocess(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { timeoutMs: 10_000 },
    );
    const text = res.stdout ?? '';
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/i.test(text);
    const server = text.match(/ProxyServer\s+REG_SZ\s+(\S+)/i)?.[1] ?? null;
    let host: string | null = null;
    let port: number | null = null;
    if (server) {
      const last = server.includes('=') ? server.split('=').pop()! : server;
      const [h, p] = last.split(':');
      host = h ?? null;
      const n = p ? Number(p) : NaN;
      port = Number.isFinite(n) ? n : null;
    }
    return { enabled, host, port, loopback: isLoopback(host), raw: text };
  }

  // Linux: environment variables are the supported mechanism.
  const httpProxy = (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim();
  if (!httpProxy) return { enabled: false, host: null, port: null, loopback: false };
  try {
    const u = new URL(httpProxy.includes('://') ? httpProxy : `http://${httpProxy}`);
    const n = Number(u.port || 80);
    return {
      enabled: true,
      host: u.hostname,
      port: Number.isFinite(n) ? n : null,
      loopback: isLoopback(u.hostname),
    };
  } catch {
    return { enabled: false, host: null, port: null, loopback: false };
  }
}

/** True when the OS currently routes traffic through the given loopback port. */
export async function isSystemProxyPointingAt(host: string, port: number): Promise<boolean> {
  const snap = await readSystemProxy();
  if (!snap.enabled) return false;
  if (snap.port !== port) return false;
  return isLoopback(snap.host) || snap.host === host;
}

/** Best-effort description of the current proxy for human-readable output. */
export function describeSystemProxy(snap: SystemProxySnapshot): string {
  if (!snap.enabled) return 'disabled';
  return `${snap.host ?? '<unknown>'}:${snap.port ?? '<unknown>'}`;
}

/** Convenience: the machine's hostname, used in diagnostics only. */
export function hostnameSafe(): string {
  try {
    return os.hostname();
  } catch {
    return 'localhost';
  }
}

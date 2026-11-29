import net from 'node:net';
import { ProxyService } from './proxy-service';
import { readSystemProxy } from '../backends/raw/system-proxy';

/**
 * Consistency guard for the "stop Whistle but leave a dangling proxy" failure mode.
 *
 * Rationale: Whistle's system proxy is only meaningful while a Whistle service is
 * listening on that port. If the service stops but the OS proxy still points at
 * the now-dead port, every application on the machine fails with
 * "connection refused" — surfacing as unrelated breakage (input methods, chat
 * apps, sync clients...).
 *
 * The check is deliberately cheap (a TCP connect probe, not `w2 status`, which
 * can block for tens of seconds) so it is safe to run on CLI shutdown.
 */

export interface ReconcileResult {
  /** True when the system proxy was disabled by this call. */
  changed: boolean;
  /** True when something is still listening on the proxy port. */
  serviceListening: boolean;
  reason: string;
  previous?: { host: string | null; port: number | null; description: string };
}

/** Fast TCP connect probe. Resolves true when a listener accepts the connection. */
export function probeTcp(host: string, port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    try {
      socket.connect(port, host);
    } catch {
      done(false);
    }
  });
}

/**
 * Idempotent: safe to call on every exit.
 *
 * Only acts when:
 *  (a) nothing is listening on the proxy port (i.e. Whistle is really down), AND
 *  (b) the system proxy is enabled and points at a loopback address.
 *
 * A non-loopback (corporate / LAN) proxy is never touched.
 */
export async function reconcileProxyWithInstance(opts?: {
  proxy?: ProxyService;
  instanceId?: string;
}): Promise<ReconcileResult> {
  const proxy = opts?.proxy ?? new ProxyService();

  const snap = await readSystemProxy();
  if (!snap.enabled) {
    return { changed: false, serviceListening: false, reason: 'no system proxy enabled' };
  }
  if (!snap.loopback) {
    return {
      changed: false,
      serviceListening: true,
      reason: 'system proxy points at non-loopback host; left untouched',
      previous: { host: snap.host, port: snap.port, description: '' },
    };
  }

  const host = snap.host ?? '127.0.0.1';
  const port = snap.port;
  if (!port) {
    return { changed: false, serviceListening: false, reason: 'system proxy has no port; left untouched' };
  }

  const listening = await probeTcp(host, port);
  if (listening) {
    return {
      changed: false,
      serviceListening: true,
      reason: `a service is still listening on ${host}:${port}; proxy left as-is`,
    };
  }

  const released = await proxy.releaseSystemProxyIfStale(opts?.instanceId);
  return {
    changed: released.released,
    serviceListening: false,
    reason: released.reason,
    previous: released.previous,
  };
}

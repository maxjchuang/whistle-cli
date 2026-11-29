import { W2Client } from '../backends/raw/w2-client';
import { ProxyService } from './proxy-service';
import { CliError } from '../output/errors';

export type InstanceRuntimeStatus = 'running' | 'stopped' | 'unknown';

export interface InstanceStatus {
  status: InstanceRuntimeStatus;
  host: string;
  port: number;
  ui_url: string;
  proxy_url: string;
  raw?: {
    stdout: string;
    stderr: string;
  };
}

function ensureW2Available(res: { commandNotFound: boolean; stderr: string; stdout: string }) {
  if (!res.commandNotFound) return;
  throw new CliError({
    code: 'UNSUPPORTED_OPERATION',
    message: '`w2` command not found on PATH',
    reason: 'whistle-cli uses `w2` as the v1 backend adapter',
    suggested_fix: 'Install whistle: `npm install -g whistle` (or add it as a devDependency).',
  });
}

function inferPortFromOutput(out: string): number | null {
  // Best-effort. Whistle defaults to 8899.
  const m1 = out.match(/\bport\b[^\d]{0,10}(\d{2,5})\b/i);
  if (m1?.[1]) return Number(m1[1]);
  const m2 = out.match(/\bhttps?:\/\/[^\s:]+:(\d{2,5})\b/i);
  if (m2?.[1]) return Number(m2[1]);
  return null;
}

function inferRunningFromOutput(out: string): InstanceRuntimeStatus {
  const s = out.toLowerCase();
  if (s.includes('not running') || s.includes('no running') || s.includes('stopped')) return 'stopped';
  if (s.includes('running') || s.includes('listening') || s.includes('started')) return 'running';
  return 'unknown';
}

export class InstanceService {
  private readonly w2: W2Client;
  private readonly proxy: ProxyService;

  constructor(w2Client?: W2Client, proxyService?: ProxyService) {
    this.w2 = w2Client ?? new W2Client();
    this.proxy = proxyService ?? new ProxyService(this.w2);
  }

  async status(instanceId?: string): Promise<InstanceStatus> {
    const res = await this.w2.status({ instanceId });
    ensureW2Available(res);

    const merged = `${res.stdout}\n${res.stderr}`.trim();
    const status = res.exitCode === 0 ? inferRunningFromOutput(merged) : 'unknown';
    const port = inferPortFromOutput(merged) ?? 8899;
    const host = '127.0.0.1';
    return {
      status,
      host,
      port,
      ui_url: `http://${host}:${port}/`,
      proxy_url: `${host}:${port}`,
      raw: {
        stdout: res.stdout,
        stderr: res.stderr,
      },
    };
  }

  async start(instanceId?: string, port?: number) {
    const res = await this.w2.start({ instanceId, port });
    ensureW2Available(res);
    return res;
  }

  /**
   * Stop the Whistle instance and, critically, release the system proxy.
   *
   * Consistency guarantee: if the OS system proxy points at a local Whistle,
   * stopping the service MUST also disable that proxy. Otherwise every app on
   * the machine is left talking to a dead port (connection refused), which
   * looks like unrelated breakage across all network software.
   */
  async stop(instanceId?: string) {
    const res = await this.w2.stop({ instanceId });
    ensureW2Available(res);

    // Release the proxy after the service is down. Doing this even when `w2 stop`
    // reported a non-zero exit is intentional: a half-stopped service still
    // leaves a dead port behind, so the proxy must not keep pointing at it.
    const proxyRelease = await this.proxy.releaseSystemProxyIfStale(instanceId);

    return { ...res, proxyRelease };
  }

  async restart(instanceId?: string, port?: number) {
    const res = await this.w2.restart({ instanceId, port });
    ensureW2Available(res);
    return res;
  }

  async list(instanceId?: string) {
    const res = await this.w2.list({ instanceId });
    ensureW2Available(res);
    return res;
  }
}


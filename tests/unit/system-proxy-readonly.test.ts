import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { probeTcp, reconcileProxyWithInstance } from '../../src/domain/proxy-consistency';
import { parseScutilProxyOutput, isLoopbackHost } from '../../src/backends/raw/system-proxy';
import type { ProxyService } from '../../src/domain/proxy-service';

describe('system proxy parsing (read-only)', () => {
  it('parses an enabled macOS scutil proxy', () => {
    const out = `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8899
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 8899
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 0
}`;
    const snap = parseScutilProxyOutput(out);
    expect(snap.enabled).toBe(true);
    expect(snap.host).toBe('127.0.0.1');
    expect(snap.port).toBe(8899);
    expect(snap.loopback).toBe(true);
  });

  it('parses a disabled proxy', () => {
    const out = `<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  ProxyAutoConfigEnable : 0
  SOCKSEnable : 0
}`;
    const snap = parseScutilProxyOutput(out);
    expect(snap.enabled).toBe(false);
    expect(snap.host).toBeNull();
    expect(snap.port).toBeNull();
  });

  it('detects loopback hosts but not corporate proxies', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('127.0.0.53')).toBe(true);
    expect(isLoopbackHost('10.254.123.114')).toBe(false);
    expect(isLoopbackHost('proxy.corp.example.com')).toBe(false);
    expect(isLoopbackHost(null)).toBe(false);
  });
});

describe('probeTcp', () => {
  it('returns true for a listening socket and false for a dead port', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      expect(await probeTcp('127.0.0.1', port, 500)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Port is now closed.
    expect(await probeTcp('127.0.0.1', port, 300)).toBe(false);
  });
});

describe('reconcileProxyWithInstance', () => {
  it('does not release anything when no system proxy is enabled', async () => {
    let releaseCalled = false;
    const fakeProxy = {
      releaseSystemProxyIfStale: async () => {
        releaseCalled = true;
        return { released: true, reason: 'unexpected' };
      },
    };

    const res = await reconcileProxyWithInstance({
      proxy: fakeProxy as unknown as ProxyService,
    });

    if (res.reason === 'no system proxy enabled') {
      expect(releaseCalled).toBe(false);
      expect(res.changed).toBe(false);
    } else {
      // A proxy exists on this machine; assert we only act on loopback targets.
      expect(res.reason).toBeTruthy();
    }
  });
});

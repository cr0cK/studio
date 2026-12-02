import { execFileSync } from 'node:child_process';
import type { LookupAddress } from 'node:dns';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { type AddressInfo, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls, { type ConnectionOptions, connect as tlsConnect } from 'node:tls';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  type DownloadOptions,
  downloadImage,
  isGlobalAddress,
  mapLimit,
} from './reference-download.js';

describe('isGlobalAddress', () => {
  test.each([
    ['0.0.0.0', '0.255.255.255'],
    ['0.0.0.0', '0.0.0.0'],
    ['10.0.0.0', '10.255.255.255'],
    ['100.64.0.0', '100.127.255.255'],
    ['127.0.0.0', '127.255.255.255'],
    ['169.254.0.0', '169.254.255.255'],
    ['172.16.0.0', '172.31.255.255'],
    ['192.0.0.0', '192.0.0.255'],
    ['192.0.0.0', '192.0.0.7'],
    ['192.0.0.8', '192.0.0.8'],
    ['192.0.0.170', '192.0.0.170'],
    ['192.0.0.171', '192.0.0.171'],
    ['192.0.2.0', '192.0.2.255'],
    ['192.88.99.0', '192.88.99.255'],
    ['192.88.99.2', '192.88.99.2'],
    ['192.168.0.0', '192.168.255.255'],
    ['198.18.0.0', '198.19.255.255'],
    ['198.51.100.0', '198.51.100.255'],
    ['203.0.113.0', '203.0.113.255'],
    ['224.0.0.0', '239.255.255.255'],
    ['240.0.0.0', '255.255.255.255'],
    ['255.255.255.255', '255.255.255.255'],
    ['::', '::'],
    ['::1', '::1'],
    ['::ffff:0:0', '::ffff:ffff:ffff'],
    ['64:ff9b:1::', '64:ff9b:1:ffff:ffff:ffff:ffff:ffff'],
    ['100::', '100::ffff:ffff:ffff:ffff'],
    ['100:0:0:1::', '100::1:ffff:ffff:ffff:ffff'],
    ['2001::', '2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['2001::', '2001:0:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['2001:2::', '2001:2:0:ffff:ffff:ffff:ffff:ffff'],
    ['2001:10::', '2001:1f:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['2001:db8::', '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['2002::', '2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['3fff::', '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['5f00::', '5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['fc00::', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['fe80::', 'febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
    ['ff00::', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
  ])('refuses both ends of %s through %s', (first, last) => {
    expect(isGlobalAddress(first)).toBe(false);
    expect(isGlobalAddress(last)).toBe(false);
  });

  test.each([
    '192.0.0.9',
    '192.0.0.10',
    '2001:1::1',
    '2001:1::2',
    '2001:1::3',
    '2001:3::',
    '2001:4:112::',
    '2001:20::',
    '2001:30::',
  ])('refuses global registry entries inside blocked ranges (%s)', (address) => {
    expect(isGlobalAddress(address)).toBe(false);
  });

  test.each([
    '64:ff9b::8.8.8.8',
    '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    '4000::',
    '::ffff:8.8.8.8',
    '0000:0000:0000:0000:0000:FFFF:0808:0808',
    '2001:4860:4860::8888%eth0',
    'not an IP',
  ])('refuses %s', (address) => {
    expect(isGlobalAddress(address)).toBe(false);
  });

  test.each([
    '93.184.216.34',
    '100.128.0.0',
    '192.31.196.0',
    '2000::',
    '2001:200::',
    '2001:4860:4860::8888',
    '2606:4700::1111',
    '3fff:1000::',
  ])('allows %s', (address) => {
    expect(isGlobalAddress(address)).toBe(true);
  });
});

const origin = 'https://images.test';
const public4 = { address: '93.184.216.34', family: 4 } as const;
const public6 = { address: '2606:4700::1111', family: 6 } as const;
const private4 = { address: '10.0.0.1', family: 4 } as const;
const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
const jpeg = Buffer.from('ffd8ffe00000', 'hex');
const webp = Buffer.from('524946460800000057454250', 'hex');
const maxBytes = 5 * 1024 * 1024;

function certificate() {
  const dir = mkdtempSync(join(tmpdir(), 'studio-reference-tls-'));
  try {
    const key = join(dir, 'key.pem');
    const cert = join(dir, 'cert.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=images.test',
        '-addext',
        `subjectAltName=DNS:images.test,DNS:cdn.test,IP:${public4.address},IP:${public6.address}`,
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore', timeout: 5_000 },
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('downloadImage', () => {
  let server: Server;
  let port: number;
  let ca: Buffer;
  let bytesSent: number;
  const requests: {
    path: string;
    acceptEncoding: string | undefined;
    connection: string | undefined;
  }[] = [];
  const closed = new Set<string>();
  const connections: {
    host: string;
    port: number | undefined;
    servername: string | undefined;
    all?: LookupAddress[];
    single?: LookupAddress;
  }[] = [];

  const resolve = vi.fn(async (host: string) => {
    if (host === 'private.test') return [private4];
    if (host === 'mixed.test') return [public4, private4];
    if (host === 'cdn.test') return [public6];
    return [public4, public6];
  });

  const connect: NonNullable<DownloadOptions['connect']> = (options) => {
    const { host, lookup } = options;
    if (!host || !lookup) throw new Error('test connection needs a host and lookup');
    const connection: (typeof connections)[number] = {
      host,
      port: options.port,
      servername: options.servername,
    };
    if (!isIP(host)) {
      lookup(host, { all: true }, (error, addresses) => {
        if (error || !Array.isArray(addresses)) throw new Error('expected checked addresses');
        connection.all = addresses;
      });
      lookup(host, { all: false }, (error, address, family) => {
        if (error || typeof address !== 'string' || !family) {
          throw new Error('expected one checked address and family');
        }
        connection.single = { address, family };
      });
    }
    connections.push(connection);
    return tlsConnect({ ...options, host: '127.0.0.1', port });
  };

  function download(url: string, options: DownloadOptions = {}) {
    return downloadImage(url, { resolve, connect, ca, ...options });
  }

  beforeAll(async () => {
    const credentials = certificate();
    ca = credentials.cert;
    server = createServer(credentials, (request, response) => {
      const { pathname: path, searchParams } = new URL(request.url ?? '/', origin);
      requests.push({
        path,
        acceptEncoding: request.headers['accept-encoding'],
        connection: request.headers.connection,
      });
      request.socket.once('close', () => closed.add(path));

      switch (path) {
        case '/png':
          response.writeHead(200, { 'Content-Type': 'text/html' }).end(png);
          break;
        case '/jpeg':
          response.end(jpeg);
          break;
        case '/webp':
          response.end(webp);
          break;
        case '/html':
          response.writeHead(200, { 'Content-Type': 'image/png' }).end('<html>hello</html>');
          break;
        case '/redirect':
          response.writeHead(302, { Location: searchParams.get('to') ?? '/png' }).end();
          break;
        case '/nested/relative':
          response.writeHead(307, { Location: '../png' }).end();
          break;
        case '/loop':
          response.writeHead(301, { Location: '/loop' }).end();
          break;
        case '/too-large': {
          const chunk = Buffer.alloc(64 * 1024);
          response.write(png);
          bytesSent = png.length;
          const timer = setInterval(() => {
            if (bytesSent >= maxBytes * 2) {
              clearInterval(timer);
              response.end();
            } else if (!response.writableNeedDrain) {
              bytesSent += chunk.length;
              response.write(chunk);
            }
          }, 1);
          response.once('close', () => clearInterval(timer));
          break;
        }
        case '/stall':
          break;
        default:
          response.writeHead(404).end();
      }
    });
    await new Promise<void>((ready, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', ready);
    });
    port = (server.address() as AddressInfo).port;
  });

  beforeEach(() => {
    resolve.mockClear();
    requests.length = 0;
    connections.length = 0;
    closed.clear();
    bytesSent = 0;
  });

  afterAll(async () => {
    if (!server?.listening) return;
    server.closeAllConnections();
    await new Promise<void>((done, reject) => {
      server.close((error) => (error ? reject(error) : done()));
    });
  });

  test('pins the connection to the checked addresses in both lookup forms', async () => {
    expect(await download(`${origin}:443/png`)).toEqual({
      ok: true,
      bytes: png,
      type: 'image/png',
    });
    expect(resolve.mock.calls).toEqual([['images.test']]);
    expect(connections).toEqual([
      {
        host: 'images.test',
        port: 443,
        servername: 'images.test',
        all: [public4, public6],
        single: public4,
      },
    ]);
    expect(requests).toMatchObject([{ path: '/png', acceptEncoding: 'identity' }]);
  });

  test('the default HTTPS transport pins lookup, verifies the original host and opens fresh sockets', async () => {
    const connectLocally = tls.connect;
    const calls: ConnectionOptions[] = [];
    const spy = vi
      .spyOn(tls, 'connect')
      .mockImplementation((options: ConnectionOptions | number) => {
        if (typeof options === 'number') throw new Error('expected HTTPS agent TLS options');
        calls.push(options);
        return connectLocally({ ...options, host: '127.0.0.1', port });
      });
    try {
      for (const path of ['/png', '/jpeg']) {
        expect(await downloadImage(origin + path, { resolve, ca })).toMatchObject({ ok: true });
      }
      expect(spy).toHaveBeenCalledTimes(2);
      expect(resolve.mock.calls).toEqual([['images.test'], ['images.test']]);
      expect(requests.map(({ connection }) => connection)).toEqual(['close', 'close']);
      for (const { lookup, servername } of calls) {
        expect(servername).toBe('images.test');
        expect(lookup).toBeTypeOf('function');
        // The resolver fixture returns a private address for this name. The TLS lookup
        // must always return the addresses already checked for images.test.
        const all = vi.fn();
        const single = vi.fn();
        lookup?.('private.test', { all: true }, all);
        lookup?.('private.test', {}, single);
        expect(all.mock.calls).toEqual([[null, [public4, public6]]]);
        expect(single.mock.calls).toEqual([[null, public4.address, public4.family]]);
      }
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(await downloadImage('https://wrong-cert.test/png', { resolve, ca })).toEqual({
        ok: false,
        error: 'TLS certificate does not match host',
      });
      expect(requests).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  test.each([
    ['http://images.test/png', 'not https'],
    ['https://owner@images.test/png', 'credentials not allowed'],
    ['https://:password@images.test/png', 'credentials not allowed'],
    ['https://images.test:444/png', 'port not allowed'],
    ['https://127.0.0.1/png', 'address not allowed: 127.0.0.1'],
    ['https://[::ffff:127.0.0.1]/png', 'address not allowed: ::ffff:7f00:1'],
  ])('refuses %s before DNS or connecting', async (url, error) => {
    expect(await download(url)).toEqual({ ok: false, error });
    expect(resolve).not.toHaveBeenCalled();
    expect(connections).toHaveLength(0);
  });

  test.each([
    [`https://${public4.address}/png`, public4.address],
    [`https://[${public6.address}]/png`, public6.address],
  ])('accepts a public IP literal without DNS (%s)', async (url, host) => {
    expect(await download(url)).toEqual({ ok: true, bytes: png, type: 'image/png' });
    expect(resolve).not.toHaveBeenCalled();
    expect(connections).toEqual([{ host, port: 443, servername: '' }]);
  });

  test('refuses a mixed DNS answer before connecting', async () => {
    expect(await download('https://mixed.test/png')).toEqual({
      ok: false,
      error: 'address not allowed: 10.0.0.1',
    });
    expect(connections).toHaveLength(0);
  });

  test('follows relative redirects and resolves a new HTTPS host separately', async () => {
    const to = encodeURIComponent('https://cdn.test/nested/relative');
    expect(await download(`${origin}/redirect?to=${to}`)).toMatchObject({
      ok: true,
      type: 'image/png',
    });
    expect(resolve.mock.calls).toEqual([['images.test'], ['cdn.test'], ['cdn.test']]);
    expect(connections.map(({ single }) => single)).toEqual([public4, public6, public6]);
    expect(requests.map(({ path }) => path)).toEqual(['/redirect', '/nested/relative', '/png']);
    await vi.waitFor(() => expect(closed).toContain('/redirect'));
  });

  test.each([
    ['http://images.test/png', 'not https'],
    ['https://owner@cdn.test/png', 'credentials not allowed'],
    ['https://:password@cdn.test/png', 'credentials not allowed'],
    ['https://images.test:444/png', 'port not allowed'],
    ['file:///image.png', 'not https'],
    ['https://127.0.0.1/png', 'address not allowed: 127.0.0.1'],
    ['https://[::ffff:127.0.0.1]/png', 'address not allowed: ::ffff:7f00:1'],
    ['https://[::ffff:7f00:1]/', 'address not allowed: ::ffff:7f00:1'],
    ['https://private.test/png', 'address not allowed: 10.0.0.1'],
  ])('refuses a redirect to %s before connecting to it', async (target, error) => {
    const to = encodeURIComponent(target);
    expect(await download(`${origin}/redirect?to=${to}`)).toEqual({ ok: false, error });
    expect(connections.map(({ host }) => host)).toEqual(['images.test']);
    expect(resolve.mock.calls).toEqual(
      target.includes('private.test') ? [['images.test'], ['private.test']] : [['images.test']],
    );
  });

  test('follows three redirects at most', async () => {
    const redirect = (to: string) => `/redirect?to=${encodeURIComponent(to)}`;
    expect(await download(origin + redirect(redirect(redirect('/png'))))).toMatchObject({
      ok: true,
    });
    expect(await download(`${origin}/loop`)).toEqual({ ok: false, error: 'too many redirects' });
    expect(requests.filter(({ path }) => path === '/loop')).toHaveLength(4);
  });

  test.each([
    ['https://wrong-cert.test/png', 'wrong-cert.test'],
    ['https://[2001:4860:4860::8888]/png', ''],
  ])('verifies the TLS certificate against the original host (%s)', async (url, servername) => {
    expect(await download(url)).toEqual({
      ok: false,
      error: 'TLS certificate does not match host',
    });
    expect(connections.map((connection) => connection.servername)).toEqual([servername]);
    expect(requests).toHaveLength(0);
  });

  test('rejects a streaming body when it crosses 5 MB and closes the socket', async () => {
    expect(await download(`${origin}/too-large`)).toEqual({ ok: false, error: 'too large' });
    await vi.waitFor(() => expect(closed).toContain('/too-large'));
    expect(bytesSent).toBeGreaterThan(maxBytes);
    expect(bytesSent).toBeLessThan(maxBytes + 1024 * 1024);
  });

  test('times out a server that never responds and closes the socket', async () => {
    expect(await download(`${origin}/stall`, { timeoutMs: 200 })).toEqual({
      ok: false,
      error: 'timeout',
    });
    await vi.waitFor(() => expect(closed).toContain('/stall'));
  });

  test('aborts an active request and closes the socket', async () => {
    const controller = new AbortController();
    const image = download(`${origin}/stall`, { signal: controller.signal });
    await vi.waitFor(() => expect(requests.map(({ path }) => path)).toEqual(['/stall']));
    controller.abort();
    expect(await image).toEqual({ ok: false, error: 'aborted' });
    await vi.waitFor(() => expect(closed).toContain('/stall'));
  });

  test('settles when aborted during DNS and never connects after lookup finishes', async () => {
    let finish!: (addresses: (typeof public4)[]) => void;
    const resolveHost = vi.fn(
      () =>
        new Promise<(typeof public4)[]>((done) => {
          finish = done;
        }),
    );
    const controller = new AbortController();
    const image = download(`${origin}/png`, {
      resolve: resolveHost,
      signal: controller.signal,
      timeoutMs: 2000,
    });
    expect(resolveHost).toHaveBeenCalledOnce();
    controller.abort();
    expect(await image).toEqual({ ok: false, error: 'aborted' });
    finish([public4]);
    await new Promise<void>((done) => setImmediate(done));
    expect(connections).toHaveLength(0);
  });

  test('uses the same deadline for the initial DNS lookup and a redirect lookup', async () => {
    let finishInitialLookup!: (addresses: (typeof public4)[]) => void;
    let finishRedirectLookup!: (addresses: (typeof public6)[]) => void;
    let redirectStarted!: () => void;
    const redirectLookup = new Promise<void>((ready) => {
      redirectStarted = ready;
    });
    const resolveHost = (host: string) => {
      if (host === 'images.test') {
        return new Promise<(typeof public4)[]>((done) => {
          finishInitialLookup = done;
        });
      }
      redirectStarted();
      return new Promise<(typeof public6)[]>((done) => {
        finishRedirectLookup = done;
      });
    };

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const image = download(`${origin}/redirect?to=https%3A%2F%2Fcdn.test%2Fpng`, {
        resolve: resolveHost,
        timeoutMs: 100,
      });
      await vi.advanceTimersByTimeAsync(75);
      finishInitialLookup([public4]);
      expect(
        await Promise.race([redirectLookup.then(() => 'redirect lookup started'), image]),
      ).toBe('redirect lookup started');
      await vi.advanceTimersByTimeAsync(25);
      expect(await image).toEqual({ ok: false, error: 'timeout' });
      finishRedirectLookup([public6]);
      await vi.advanceTimersByTimeAsync(0);
      expect(connections.map(({ host }) => host)).toEqual(['images.test']);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    ['png', png, 'image/png'],
    ['jpeg', jpeg, 'image/jpeg'],
    ['webp', webp, 'image/webp'],
  ])(
    'recognizes %s by its bytes even without a matching Content-Type',
    async (path, bytes, type) => {
      expect(await download(`${origin}/${path}`)).toEqual({ ok: true, bytes, type });
    },
  );

  test('rejects HTML with an image Content-Type', async () => {
    expect(await download(`${origin}/html`)).toEqual({ ok: false, error: 'not an image' });
  });

  test('reports non-success HTTP statuses', async () => {
    expect(await download(`${origin}/missing`)).toEqual({ ok: false, error: 'http 404' });
  });
});

test('mapLimit caps active work at four and preserves input order', async () => {
  const pending: (() => void)[] = [];
  const items = ['a', 'b', 'c', 'd', 'e', 'f'];
  const mapped = mapLimit(
    items,
    4,
    (item) =>
      new Promise<string>((done) => {
        pending.push(() => done(item.toUpperCase()));
      }),
  );
  expect(pending).toHaveLength(4);
  pending[3]?.();
  await Promise.resolve();
  expect(pending).toHaveLength(5);
  pending[4]?.();
  await Promise.resolve();
  expect(pending).toHaveLength(6);
  for (const finish of pending) finish();
  expect(await mapped).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
});

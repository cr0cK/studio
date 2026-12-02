import { X509Certificate } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Duplex } from 'node:stream';
import { type ConnectionOptions, checkServerIdentity } from 'node:tls';

// Keep every entry whose Globally Reachable value is false, N/A, or blank.
// https://www.iana.org/assignments/iana-ipv4-special-registry
// https://www.iana.org/assignments/iana-ipv6-special-registry
const blockedSubnets = {
  ipv4: [
    ['0.0.0.0', 8],
    ['0.0.0.0', 32],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.0.0', 29],
    ['192.0.0.8', 32],
    ['192.0.0.170', 32],
    ['192.0.0.171', 32],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.88.99.2', 32],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4], // Multicast
    ['240.0.0.0', 4],
    ['255.255.255.255', 32],
  ],
  ipv6: [
    ['::', 128],
    ['::1', 128],
    ['::ffff:0:0', 96],
    ['64:ff9b:1::', 48],
    ['100::', 64],
    ['100:0:0:1::', 64],
    ['2001::', 23],
    ['2001::', 32],
    ['2001:2::', 48],
    ['2001:10::', 28],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['3fff::', 20],
    ['5f00::', 16],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8], // Multicast
  ],
} as const;

// BlockList also matches IPv4 against IPv4-mapped IPv6 subnets.
const blocked = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const family of ['ipv4', 'ipv6'] as const) {
  for (const [address, prefix] of blockedSubnets[family]) {
    blocked[family].addSubnet(address, prefix, family);
  }
}
const globalUnicast = new BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');

export function isGlobalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.ipv4.check(address, 'ipv4');
  return (
    family === 6 &&
    !address.includes('%') &&
    globalUnicast.check(address, 'ipv6') &&
    !blocked.ipv6.check(address, 'ipv6')
  );
}

export interface DownloadOptions {
  resolve?: (host: string) => Promise<{ address: string; family: 4 | 6 }[]>;
  connect?: (options: ConnectionOptions) => Duplex;
  ca?: ConnectionOptions['ca'];
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

type ImageType = 'image/png' | 'image/jpeg' | 'image/webp';
type DownloadResult = { ok: true; bytes: Buffer; type: ImageType } | { ok: false; error: string };
type DownloadHop = Extract<DownloadResult, { ok: true }> | { location: string };

class DownloadError extends Error {}

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const jpegSignature = Buffer.from([0xff, 0xd8, 0xff]);

export function imageType(bytes: Buffer): ImageType {
  if (bytes.subarray(0, pngSignature.length).equals(pngSignature)) return 'image/png';
  if (bytes.subarray(0, jpegSignature.length).equals(jpegSignature)) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  throw new DownloadError('not an image');
}

function parseUrl(input: string, base?: URL): URL {
  try {
    return new URL(input, base);
  } catch {
    throw new DownloadError('invalid url');
  }
}

async function checkedLookup(
  host: string,
  resolve: DownloadOptions['resolve'],
): Promise<LookupFunction> {
  const family = isIP(host);
  const addresses = family
    ? [{ address: host, family }]
    : await (resolve ? resolve(host) : lookup(host, { all: true })).catch(() => {
        throw new DownloadError('could not resolve host');
      });
  const checked = addresses.map(({ address, family }) => {
    if (!isGlobalAddress(address) || isIP(address) !== family) {
      throw new DownloadError(`address not allowed: ${address}`);
    }
    return { address, family };
  });
  const [first] = checked;
  if (!first) throw new DownloadError('could not resolve host');

  return (_host, options, callback) => {
    if (options.all) callback(null, checked);
    else callback(null, first.address, first.family);
  };
}

async function readResponse(response: IncomingMessage, maxBytes: number): Promise<DownloadHop> {
  const status = response.statusCode ?? 0;
  const location = response.headers.location;
  if (redirectStatuses.has(status) && location) return { location };
  if (status < 200 || status >= 300) throw new DownloadError(`http ${status}`);

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > maxBytes) {
      response.destroy();
      throw new DownloadError('too large');
    }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, total);
  return { ok: true, bytes, type: imageType(bytes) };
}

async function requestImage(
  url: URL,
  options: DownloadOptions,
  signal: AbortSignal,
): Promise<DownloadHop> {
  if (url.protocol !== 'https:') throw new DownloadError('not https');
  if (url.username || url.password) throw new DownloadError('credentials not allowed');
  // URL normalizes an explicit default port to the empty string.
  if (url.port) throw new DownloadError('port not allowed');

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const isLiteral = isIP(host) !== 0;
  const lookup = await checkedLookup(host, options.resolve);
  signal.throwIfAborted();
  const tlsOptions = {
    host,
    port: 443,
    lookup,
    ca: options.ca,
    rejectUnauthorized: true,
    servername: isLiteral ? '' : host,
    checkServerIdentity: (_hostname, cert) => {
      // Match IP SANs directly, including IPv6 literals that cannot pass DNS name normalization.
      const matches = isLiteral
        ? new X509Certificate(cert.raw).checkIP(host)
        : !checkServerIdentity(host, cert);
      if (!matches) return new DownloadError('TLS certificate does not match host');
    },
  } satisfies ConnectionOptions;

  const connect = options.connect;
  const req = request({
    ...tlsOptions,
    protocol: 'https:',
    defaultPort: 443,
    path: url.pathname + url.search,
    headers: { 'Accept-Encoding': 'identity' },
    signal,
    // Node uses createConnection directly only when there is no agent.
    ...(connect ? { createConnection: () => connect(tlsOptions) } : { agent: false }),
  });
  try {
    return await new Promise<DownloadHop>((resolve, reject) => {
      req.on('error', reject);
      req.once('upgrade', (_response, socket) => {
        socket.destroy();
        reject(new DownloadError('http 101'));
      });
      req.once('response', (response) => {
        void readResponse(response, options.maxBytes ?? MAX_IMAGE_BYTES).then(resolve, reject);
      });
      req.end();
    });
  } finally {
    req.destroy();
  }
}

async function followRedirects(input: string, options: DownloadOptions, signal: AbortSignal) {
  let url = parseUrl(input);
  for (let redirects = 0; ; redirects++) {
    const result = await requestImage(url, options, signal);
    if (!('location' in result)) return result;
    if (redirects === MAX_REDIRECTS) throw new DownloadError('too many redirects');
    url = parseUrl(result.location, url);
  }
}

export async function downloadImage(
  input: string,
  options: DownloadOptions = {},
): Promise<DownloadResult> {
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  const timer = setTimeout(
    () => controller.abort(new DownloadError('timeout')),
    options.timeoutMs ?? 10_000,
  );
  let onAbort: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    const stopped = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    // DNS lookup itself cannot be cancelled. The race bounds the wait, and an expired
    // lookup cannot open a socket because requestImage checks the signal after it returns.
    return await Promise.race([followRedirects(input, options, signal), stopped]);
  } catch (error) {
    if (options.signal?.aborted) return { ok: false, error: 'aborted' };
    return { ok: false, error: error instanceof DownloadError ? error.message : 'download failed' };
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export async function mapLimit<T, U>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<U>,
): Promise<U[]> {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('invalid concurrency limit');

  const entries = items.entries();
  const results: U[] = [];
  async function worker() {
    for (const [index, item] of entries) {
      results[index] = await fn(item, index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker));
  return results;
}

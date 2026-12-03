import { timingSafeEqual } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import type { AgentTools } from './agent-tools.js';
import { ApiError } from './arguments.js';
import { type Bridge, decisions } from './bridge.js';
import { type Canvas, fontPath, reviewChangedError } from './canvas.js';
import type { History } from './history.js';

const MAX_BODY = 256 * 1024;
/** The longest `studio inbox --wait` the server holds open. */
const MAX_WAIT_S = 120;
const bearerOnly = (path: string) => path.startsWith('/agent/') || path.startsWith('/sdp/');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

const FONT_TYPE: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
} as const;

const DRAW_HEADERS = {
  'x-frame-options': 'SAMEORIGIN',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:",
};

function drawingMessage(message: string): string {
  const escaped = message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<!doctype html><meta charset="utf-8"><title>studio drawing</title><p>${escaped}</p>`;
}

export interface HttpOptions {
  port: number;
  token: string;
  bridge: Bridge;
  canvas: Canvas;
  history: History;
  tools: AgentTools;
  /** The built page; the server answers 503 where it is missing. */
  webDir: string | undefined;
}

const sameToken = (given: string, token: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  type = 'text/plain; charset=utf-8',
  headers: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': type, ...headers });
  res.end(body);
}

const json = (res: ServerResponse, status: number, value: unknown) =>
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');

const UNAUTHORIZED = `<!doctype html><meta charset="utf-8"><title>studio</title>
<p>Open the URL that studio up printed.</p>
`;

function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new ApiError('too-large', 'the body is too large', 413);
    chunks.push(chunk as Buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new ApiError('invalid-json', 'the body is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ApiError('invalid-json', 'the body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function serveStatic(res: ServerResponse, webDir: string | undefined, pathname: string): void {
  if (webDir === undefined) {
    send(res, 503, 'The studio page is not built: run pnpm build.\n');
    return;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    send(res, 400, 'Bad request\n');
    return;
  }
  const relative = normalize(decoded).replace(/^[/\\]+/, '');
  let file = join(webDir, relative);
  if (file !== webDir && !file.startsWith(webDir + sep)) {
    send(res, 404, 'Not found\n');
    return;
  }
  try {
    if (!statSync(file).isFile()) throw new Error('not a file');
  } catch {
    // An unknown path that is not an asset is a page route.
    if (extname(relative) !== '') {
      send(res, 404, 'Not found\n');
      return;
    }
    file = join(webDir, 'index.html');
  }
  try {
    const size = statSync(file).size;
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'content-length': size,
    });
    const stream = createReadStream(file);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  } catch {
    send(res, 503, 'The studio page is not built: run pnpm build.\n');
  }
}

/** The request handler of the studio server: LIV §2 first, then the routes. */
export function createHandler(o: HttpOptions) {
  const cookieName = `studio_${o.port}`;
  const hosts = new Set([`127.0.0.1:${o.port}`, `localhost:${o.port}`]);
  const origins = new Set([`http://127.0.0.1:${o.port}`, `http://localhost:${o.port}`]);
  const { bridge, canvas, history } = o;

  // Draw-specific headers apply to refusals and redirects as well as to rendered documents.
  const sendDrawing = (res: ServerResponse, status: number, html: string) =>
    send(
      res,
      status,
      status === 200 ? html : drawingMessage(html),
      'text/html; charset=utf-8',
      DRAW_HEADERS,
    );

  const review = (id: string, url: URL) => {
    const record = bridge.reviewIteration(Number(id));
    if (record && url.searchParams.get('snapshot') === (record.snapshot ?? '')) return record;
  };

  async function route(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    agent: boolean,
  ): Promise<void> {
    const { pathname } = url;
    const method = req.method ?? 'GET';
    if (pathname.startsWith('/draw/')) {
      if (pathname.startsWith('/draw/history/')) {
        const match = /^\/draw\/history\/([^/]+)\/(before|after)\/([^/]+)$/.exec(pathname);
        const commit = match?.[1];
        const side = match?.[2];
        const encoded = match?.[3];
        if (!commit || (side !== 'before' && side !== 'after') || !encoded)
          return sendDrawing(res, 400, 'Invalid history drawing');
        let item: string;
        try {
          item = decodeURIComponent(encoded);
        } catch {
          return sendDrawing(res, 400, 'Invalid history drawing');
        }
        if (!/^state:[^/]+$/.test(item)) return sendDrawing(res, 400, 'Invalid history drawing');
        const gone = new AbortController();
        res.once('close', () => gone.abort());
        const drawing = await history.draw(commit, side, item, url, gone.signal);
        if (drawing && !res.destroyed) sendDrawing(res, drawing.status, drawing.html);
        return;
      }
      if (pathname.startsWith('/draw/iteration/')) {
        const match = /^\/draw\/iteration\/([1-9]\d*)\/(before|after)\/([^/]+)$/.exec(pathname);
        const id = match?.[1];
        const side = match?.[2];
        const encoded = match?.[3];
        if (!id || (side !== 'before' && side !== 'after') || !encoded)
          return sendDrawing(res, 400, 'Invalid iteration drawing');
        let item: string;
        try {
          item = decodeURIComponent(encoded);
        } catch {
          return sendDrawing(res, 400, 'Invalid iteration drawing');
        }
        if (!/^(?:empty|layout|(?:state|kit|entity):[^/]+)$/.test(item))
          return sendDrawing(res, 400, 'Invalid iteration drawing');
        const record = review(id, url);
        if (!record) return sendDrawing(res, 409, 'The review changed');
        const { status, html } = await canvas.drawReview(record, side, item, url);
        return sendDrawing(res, status, html);
      }
      if (pathname.startsWith('/draw/direction/')) {
        const number = /^\/draw\/direction\/([1-9]\d*)$/.exec(pathname)?.[1];
        if (!number || url.search) return sendDrawing(res, 400, 'Invalid direction');
        const { status, html } = canvas.direction(Number(number));
        if (status !== 200) return sendDrawing(res, status, html);
        // The standalone FND render embeds its direction's fonts in the document.
        return send(res, 200, html, 'text/html; charset=utf-8', {
          ...DRAW_HEADERS,
          'content-security-policy':
            "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; sandbox allow-same-origin",
        });
      }
      const artifact = /^\/draw\/checkpoint\/([1-9]\d*)\/([1-9]\d*)$/.exec(pathname);
      if (pathname.startsWith('/draw/checkpoint/')) {
        const file =
          artifact && bridge.checkpointArtifact(Number(artifact[1]), Number(artifact[2]));
        if (!file) return sendDrawing(res, 404, 'Checkpoint artifact not found');
        const extension = extname(file.path).toLowerCase();
        const type =
          extension === '.md' || extension === '.txt'
            ? 'text/plain; charset=utf-8'
            : (TYPES[extension] ?? 'application/octet-stream');
        return send(res, 200, file.data, type, {
          ...DRAW_HEADERS,
          'content-security-policy': `${DRAW_HEADERS['content-security-policy']}; sandbox`,
        });
      }
      const { status, html } = await canvas.draw(url);
      return sendDrawing(res, status, html);
    }
    const isApi = pathname.startsWith('/api/') || bearerOnly(pathname);
    if (isApi) {
      type Route = { method: 'GET' | 'POST'; run: () => Promise<void> | void; ownerOnly?: boolean };
      const referenceImage = /^\/api\/references\/([^/]*)\/([^/]*)\/image$/.exec(pathname);
      const post = (
        call: (body: Record<string, unknown>) => unknown,
        ownerOnly = false,
      ): Route => ({
        method: 'POST',
        ownerOnly,
        run: async () => json(res, 200, await call(await readJson(req))),
      });
      const routes: Record<string, Route> = {
        '/api/model': { method: 'GET', run: () => json(res, 200, canvas.snapshot()) },
        ...(referenceImage && {
          [pathname]: {
            method: 'GET',
            run: () => {
              const [, set = '', item = ''] = referenceImage;
              const image = bridge.referenceImage(set, item);
              if (!image) throw new ApiError('not-found', 'Reference image not found', 404);
              send(res, 200, image.data, image.type);
            },
          },
        }),
        '/api/iteration/review': {
          method: 'GET',
          run: async () => {
            const record = review(url.searchParams.get('iteration') ?? '', url);
            if (!record) throw reviewChangedError();
            let states: Awaited<ReturnType<Canvas['reviewStates']>>;
            try {
              states = await canvas.reviewStates(record);
            } catch (error) {
              if (error instanceof ApiError) throw error;
              const reason = error instanceof Error ? error.message : String(error);
              throw new ApiError('review-drawing', `Could not load review: ${reason}`, 500);
            }
            json(res, 200, states);
          },
        },
        '/api/history': {
          method: 'GET',
          run: async () => json(res, 200, await history.entries(bridge.historySource())),
        },
        '/api/history/commit': {
          method: 'GET',
          run: async () =>
            json(
              res,
              200,
              await history.detail(url.searchParams.get('commit'), bridge.iterationOpen),
            ),
        },
        '/api/history/undo': post((body) => bridge.undoDesignCommit(body), true),
        [fontPath]: {
          method: 'GET',
          run: async () => {
            const path = url.searchParams.get('path') ?? '';
            const commit = url.searchParams.get('commit');
            const side = url.searchParams.get('side');
            const iteration = url.searchParams.get('iteration');
            let data: string | undefined;
            if (commit !== null) {
              if (
                iteration !== null ||
                (side !== 'before' && side !== 'after') ||
                path.split('/').some((part) => part === '' || part === '.' || part === '..') ||
                /[\\\p{Cc}]/u.test(path)
              )
                throw new ApiError('invalid-argument', 'Invalid history font parameters');
              data = await history.font(commit, side, path);
            } else if (iteration === null) {
              data = canvas.font(path);
            } else {
              const record = review(iteration, url);
              if (!record) throw reviewChangedError();
              data = await canvas.reviewFont(record, side ?? '', path);
            }
            if (data === undefined) return send(res, 404, 'Font not found');
            const type = FONT_TYPE[extname(path)] ?? 'application/octet-stream';
            return send(res, 200, Buffer.from(data, 'base64'), type);
          },
        },
        '/api/state': {
          method: 'GET',
          run: async () => json(res, 200, await bridge.snapshot()),
        },
        '/api/status': { method: 'GET', run: () => json(res, 200, bridge.agentStatus()) },
        '/sdp/open': post((body) => bridge.sdpOpen(body)),
        '/sdp/status': {
          method: 'GET',
          run: async () => json(res, 200, await bridge.sdpStatus(url.searchParams.get('feature'))),
        },
        '/api/stream': {
          method: 'GET',
          run: () => stream(res, () => bridge.attachPage(res, () => canvas.initialError())),
        },
        '/api/chat': {
          method: 'POST',
          run: async () => json(res, 200, bridge.chat(await readJson(req))),
        },
        '/api/answer': {
          method: 'POST',
          run: async () => json(res, 200, bridge.answer(await readJson(req))),
        },
        '/api/annotate': post((body) => bridge.annotate(body), true),
        '/api/reference': post((body) => bridge.reference(body), true),
        '/api/checkpoint-answer': post((body) => bridge.checkpointAnswer(body), true),
        ...Object.fromEntries(
          decisions.map((action) => [
            `/api/iteration/${action}`,
            post((body) => bridge.decide(action, body), true),
          ]),
        ),
        '/agent/stream': { method: 'GET', run: () => stream(res, () => bridge.attachAgent(res)) },
        '/agent/next': {
          method: 'GET',
          run: async () => {
            const wait = Math.min(
              Math.max(Number(url.searchParams.get('wait') ?? 0), 0),
              MAX_WAIT_S,
            );
            const gone = new AbortController();
            res.on('close', () => gone.abort());
            const event = await bridge.next((Number.isFinite(wait) ? wait : 0) * 1000, gone.signal);
            if (event) json(res, 200, event);
            else send(res, 204, '');
          },
        },
        '/agent/hello': post((body) => bridge.hello(body)),
        '/agent/ack': {
          method: 'POST',
          run: async () => json(res, 200, bridge.ack((await readJson(req)).id)),
        },
        '/agent/reply': {
          method: 'POST',
          run: async () => json(res, 200, bridge.reply(await readJson(req))),
        },
        '/agent/ask': {
          method: 'POST',
          run: async () => json(res, 200, bridge.ask(await readJson(req))),
        },
        '/agent/plan': post((body) => bridge.plan(body)),
        '/agent/ready': post((body) => bridge.ready(body)),
        '/agent/failed': post((body) => bridge.failed(body)),
        '/agent/activity': post((body) => bridge.activity(body)),
        '/agent/checkpoint': post((body) => bridge.checkpoint(body)),
        '/agent/references': post((body) => bridge.references(body)),
        '/agent/render': post((body) => o.tools.render(body)),
        '/agent/check': post((body) => o.tools.check(body)),
        '/agent/impact': post((body) => o.tools.impact(body)),
        '/agent/entities': post((body) => o.tools.entities(body)),
        '/agent/archetypes': post((body) => o.tools.archetypes(body)),
      };
      const entry = Object.hasOwn(routes, pathname) ? routes[pathname] : undefined;
      if (!entry) return json(res, 404, { error: { code: 'not-found', message: 'no such route' } });
      if (entry.ownerOnly && agent) {
        return json(res, 401, {
          error: { code: 'unauthorized', message: 'an owner cookie is required' },
        });
      }
      // A GET never changes state: it is not a way to reach a POST route.
      if (method !== entry.method) {
        res.setHeader('allow', entry.method);
        return json(res, 405, { error: { code: 'method', message: `use ${entry.method}` } });
      }
      if (
        agent &&
        pathname.startsWith('/agent/') &&
        pathname !== '/agent/stream' &&
        pathname !== '/agent/next'
      ) {
        bridge.touch();
      }
      await entry.run();
      if (!agent && method === 'POST' && pathname.startsWith('/api/') && res.statusCode < 400) {
        bridge.touch();
      }
      return;
    }
    if (method !== 'GET') {
      res.setHeader('allow', 'GET');
      return send(res, 405, 'Method not allowed\n');
    }
    return serveStatic(res, o.webDir, pathname);
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let draw = req.url?.startsWith('/draw/') ?? false;
    const reply = (status: number, body: string, type?: string, headers = {}) =>
      send(res, status, body, type, draw ? { ...headers, ...DRAW_HEADERS } : headers);
    try {
      // 1. Host: only the studio's own names (a rebinding page reaches us under its own).
      if (!hosts.has((req.headers.host ?? '').toLowerCase())) {
        return reply(403, 'Forbidden: unexpected Host\n');
      }
      if (!req.url?.startsWith('/')) return reply(400, 'Bad request\n');
      const url = new URL(req.url, `http://127.0.0.1:${o.port}`);
      draw ||= url.pathname.startsWith('/draw/');
      const method = req.method ?? 'GET';

      // 2. Who: the agent's bearer, or the browser's cookie.
      const authorization = req.headers.authorization;
      let agent = false;
      let owner = false;
      if (authorization !== undefined) {
        const given = /^Bearer (.+)$/.exec(authorization)?.[1];
        if (given === undefined || !sameToken(given, o.token)) {
          return reply(401, UNAUTHORIZED, 'text/html; charset=utf-8');
        }
        agent = true;
      } else {
        const exchanged = url.searchParams.get('t');
        if (exchanged !== null && method === 'GET') {
          if (!sameToken(exchanged, o.token))
            return reply(401, UNAUTHORIZED, 'text/html; charset=utf-8');
          url.searchParams.delete('t');
          return reply(302, '', 'text/plain; charset=utf-8', {
            'set-cookie': `${cookieName}=${o.token}; HttpOnly; SameSite=Strict; Path=/`,
            location: `${url.pathname}${url.search}`,
          });
        }
        const given = cookieOf(req, cookieName);
        owner = given !== undefined && sameToken(given, o.token);
      }
      if (!agent && !owner) return reply(401, UNAUTHORIZED, 'text/html; charset=utf-8');
      if (!agent && bearerOnly(url.pathname)) {
        return json(res, 401, {
          error: { code: 'unauthorized', message: 'a bearer token is required' },
        });
      }

      if (
        (draw || url.pathname === '/api/model' || url.pathname === fontPath) &&
        method !== 'GET'
      ) {
        res.setHeader('allow', 'GET');
        return reply(405, 'Method not allowed\n');
      }

      // 3. A state-changing request: a POST with a JSON body; from a browser, the studio's Origin.
      if (method !== 'GET' && method !== 'POST') {
        res.setHeader('allow', 'GET, POST');
        return reply(405, 'Method not allowed\n');
      }
      if (method === 'POST' && !agent) {
        const origin = req.headers.origin;
        if (origin === undefined || !origins.has(origin)) {
          return reply(403, 'Forbidden: unexpected Origin\n');
        }
      }
      if (
        method === 'POST' &&
        (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() !==
          'application/json'
      ) {
        return json(res, 415, {
          error: { code: 'content-type', message: 'send application/json' },
        });
      }
      await route(req, res, url, agent);
    } catch (error) {
      if (res.headersSent) return void res.end();
      if (draw) return sendDrawing(res, 500, 'The studio drawing failed');
      if (error instanceof ApiError) {
        const { code, message, files } = error;
        return json(res, error.status, { error: { code, message, files } });
      }
      json(res, 500, { error: { code: 'internal', message: 'the studio server failed' } });
    }
  };
}

/** Opens a server-sent events response, then lets `attach` write to it. */
function stream(res: ServerResponse, attach: () => Promise<void> | void): Promise<void> {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': 'text/event-stream; charset=utf-8',
    connection: 'keep-alive',
  });
  res.write(': open\n\n');
  return Promise.resolve(attach());
}

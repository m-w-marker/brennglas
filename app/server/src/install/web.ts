// Lokaler Server der Installer-Seite, nur Node-Bordmittel: er läuft vor pnpm install (→ plan_installer Phase 5).
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export class BadRequest extends Error {}

export interface Routes {
  page: () => string;
  get: Record<string, () => unknown>;
  post: Record<string, (body: unknown) => unknown>;
}

export interface InstallerServer {
  url: string;
  /** An alle offenen Seiten; „plan“ beginnt einen neuen Lauf, alles außer „progress“ bekommt eine später geöffnete Seite nachgereicht. */
  send: (event: { type: string } & Record<string, unknown>) => void;
  close: () => Promise<void>;
}

const MAX_BODY = 256 * 1024;

function reply(res: ServerResponse, status: number, body: string, type = 'application/json; charset=utf-8'): void {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) throw new BadRequest('body too large');
    chunks.push(c);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  } catch {
    throw new BadRequest('invalid JSON');
  }
}

// Fester Port, damit die Seite ihre Sprachwahl behält (localStorage hängt am Port); ist er belegt, nimmt das System einen freien.
export const PORT = 47110;

export async function startServer(routes: Routes, key = randomBytes(16).toString('hex'), want = PORT): Promise<InstallerServer> {
  const clients = new Set<ServerResponse>();
  const history: string[] = [];
  let port = 0;
  // Der Server startet git, pip und tar: eine fremde Seite im selben Browser darf ihn nicht ansprechen (auch nicht per DNS-Umweg).
  const allowed = (req: IncomingMessage, url: URL): boolean =>
    req.headers.host === `127.0.0.1:${port}` && (url.searchParams.get('k') === key || req.headers['x-key'] === key);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (!allowed(req, url)) return reply(res, 403, '{"error":"forbidden"}');
    if (req.method === 'GET' && url.pathname === '/') return reply(res, 200, routes.page(), 'text/html; charset=utf-8');
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      for (const h of history) res.write(h);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    const name = url.pathname.startsWith('/api/') ? url.pathname.slice(5) : '';
    // hasOwn: „/api/constructor“ darf nicht den Prototyp treffen
    const get = req.method === 'GET' && Object.hasOwn(routes.get, name) ? routes.get[name] : undefined;
    const post = req.method === 'POST' && Object.hasOwn(routes.post, name) ? routes.post[name] : undefined;
    if (!get && !post) return reply(res, 404, '{"error":"not found"}');
    const out = get ? await get() : await post?.(await readBody(req));
    reply(res, 200, JSON.stringify(out ?? {}));
  }

  const server = createServer((req, res) => {
    // Jede Ausnahme hier beendete sonst den ganzen Installer, auch eine kaputte Anfrage ohne Schlüssel (new URL wirft TypeError)
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.end();
      reply(res, e instanceof BadRequest || e instanceof TypeError ? 400 : 500, JSON.stringify({ error: (e as Error).message }));
    });
  });
  const listen = (p: number) => new Promise<void>((ok, fail) => {
    server.once('error', fail);
    server.listen(p, '127.0.0.1', () => { server.off('error', fail); ok(); });
  });
  await listen(want).catch(() => listen(0));
  port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}/?k=${key}`,
    send(event) {
      const line = `data: ${JSON.stringify(event)}\n\n`;
      if (event.type === 'plan') history.length = 0;
      if (event.type !== 'progress') history.push(line);
      for (const c of clients) c.write(line);
    },
    close: () => new Promise<void>((r) => {
      for (const c of clients) c.end();
      server.close(() => r());
      // Eine Anfrage ohne Antwort hielte close sonst für immer offen
      server.closeAllConnections();
    }),
  };
}

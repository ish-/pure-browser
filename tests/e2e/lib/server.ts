/**
 * Test pages over local HTTP. `127.0.0.1` and `localhost` on the same port are two origins
 * (and two sites), for tests that cross a site.
 */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

export type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

/** A page whose title is `title`: tabs, history and the switcher show it. */
export function html(title: string, body = '', head = ''): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;
}

export class TestServer {
  private routes = new Map<string, Handler>();
  private server = http.createServer((req, res) => this.handle(req, res));
  port = 0;

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    // A test that fails before stop() must not keep its process alive.
    this.server.unref();
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  async stop() {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** Serves `body` (HTML unless `type` says otherwise) or a handler at `path`. */
  route(path: string, body: string | Handler, type = 'text/html; charset=utf-8'): this {
    this.routes.set(path, typeof body === 'function' ? body : (_req, res) => {
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(body);
    });
    return this;
  }

  /** The URL of `path` on 127.0.0.1. */
  url(path: string): string {
    return `http://127.0.0.1:${this.port}${path}`;
  }

  /** The URL of `path` on localhost: another origin and another site than `url`. */
  otherOrigin(path: string): string {
    return `http://localhost:${this.port}${path}`;
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const { pathname } = new URL(req.url ?? '/', 'http://x');
    const route = this.routes.get(pathname);
    if (route) return route(req, res);
    // Any other /p/<name> is a plain page titled <name>, so tests need not register each one.
    const m = /^\/p\/([\w.-]+)$/.exec(pathname);
    if (m) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html(m[1], `<h1>${m[1]}</h1>`));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }
}

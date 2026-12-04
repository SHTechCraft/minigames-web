import { existsSync } from "node:fs";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import api from "./index.ts";
import { apiBindings } from "./node-env.ts";

const env = apiBindings(process.env);
if (!env.PUBLIC_ORIGIN) throw new Error('启动前请配置 PUBLIC_ORIGIN');
if (!existsSync('dist/index.html')) throw new Error('启动前请运行 pnpm build');
const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 不在有效范围内');

const site = new Hono();
site.use('*', async (c, next) => {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'same-origin');
  c.header('X-Frame-Options', 'DENY');
  await next();
});
site.all('/api', (c) => api.fetch(c.req.raw, env));
site.all('/api/*', (c) => api.fetch(c.req.raw, env));
site.get('/assets/*', serveStatic({ root: './dist', onFound: (_, c) => { c.header('Cache-Control', 'public, max-age=31536000, immutable'); } }));
site.get('/server-icon.png', serveStatic({ path: './dist/server-icon.png', onFound: (_, c) => { c.header('Cache-Control', 'public, max-age=86400'); } }));
site.get('/', serveStatic({ path: './dist/index.html' }));
site.get('/status', serveStatic({ path: './dist/index.html' }));
site.get('/rankings', serveStatic({ path: './dist/index.html' }));
site.get('/rankings/*', serveStatic({ path: './dist/index.html' }));
site.get('/servers', serveStatic({ path: './dist/index.html' }));
site.get('/catalog', serveStatic({ path: './dist/index.html' }));
site.get('/changes', serveStatic({ path: './dist/index.html' }));
site.get('/users', serveStatic({ path: './dist/index.html' }));
site.get('/account', serveStatic({ path: './dist/index.html' }));

serve({ fetch: site.fetch, port, hostname: process.env.HOST || '127.0.0.1', overrideGlobalObjects: false },
  ({ address, port }) => console.log(`SHTechCraft: ${address}:${port}`));

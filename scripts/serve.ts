// Servidor local de desenvolvimento/teste.
// Sobe a API + o painel (build de dist/) em http://localhost:3000 usando um
// Postgres em memória (pg-mem) — sem precisar de Neon.
// Uso: npm run build:client && npm run dev
// Senha local: admin123 (só para teste local; nunca use em produção).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'admin123';
process.env.WIAPY_WEBHOOK_TOKEN = process.env.WIAPY_WEBHOOK_TOKEN || '';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, '../dist');

const { handleDashboardApi } = await import('../server/routes.ts');
const { default: wiapyHandler } = await import('../api/webhooks/wiapy.ts');
const { getDb } = await import('../server/db/client.ts');

await getDb();
console.log('[venda-ativa] banco em memória pronto (pg-mem)');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(raw);
      }
    });
  });
}

function makeRes(res: http.ServerResponse) {
  return {
    status(code: number) {
      res.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string | string[]) {
      res.setHeader(name, value);
    },
    json(data: unknown) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(data));
    },
    end(data?: string) {
      res.end(data);
    }
  };
}

const server = http.createServer(async (req, res) => {
  const url = req.url || '/';
  try {
    if (url.startsWith('/api/webhooks/wiapy')) {
      const body = await readBody(req);
      const reqLike: any = { method: req.method, headers: req.headers, url, body };
      await wiapyHandler(reqLike, makeRes(res));
      return;
    }
    if (url.startsWith('/api/')) {
      const body = await readBody(req);
      const reqLike: any = { method: req.method, headers: req.headers, url, body };
      await handleDashboardApi(reqLike, makeRes(res));
      return;
    }
    // Arquivos estáticos do build (dist/) + fallback SPA
    let filePath = path.join(DIST, decodeURIComponent(url.split('?')[0]));
    if (url === '/' || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      res.statusCode = 404;
      res.end('Build não encontrado — rode `npm run build:client` primeiro.');
      return;
    }
    res.setHeader('Content-Type', MIME[path.extname(filePath)] || 'application/octet-stream');
    fs.createReadStream(filePath).pipe(res);
  } catch (e) {
    console.error(e);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
  }
});

server.listen(3000, () => {
  console.log('[venda-ativa] rodando em http://localhost:3000');
  console.log(`[venda-ativa] login local: e-mail ${process.env.ADMIN_EMAIL}`);
});

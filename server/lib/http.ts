// Utilidades HTTP para as serverless functions da Vercel.
export interface ReqLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  url?: string;
  body?: unknown;
}

export interface ResLike {
  status(code: number): ResLike;
  setHeader(name: string, value: string | string[]): void;
  json(data: unknown): void;
  end(data?: string): void;
}

export function sendJson(res: ResLike, status: number, data: unknown): void {
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.json(data);
}

// Redirecionamento 302 (ex.: volta do OAuth para o painel). `cookie` é um
// header Set-Cookie opcional (ex.: limpar o cookie de state).
export function sendRedirect(res: ResLike, location: string, cookie?: string): void {
  res.status(302);
  if (cookie) res.setHeader('Set-Cookie', cookie);
  res.setHeader('Location', location);
  res.end();
}

export function sendError(res: ResLike, status: number, message: string): void {
  sendJson(res, status, { ok: false, error: message });
}

export async function readJsonBody(req: ReqLike & { on?: unknown }): Promise<unknown> {
  if (req.body !== undefined && req.body !== null && req.body !== '') {
    if (typeof req.body === 'string') {
      try {
        return JSON.parse(req.body);
      } catch {
        return req.body;
      }
    }
    return req.body;
  }
  return null;
}

// Extrai o path relativo da URL (/api/orders/12 -> /orders/12).
export function apiPath(url: string | undefined): string {
  if (!url) return '/';
  const u = url.split('?')[0];
  return u.replace(/^\/api\/?/, '/') || '/';
}

export function queryParams(url: string | undefined): URLSearchParams {
  if (!url) return new URLSearchParams();
  const q = url.includes('?') ? url.split('?')[1] : '';
  return new URLSearchParams(q);
}

// Autenticação simples do painel: senha via variável de ambiente.
// A sessão é um cookie httpOnly com HMAC-SHA256 da senha + segredo.
// Nada de dados do painel fica exposto sem login.
import crypto from 'node:crypto';

const COOKIE_NAME = 'va_session';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 dias

export function dashboardPassword(): string {
  return process.env.DASHBOARD_PASSWORD || '';
}

function sessionSecret(): string {
  return process.env.SESSION_SECRET || dashboardPassword();
}

export function makeSessionToken(): string {
  const secret = sessionSecret();
  if (!secret) return '';
  return crypto.createHmac('sha256', secret).update('venda-ativa-session').digest('hex');
}

export function isAuthenticated(req: { headers: Record<string, string | string[] | undefined> }): boolean {
  const cookie = getCookie(req, COOKIE_NAME);
  if (!cookie) return false;
  const expected = makeSessionToken();
  if (!expected) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(cookie), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function getCookie(
  req: { headers: Record<string, string | string[] | undefined> },
  name: string
): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  const header = Array.isArray(raw) ? raw.join('; ') : raw;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function sessionCookieHeader(): string {
  const token = makeSessionToken();
  return `${COOKIE_NAME}=${token}; HttpOnly; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax; Secure`;
}

export function clearSessionCookieHeader(): string {
  return `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`;
}

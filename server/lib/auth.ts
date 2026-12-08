// Autenticação do painel: conta por e-mail + senha, guardada na tabela `users`
// só como hash scrypt — nunca em texto claro.
// A sessão é um cookie httpOnly com HMAC-SHA256 da senha + segredo.
// Nada de dados do painel fica exposto sem login.
import crypto from 'node:crypto';

const COOKIE_NAME = 'va_session';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 dias

// scrypt com parâmetros de produção (N=16384, r=8, p=1, 64 bytes).
// Formato guardado: "scrypt:<salt-hex>:<hash-hex>".
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, SCRYPT_OPTS, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (salt.length === 0 || expected.length === 0) return false;
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, expected.length, SCRYPT_OPTS, (err, d) => {
      if (err) reject(err);
      else resolve(d);
    });
  });
  try {
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function dashboardPassword(): string {
  return process.env.DASHBOARD_PASSWORD || '';
}

export function adminEmail(): string {
  return (process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com').toLowerCase().trim();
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

// Login com o Facebook (OAuth) para o Meta Ads — modelo UTMify ("Adicionar
// perfil"). O usuário autoriza com a própria conta do Facebook e escolhe
// quais contas de anúncio ligar; nenhum ID de conta é fixado no código.
//
// O App da Meta (META_APP_ID / META_APP_SECRET, só em variáveis de ambiente)
// precisa do produto "Login do Facebook para Empresas" (app tipo Empresa,
// modo desenvolvimento — uso só do dono, sem revisão pública) com a URI de
// redirecionamento
// https://venda-ativa-standalone.vercel.app/api/meta/oauth/callback registrada
// (e http://localhost:3000/api/meta/oauth/callback para testar local).
//
// Escopo (Fase 1): ads_read + ads_management — ler E controlar (pausar/ativar
// e editar orçamento na Fase 2). business_management não é pedido: listar as
// contas do perfil (/me/adaccounts) funciona só com ads_read/ads_management.
// Se o app exigir uma configuração do Login para Empresas, cadastre o ID da
// configuração em META_OAUTH_CONFIG_ID: aí o diálogo usa config_id (que já
// carrega as permissões escolhidas na configuração) em vez de scope.
//
// O token trocado é de longa duração (~60 dias). A validade fica em
// meta_connections.token_expires_at e o painel avisa antes de expirar.
// O App Secret e os tokens NUNCA vão para log, resposta ou URL.
import crypto from 'node:crypto';
import { GRAPH_VERSION } from './metaAds.js';

const OAUTH_DIALOG = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`;
const OAUTH_TOKEN_URL = `https://graph.facebook.com/${GRAPH_VERSION}/oauth/access_token`;

export const OAUTH_STATE_COOKIE = 'va_meta_oauth_state';
const STATE_MAX_AGE_SECONDS = 600; // 10 minutos para concluir o login
export const TOKEN_EXPIRY_WARNING_DAYS = 7;

export function getMetaAppConfig(): { appId: string; appSecret: string } {
  const appId = (process.env.META_APP_ID || '').trim();
  const appSecret = (process.env.META_APP_SECRET || '').trim();
  if (!appId || !appSecret) {
    throw new Error(
      'O login com o Facebook não está configurado neste painel. Cadastre META_APP_ID e META_APP_SECRET nas variáveis de ambiente (Vercel → Settings → Environment Variables) — veja o README.'
    );
  }
  return { appId, appSecret };
}

// URI de retorno do OAuth: a origem da requisição (em produção, é o domínio
// do painel; localmente, http://localhost:3000). As duas precisam estar
// registradas no App da Meta.
export function oauthRedirectUri(origin: string): string {
  return `${origin.replace(/\/$/, '')}/api/meta/oauth/callback`;
}

export const OAUTH_SCOPE = 'ads_read,ads_management';

export function buildOAuthStartUrl(origin: string, state: string): string {
  const { appId } = getMetaAppConfig();
  const url = new URL(OAUTH_DIALOG);
  url.searchParams.set('client_id', appId);
  url.searchParams.set('redirect_uri', oauthRedirectUri(origin));
  const configId = (process.env.META_OAUTH_CONFIG_ID || '').trim();
  if (configId) {
    // Login do Facebook para Empresas com configuração própria: as
    // permissões (ads_read, ads_management) vêm da configuração do app.
    url.searchParams.set('config_id', configId);
    url.searchParams.set('response_type', 'code');
  } else {
    url.searchParams.set('scope', OAUTH_SCOPE);
  }
  url.searchParams.set('state', state);
  return url.toString();
}

export function makeOAuthState(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function oauthStateCookieHeader(state: string): string {
  return `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}; HttpOnly; Path=/api/meta/oauth; Max-Age=${STATE_MAX_AGE_SECONDS}; SameSite=Lax; Secure`;
}

export function clearOAuthStateCookieHeader(): string {
  return `${OAUTH_STATE_COOKIE}=; HttpOnly; Path=/api/meta/oauth; Max-Age=0; SameSite=Lax; Secure`;
}

export function readOAuthStateCookie(req: {
  headers: Record<string, string | string[] | undefined>;
}): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  const header = Array.isArray(raw) ? raw.join('; ') : raw;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === OAUTH_STATE_COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function statesMatch(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  } catch {
    return false;
  }
}

type FetchImpl = typeof fetch;

interface TokenExchangeResult {
  accessToken: string;
  expiresInSeconds: number | null; // null = sem expiração informada
}

// Troca o `code` do callback por um token de curta duração.
// O App Secret vai só nesta chamada servidor → Meta; nunca em log ou URL.
export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  fetchImpl: FetchImpl = fetch
): Promise<TokenExchangeResult> {
  const { appId, appSecret } = getMetaAppConfig();
  const url = new URL(OAUTH_TOKEN_URL);
  url.searchParams.set('client_id', appId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('code', code);
  const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(30000) });
  const json = (await res.json().catch(() => null)) as {
    access_token?: string;
    expires_in?: number;
    error?: { message?: string };
  } | null;
  if (!res.ok || !json?.access_token) {
    throw new Error(
      `Não foi possível trocar o código do Facebook por um token: ${json?.error?.message ?? `HTTP ${res.status}`}`
    );
  }
  return { accessToken: json.access_token, expiresInSeconds: json.expires_in ?? null };
}

// Troca o token curto por um token de longa duração (~60 dias).
export async function exchangeForLongLivedToken(
  shortLivedToken: string,
  fetchImpl: FetchImpl = fetch
): Promise<TokenExchangeResult> {
  const { appId, appSecret } = getMetaAppConfig();
  const url = new URL(OAUTH_TOKEN_URL);
  url.searchParams.set('grant_type', 'fb_exchange_token');
  url.searchParams.set('client_id', appId);
  url.searchParams.set('client_secret', appSecret);
  url.searchParams.set('fb_exchange_token', shortLivedToken);
  const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(30000) });
  const json = (await res.json().catch(() => null)) as {
    access_token?: string;
    expires_in?: number;
    error?: { message?: string };
  } | null;
  if (!res.ok || !json?.access_token) {
    throw new Error(
      `Não foi possível gerar o token de longa duração: ${json?.error?.message ?? `HTTP ${res.status}`}`
    );
  }
  return { accessToken: json.access_token, expiresInSeconds: json.expires_in ?? null };
}

// Validade do token para a UI: expirado / expirando em breve (7 dias) / ok.
// Sem data conhecida (token manual), não há o que avisar.
export function tokenExpiryInfo(expiresAt: Date | string | null): {
  expiresAt: string | null;
  tokenExpired: boolean;
  tokenExpiringSoon: boolean;
} {
  if (!expiresAt) return { expiresAt: null, tokenExpired: false, tokenExpiringSoon: false };
  const d = new Date(expiresAt);
  const now = Date.now();
  const soon = now + TOKEN_EXPIRY_WARNING_DAYS * 86400000;
  return {
    expiresAt: d.toISOString(),
    tokenExpired: d.getTime() <= now,
    tokenExpiringSoon: d.getTime() > now && d.getTime() <= soon
  };
}

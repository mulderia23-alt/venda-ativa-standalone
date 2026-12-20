// Cliente da Meta Marketing API (Graph API v21.0) + sincronização das
// campanhas ativadas no Gerenciador de Anúncios para a tabela campaign_metrics.
//
// Autenticação: OAuth (login com o Facebook, token de longa duração do perfil
// — ver server/lib/metaOAuth.ts) ou token manual de usuário do sistema. Nos
// dois casos o token fica guardado na tabela meta_connections, no banco do
// usuário — nunca em código, log ou resposta. O cliente recebe o token como
// parâmetro, então o sync funciona igual com qualquer origem de token.
//
// O que a sincronização traz: estrutura (contas → campanhas → conjuntos →
// anúncios) com status e orçamento, e insights diários (gasto, impressões,
// cliques) dos últimos 30 dias, de TODAS as contas ligadas. Não é tempo real
// — a Meta não empurra mudanças; a sincronização roda sozinha a cada 20 min
// (agendador externo → GET /api/meta/cron-sync; a conta Hobby da Vercel só
// permite cron diário), ao abrir a tela Meta se o último
// sync tiver mais de 10 min, e no botão "Sincronizar agora" (Integrações).
import { and, eq, gte, lte } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import type { DB } from '../db/client.js';
import { getFxRateToBrl, convertCentsToBrl, type FxRate } from './fx.js';

export const GRAPH_VERSION = 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

// ------------------------------------------------------------------ erros
export class MetaApiError extends Error {
  code: number | null;
  subcode: number | null;
  fbtraceId: string | null;
  constructor(
    message: string,
    code: number | null = null,
    subcode: number | null = null,
    fbtraceId: string | null = null
  ) {
    super(message);
    this.name = 'MetaApiError';
    this.code = code;
    this.subcode = subcode;
    this.fbtraceId = fbtraceId;
  }
}

// Detalhe do erro Graph para diagnóstico (nunca inclui token): o subcódigo
// distingue, p.ex., "API access blocked" (200/5258xxx = app restrito pela
// Meta) de falta de permissão comum.
export function graphErrorSuffix(err: {
  code?: number;
  error_subcode?: number;
  fbtrace_id?: string;
} | null | undefined): string {
  const parts: string[] = [];
  if (err?.code != null) parts.push(`code=${err.code}`);
  if (err?.error_subcode != null) parts.push(`error_subcode=${err.error_subcode}`);
  if (err?.fbtrace_id) parts.push(`fbtrace_id=${err.fbtrace_id}`);
  return parts.length ? ` [${parts.join(' ')}]` : '';
}

// ------------------------------------------------------------------ tipos
export interface MetaCampaign {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
  dailyBudgetCents: number;
  lifetimeBudgetCents: number;
}

export interface MetaAdset {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
  dailyBudgetCents: number;
  lifetimeBudgetCents: number;
  campaignId: string;
}

export interface MetaAd {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
  campaignId: string;
  adsetId: string;
}

export interface MetaInsightRow {
  date: string; // YYYY-MM-DD (date_start)
  campaignId?: string;
  campaignName?: string;
  adsetId?: string;
  adsetName?: string;
  adId?: string;
  adName?: string;
  spendCents: number;
  impressions: number;
  clicks: number;
}

export interface MetaAdAccount {
  id: string; // só números, sem "act_"
  name: string;
  accountStatus: number; // 1 = ativa, 2 = desabilitada, ...
  currency?: string; // moeda da conta (USD, BRL, ...) — gasto/orçamento vêm nela
}

// account_status da Meta → rótulo pt-BR (como a UTMify mostra).
export function accountStatusLabel(code: number): string {
  switch (code) {
    case 1:
    case 201:
      return 'Ativa';
    case 2:
      return 'Desabilitada';
    case 3:
      return 'Não liquidada';
    case 7:
      return 'Em revisão';
    case 8:
      return 'Em carência';
    case 9:
      return 'Encerrando';
    case 100:
      return 'Pendente de liquidação';
    case 101:
      return 'Em análise';
    default:
      return 'Desabilitada';
  }
}

export interface MetaClient {
  testConnection(
    token: string,
    adAccountId: string
  ): Promise<{ accountName: string; accountStatus: string; currency: string }>;
  // Perfil do Facebook dono do token (OAuth): id + nome.
  fetchProfile(token: string): Promise<{ id: string; name: string }>;
  // Todas as contas de anúncio do perfil (OAuth ou token com acesso).
  listAdAccounts(token: string): Promise<MetaAdAccount[]>;
  listCampaigns(token: string, adAccountId: string): Promise<MetaCampaign[]>;
  listAdsets(token: string, adAccountId: string): Promise<MetaAdset[]>;
  listAds(token: string, adAccountId: string): Promise<MetaAd[]>;
  getInsights(
    token: string,
    adAccountId: string,
    level: 'account' | 'campaign' | 'adset' | 'ad',
    from: string,
    to: string
  ): Promise<MetaInsightRow[]>;
  // Fase 2 — controle real na Graph API (exige ads_management):
  // lê o estado atual do objeto (status/effective_status/orçamento).
  // ANÚNCIO não tem daily_budget/lifetime_budget na Graph: pedir esses
  // campos num Ad devolve (#100) Tried accessing nonexisting field
  // (daily_budget) — era o bug 20/12 que impedia pausar criativo (IMG2).
  getObjectState(
    token: string,
    metaId: string,
    level?: 'campaign' | 'adset' | 'ad'
  ): Promise<MetaObjectState>;
  // Pausa/ativa e CONFIRMA relendo o objeto; devolve o estado relido.
  updateStatus(
    token: string,
    metaId: string,
    status: 'ACTIVE' | 'PAUSED',
    level?: 'campaign' | 'adset' | 'ad'
  ): Promise<MetaObjectState>;
  // Define o orçamento diário (centavos) e CONFIRMA relendo o objeto.
  updateDailyBudget(
    token: string,
    metaId: string,
    dailyBudgetCents: number,
    level?: 'campaign' | 'adset'
  ): Promise<MetaObjectState>;
  // Idem para orçamento vitalício (lifetime_budget): objeto com orçamento
  // vitalício NÃO pode receber daily_budget, senão vira outro tipo de
  // orçamento e o valor digitado não é o que o usuário mandou.
  updateLifetimeBudget(
    token: string,
    metaId: string,
    lifetimeBudgetCents: number,
    level?: 'campaign' | 'adset'
  ): Promise<MetaObjectState>;
}

// Estado relido de uma campanha/conjunto/anúncio na Meta.
export interface MetaObjectState {
  id: string;
  name: string;
  status: string; // ACTIVE | PAUSED | ...
  effectiveStatus: string; // ACTIVE | PAUSED | CAMPAIGN_PAUSED | ...
  dailyBudgetCents: number;
  lifetimeBudgetCents: number;
}

// -------------------------------------------------------------- utilidades
// Aceita "act_6931458613765" ou só "6931458613765"; devolve "act_<números>".
export function normalizeAdAccountId(raw: string): string {
  const digits = String(raw ?? '').trim().replace(/^act_/i, '').replace(/\D/g, '');
  if (!digits) throw new Error('Informe o ID da conta de anúncio.');
  return `act_${digits}`;
}

// ACTIVE → ativo; qualquer outro status (PAUSED, ARCHIVED, DELETED...) → pausado.
// O interruptor do painel reflete o status CONFIGURADO (status), nunca o
// effective_status: effective pode vir CAMPAIGN_PAUSED/IN_PROCESS/WITH_ISSUES
// com o objeto ligado, e usar ele aqui fazia campanha ativa aparecer
// desativada no painel (bug 20/12, ao editar orçamento e no re-sync).
export function metaStatusToPanel(status: string): string {
  return String(status ?? '').toUpperCase() === 'ACTIVE' ? 'ativo' : 'pausado';
}

// A Meta devolve valores como string ("123.45", em reais) — converte p/ centavos.
export function moneyToCents(value: unknown): number {
  const n = typeof value === 'string' ? parseFloat(value) : Number(value ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function intOrZero(value: unknown): number {
  const n = typeof value === 'string' ? parseInt(value, 10) : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

// Data do insight (YYYY-MM-DD) → meia-noite de Brasília, mesma convenção do
// gasto manual — é o que a chave do upsert usa para casar o dia.
export function insightDateToTimestamp(dateStart: string): Date {
  return new Date(`${dateStart}T00:00:00-03:00`);
}

// Chave dia (YYYY-MM-DD, Brasília) para casar linhas no upsert.
export function dayKey(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

// ------------------------------------------------------------ cliente real
type FetchImpl = typeof fetch;

async function graphGet(
  path: string,
  token: string,
  params: Record<string, string> = {},
  fetchImpl: FetchImpl = fetch
): Promise<unknown> {
  const url = new URL(`${GRAPH_BASE}${path}`);
  url.searchParams.set('access_token', token);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(30000) });
  } catch (e) {
    throw new MetaApiError(`Não foi possível falar com a Meta: ${(e as Error).message}`);
  }
  const json = (await res.json().catch(() => null)) as {
    error?: { code?: number; message?: string; error_subcode?: number; fbtrace_id?: string };
  } | null;
  if (!res.ok || json?.error) {
    const code = json?.error?.code ?? null;
    const message = json?.error?.message ?? `Meta respondeu HTTP ${res.status}`;
    if (code === 190) {
      throw new MetaApiError(
        'Token inválido ou expirado (erro 190 da Meta). Gere um novo token e conecte novamente.',
        190
      );
    }
    throw new MetaApiError(
      `Meta respondeu: ${message}${graphErrorSuffix(json?.error)}`,
      code,
      json?.error?.error_subcode ?? null,
      json?.error?.fbtrace_id ?? null
    );
  }
  return json;
}

// Segue a paginação da Graph API (paging.next) até acabar, com teto de 100 páginas.
async function graphList<T>(
  path: string,
  token: string,
  params: Record<string, string>,
  fetchImpl: FetchImpl = fetch
): Promise<T[]> {
  const out: T[] = [];
  let url: string | null = null;
  let first = true;
  let pages = 0;
  while ((first || url) && pages < 100) {
    pages++;
    let page: { data?: T[]; paging?: { next?: string } };
    if (first) {
      first = false;
      page = (await graphGet(path, token, params, fetchImpl)) as typeof page;
    } else {
      // paging.next já traz o access_token na URL; nunca logar a URL.
      const res = await fetchImpl(url as string, { signal: AbortSignal.timeout(30000) });
      page = (await res.json().catch(() => null)) as typeof page;
      if (!res.ok) {
        const err = (page as { error?: { code?: number; message?: string; error_subcode?: number; fbtrace_id?: string } } | null)?.error;
        if (err?.code === 190) {
          throw new MetaApiError(
            'Token inválido ou expirado (erro 190 da Meta). Gere um novo token e conecte novamente.',
            190
          );
        }
        throw new MetaApiError(`Meta respondeu: ${err?.message ?? `HTTP ${res.status}`}${graphErrorSuffix(err)}`, err?.code ?? null, err?.error_subcode ?? null, err?.fbtrace_id ?? null);
      }
    }
    if (Array.isArray(page?.data)) out.push(...page.data);
    url = page?.paging?.next ?? null;
  }
  return out;
}

// ATENÇÃO: daily_budget/lifetime_budget da Graph API já vêm em CENTAVOS
// (unidade mínima da moeda da conta) — diferente de spend dos insights, que
// vem em reais decimais. Não multiplicar por 100 aqui.
// POST na Graph API (Fase 2): o token vai no corpo form-urlencoded, nunca
// na URL. Erros seguem o mesmo padrão do graphGet (190 = token inválido).
async function graphPost(
  path: string,
  token: string,
  params: Record<string, string>,
  fetchImpl: FetchImpl = fetch
): Promise<unknown> {
  const body = new URLSearchParams({ access_token: token, ...params });
  let res: Response;
  try {
    res = await fetchImpl(`${GRAPH_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(30000)
    });
  } catch (e) {
    throw new MetaApiError(`Não foi possível falar com a Meta: ${(e as Error).message}`);
  }
  const json = (await res.json().catch(() => null)) as {
    error?: { code?: number; message?: string; error_subcode?: number; fbtrace_id?: string };
  } | null;
  if (!res.ok || json?.error) {
    const code = json?.error?.code ?? null;
    const message = json?.error?.message ?? `Meta respondeu HTTP ${res.status}`;
    if (code === 190) {
      throw new MetaApiError(
        'Token inválido ou expirado (erro 190 da Meta). Reconecte o perfil em Integrações → Meta Ads.',
        190
      );
    }
    if (code === 200 || code === 10 || code === 294) {
      throw new MetaApiError(
        `A Meta negou a alteração (erro ${code}): ${message} — confira se o perfil foi autorizado com a permissão de gerenciar anúncios (ads_management); se conectou antes dela existir, clique em Reconectar.`,
        code
      );
    }
    throw new MetaApiError(
      `Meta respondeu: ${message}${graphErrorSuffix(json?.error)}`,
      code,
      json?.error?.error_subcode ?? null,
      json?.error?.fbtrace_id ?? null
    );
  }
  return json;
}

function budgetOf(row: Record<string, unknown>): { dailyBudgetCents: number; lifetimeBudgetCents: number } {
  return {
    dailyBudgetCents: intOrZero(row.daily_budget),
    lifetimeBudgetCents: intOrZero(row.lifetime_budget)
  };
}

// A Graph API devolve ids como string ("123") ou como objeto ({ id: "123" }).
function idOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'id' in value) return String((value as { id?: unknown }).id ?? '');
  return '';
}

export const realMetaClient: MetaClient = {
  async testConnection(token, adAccountId) {
    const id = normalizeAdAccountId(adAccountId);
    const row = (await graphGet(`/${id}`, token, { fields: 'name,account_status,currency' })) as {
      name?: string;
      account_status?: number;
      currency?: string;
    };
    if (!row?.name) throw new MetaApiError('A Meta não devolveu o nome da conta — confira o ID e o token.');
    return { accountName: row.name, accountStatus: String(row.account_status ?? ''), currency: String(row.currency ?? 'BRL').toUpperCase() };
  },

  async fetchProfile(token) {
    const row = (await graphGet('/me', token, { fields: 'id,name' })) as {
      id?: string;
      name?: string;
    };
    if (!row?.id || !row?.name) throw new MetaApiError('A Meta não devolveu o perfil — confira o token.');
    return { id: String(row.id), name: String(row.name) };
  },

  async listAdAccounts(token) {
    const rows = await graphList<Record<string, unknown>>('/me/adaccounts', token, {
      fields: 'id,name,account_status,currency',
      limit: '100'
    });
    return rows
      .filter((r) => typeof r.id === 'string' && r.id)
      .map((r) => ({
        id: String(r.id),
        name: String(r.name ?? ''),
        accountStatus: typeof r.account_status === 'number' ? r.account_status : Number(r.account_status ?? 2),
        currency: String(r.currency ?? 'BRL').toUpperCase()
      }));
  },

  async listCampaigns(token, adAccountId) {
    const id = normalizeAdAccountId(adAccountId);
    const rows = await graphList<Record<string, unknown>>(`/${id}/campaigns`, token, {
      fields: 'id,name,status,effective_status,daily_budget,lifetime_budget',
      limit: '100'
    });
    return rows.map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      status: String(r.status ?? ''),
      effectiveStatus: String(r.effective_status ?? r.status ?? ''),
      ...budgetOf(r)
    }));
  },

  async listAdsets(token, adAccountId) {
    const id = normalizeAdAccountId(adAccountId);
    const rows = await graphList<Record<string, unknown>>(`/${id}/adsets`, token, {
      fields: 'id,name,status,effective_status,daily_budget,lifetime_budget,campaign_id',
      limit: '100'
    });
    return rows.map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      status: String(r.status ?? ''),
      effectiveStatus: String(r.effective_status ?? r.status ?? ''),
      campaignId: idOf(r.campaign_id),
      ...budgetOf(r)
    }));
  },

  async listAds(token, adAccountId) {
    const id = normalizeAdAccountId(adAccountId);
    const rows = await graphList<Record<string, unknown>>(`/${id}/ads`, token, {
      fields: 'id,name,status,effective_status,campaign_id,adset_id',
      limit: '100'
    });
    return rows.map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      status: String(r.status ?? ''),
      effectiveStatus: String(r.effective_status ?? r.status ?? ''),
      campaignId: idOf(r.campaign_id),
      adsetId: idOf(r.adset_id)
    }));
  },

  async getInsights(token, adAccountId, level, from, to) {
    const id = normalizeAdAccountId(adAccountId);
    const rows = await graphList<Record<string, unknown>>(`/${id}/insights`, token, {
      fields: 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,date_start',
      level,
      time_increment: '1',
      time_range: JSON.stringify({ since: from, until: to }),
      limit: '500'
    });
    return rows
      .filter((r) => typeof r.date_start === 'string')
      .map((r) => ({
        date: String(r.date_start),
        campaignId: r.campaign_id ? String(r.campaign_id) : undefined,
        campaignName: r.campaign_name ? String(r.campaign_name) : undefined,
        adsetId: r.adset_id ? String(r.adset_id) : undefined,
        adsetName: r.adset_name ? String(r.adset_name) : undefined,
        adId: r.ad_id ? String(r.ad_id) : undefined,
        adName: r.ad_name ? String(r.ad_name) : undefined,
        spendCents: moneyToCents(r.spend),
        impressions: intOrZero(r.impressions),
        clicks: intOrZero(r.clicks)
      }));
  },

  async getObjectState(token, metaId, level) {
    // Anúncio (Ad) NÃO tem daily_budget/lifetime_budget: pedir esses campos
    // devolve (#100) Tried accessing nonexisting field (daily_budget) e a
    // confirmação da pausa falhava, com o interruptor voltando ligado
    // (bug 20/12, criativo IMG2). Campanha/conjunto seguem lendo orçamento.
    const baseFields = 'id,name,status,effective_status';
    const read = async (fields: string) =>
      (await graphGet(`/${metaId}`, token, { fields })) as Record<string, unknown>;
    let row: Record<string, unknown>;
    if (level === 'ad') {
      row = await read(baseFields);
    } else {
      try {
        row = await read(`${baseFields},daily_budget,lifetime_budget`);
      } catch (e) {
        // Nível desconhecido e objeto sem orçamento (ex.: anúncio): relê
        // só os campos que todo objeto tem, em vez de falhar a ação.
        const msg = e instanceof Error ? e.message : '';
        if (e instanceof MetaApiError && e.code === 100 && /nonexisting field \(daily_budget\)/.test(msg)) {
          row = await read(baseFields);
        } else {
          throw e;
        }
      }
    }
    return {
      id: String(row.id ?? metaId),
      name: String(row.name ?? ''),
      status: String(row.status ?? ''),
      effectiveStatus: String(row.effective_status ?? row.status ?? ''),
      ...budgetOf(row)
    };
  },

  async updateStatus(token, metaId, status, level) {
    // Payload leva SÓ status — nunca daily_budget (anúncio nem tem esse campo).
    await graphPost(`/${metaId}`, token, { status });
    // Confirma relendo no nível certo (anúncio sem campos de orçamento).
    return this.getObjectState(token, metaId, level);
  },

  async updateDailyBudget(token, metaId, dailyBudgetCents, level) {
    if (!Number.isFinite(dailyBudgetCents) || dailyBudgetCents <= 0) {
      throw new MetaApiError('Orçamento inválido: informe um valor maior que zero.');
    }
    // Payload leva SÓ daily_budget — nunca status (orçamento não liga/desliga).
    await graphPost(`/${metaId}`, token, { daily_budget: String(Math.round(dailyBudgetCents)) });
    return this.getObjectState(token, metaId, level);
  },

  async updateLifetimeBudget(token, metaId, lifetimeBudgetCents, level) {
    if (!Number.isFinite(lifetimeBudgetCents) || lifetimeBudgetCents <= 0) {
      throw new MetaApiError('Orçamento inválido: informe um valor maior que zero.');
    }
    await graphPost(`/${metaId}`, token, { lifetime_budget: String(Math.round(lifetimeBudgetCents)) });
    return this.getObjectState(token, metaId, level);
  }
};

// ------------------------------------------------------------- sincronização
// Sincronização multi-conta (modelo UTMify): o sync itera sobre todas as
// contas de anúncio LIGADAS do perfil e faz o upsert diário em
// campaign_metrics. Dados da Meta vencem gasto/impressões/cliques/status/
// orçamento; utm_* nunca são apagados; linhas demo nunca são tocadas.
export interface SyncOptions {
  from?: string; // YYYY-MM-DD; padrão: 30 dias atrás
  to?: string; // YYYY-MM-DD; padrão: hoje
  fxRates?: Record<string, number>; // cotação forçada (testes); padrão: fonte pública
}

export interface SyncResult {
  account: string; // nome da primeira conta sincronizada (ou do perfil)
  accounts: number; // quantas contas foram sincronizadas
  campaigns: number;
  adsets: number;
  ads: number;
  days: number;
  inserted: number;
  updated: number;
  skippedDemo: number;
  errors: string[]; // falhas por conta (a conta é pulada e as demais continuam)
  currencies: Array<{ account: string; currency: string; rateToBrl: number; source: string; quotedAt: string; stale: boolean }>;
}

interface UpsertRow {
  level: 'account' | 'campaign' | 'adset' | 'ad';
  metaId: string; // ID real na Meta ('' no nível account)
  metaAccountId: string; // act_<números>
  effectiveStatus: string;
  accountName: string;
  campaignName: string;
  adsetName: string;
  adName: string;
  date: Date;
  status: string;
  spendCents: number;
  budgetCents: number;
  impressions: number;
  clicks: number;
}

function rowKey(r: UpsertRow): string {
  return [
    'meta',
    r.level,
    r.accountName,
    r.campaignName,
    r.adsetName,
    r.adName,
    dayKey(r.date)
  ].join('|');
}

interface AccountSyncCounters {
  campaigns: number;
  adsets: number;
  ads: number;
  days: Set<string>;
  inserted: number;
  updated: number;
  skippedDemo: number;
}

// Sincroniza UMA conta de anúncio: busca estrutura + insights e faz o upsert
// das linhas diárias. O mapa `byKey` é compartilhado entre as contas (a
// chave inclui o nome da conta, então não há colisão entre contas).
async function syncOneAccount(
  db: DB,
  client: MetaClient,
  token: string,
  adAccountId: string,
  from: string,
  to: string,
  byKey: Map<string, typeof schema.campaignMetrics.$inferSelect>,
  fxRates?: Record<string, number>
): Promise<AccountSyncCounters & { currency: string; fx: FxRate }> {
  const counters: AccountSyncCounters = {
    campaigns: 0,
    adsets: 0,
    ads: 0,
    days: new Set(),
    inserted: 0,
    updated: 0,
    skippedDemo: 0
  };

  // 1) Valida o token e pega o nome da conta (erro 190 → desconecta).
  // O 190 é lançado para cima: o token vale para todas as contas.
  const test = await client.testConnection(token, adAccountId);
  const accountName = test.accountName;
  const accountStatus = test.accountStatus;
  // Moeda da conta: spend (insights) e daily_budget vêm NELA (ex.: USD).
  // O painel é em BRL — converte tudo antes de gravar.
  const currency = String(test.currency ?? 'BRL').toUpperCase();
  const forced = fxRates?.[currency];
  const fx: FxRate = forced
    ? { currency, rate: forced, source: 'cotação forçada (teste)', quotedAt: new Date().toISOString(), stale: false }
    : await getFxRateToBrl(currency);
  const conv = (cents: number) => convertCentsToBrl(cents, fx.rate);

  // 2) Busca estrutura + insights ANTES de escrever qualquer linha.
  const [campaigns, adsets, ads] = await Promise.all([
    client.listCampaigns(token, adAccountId),
    client.listAdsets(token, adAccountId),
    client.listAds(token, adAccountId)
  ]);
  const [accountInsights, campaignInsights, adsetInsights, adInsights] = await Promise.all([
    client.getInsights(token, adAccountId, 'account', from, to),
    client.getInsights(token, adAccountId, 'campaign', from, to),
    client.getInsights(token, adAccountId, 'adset', from, to),
    client.getInsights(token, adAccountId, 'ad', from, to)
  ]);
  counters.campaigns = campaigns.length;
  counters.adsets = adsets.length;
  counters.ads = ads.length;

  const campaignById = new Map(campaigns.map((c) => [c.id, c]));
  const adsetById = new Map(adsets.map((a) => [a.id, a]));
  const adById = new Map(ads.map((a) => [a.id, a]));

  // 3) Monta as linhas diárias por nível.
  const rows: UpsertRow[] = [];
  for (const ins of accountInsights) {
    rows.push({
      level: 'account',
      metaId: '',
      metaAccountId: normalizeAdAccountId(adAccountId),
      effectiveStatus: '',
      accountName,
      campaignName: '',
      adsetName: '',
      adName: '',
      date: insightDateToTimestamp(ins.date),
      status: accountStatus === '1' ? 'ativo' : 'pausado',
      spendCents: conv(ins.spendCents),
      budgetCents: 0,
      impressions: ins.impressions,
      clicks: ins.clicks
    });
  }
  for (const ins of campaignInsights) {
    const c = ins.campaignId ? campaignById.get(ins.campaignId) : undefined;
    rows.push({
      level: 'campaign',
      metaId: c?.id ?? ins.campaignId ?? '',
      metaAccountId: normalizeAdAccountId(adAccountId),
      effectiveStatus: c?.effectiveStatus ?? '',
      accountName,
      campaignName: c?.name ?? ins.campaignName ?? '',
      adsetName: '',
      adName: '',
      date: insightDateToTimestamp(ins.date),
      status: c?.status ? metaStatusToPanel(c.status) : '',
      spendCents: conv(ins.spendCents),
      budgetCents: c ? conv(c.dailyBudgetCents || c.lifetimeBudgetCents) : 0,
      impressions: ins.impressions,
      clicks: ins.clicks
    });
  }
  for (const ins of adsetInsights) {
    const a = ins.adsetId ? adsetById.get(ins.adsetId) : undefined;
    const c = a?.campaignId ? campaignById.get(a.campaignId) : undefined;
    rows.push({
      level: 'adset',
      metaId: a?.id ?? ins.adsetId ?? '',
      metaAccountId: normalizeAdAccountId(adAccountId),
      effectiveStatus: a?.effectiveStatus ?? '',
      accountName,
      campaignName: c?.name ?? ins.campaignName ?? '',
      adsetName: a?.name ?? ins.adsetName ?? '',
      adName: '',
      date: insightDateToTimestamp(ins.date),
      status: a?.status ? metaStatusToPanel(a.status) : '',
      spendCents: conv(ins.spendCents),
      budgetCents: a ? conv(a.dailyBudgetCents || a.lifetimeBudgetCents) : 0,
      impressions: ins.impressions,
      clicks: ins.clicks
    });
  }
  for (const ins of adInsights) {
    const ad = ins.adId ? adById.get(ins.adId) : undefined;
    const a = ad?.adsetId ? adsetById.get(ad.adsetId) : undefined;
    const c = ad?.campaignId
      ? campaignById.get(ad.campaignId)
      : a?.campaignId
        ? campaignById.get(a.campaignId)
        : undefined;
    rows.push({
      level: 'ad',
      metaId: ad?.id ?? ins.adId ?? '',
      metaAccountId: normalizeAdAccountId(adAccountId),
      effectiveStatus: ad?.effectiveStatus ?? '',
      accountName,
      campaignName: c?.name ?? ins.campaignName ?? '',
      adsetName: a?.name ?? ins.adsetName ?? '',
      adName: ad?.name ?? ins.adName ?? '',
      date: insightDateToTimestamp(ins.date),
      status: ad?.status ? metaStatusToPanel(ad.status) : '',
      spendCents: conv(ins.spendCents),
      budgetCents: 0,
      impressions: ins.impressions,
      clicks: ins.clicks
    });
  }

  // 3b) Estrutura de hoje: campanha/conjunto/anúncio sem insight hoje ganha
  // uma linha zerada de hoje (com meta_id/status/orçamento atuais), para
  // aparecer na tela com interruptor e orçamento editáveis. Só quando o
  // período termina hoje — sync histórico não inventa linha.
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  if (to === todayStr) {
    const seenToday = new Set(
      rows.filter((r) => dayKey(r.date) === to).map((r) => `${r.level}|${r.metaId}`)
    );
    const todayDate = insightDateToTimestamp(to);
    const base = {
      metaAccountId: normalizeAdAccountId(adAccountId),
      accountName,
      date: todayDate,
      spendCents: 0,
      impressions: 0,
      clicks: 0
    };
    if (!seenToday.has('account|')) {
      rows.push({
        ...base, level: 'account', metaId: '', effectiveStatus: '',
        campaignName: '', adsetName: '', adName: '',
        status: accountStatus === '1' ? 'ativo' : 'pausado', budgetCents: 0
      });
    }
    for (const c of campaigns) {
      if (seenToday.has(`campaign|${c.id}`)) continue;
      rows.push({
        ...base, level: 'campaign', metaId: c.id, effectiveStatus: c.effectiveStatus,
        campaignName: c.name, adsetName: '', adName: '',
        status: c.status ? metaStatusToPanel(c.status) : '',
        budgetCents: conv(c.dailyBudgetCents || c.lifetimeBudgetCents)
      });
    }
    for (const a of adsets) {
      if (seenToday.has(`adset|${a.id}`)) continue;
      rows.push({
        ...base, level: 'adset', metaId: a.id, effectiveStatus: a.effectiveStatus,
        campaignName: campaignById.get(a.campaignId)?.name ?? '', adsetName: a.name, adName: '',
        status: a.status ? metaStatusToPanel(a.status) : '',
        budgetCents: conv(a.dailyBudgetCents || a.lifetimeBudgetCents)
      });
    }
    for (const ad of ads) {
      if (seenToday.has(`ad|${ad.id}`)) continue;
      rows.push({
        ...base, level: 'ad', metaId: ad.id, effectiveStatus: ad.effectiveStatus,
        campaignName: campaignById.get(ad.campaignId)?.name ?? '',
        adsetName: adsetById.get(ad.adsetId)?.name ?? '', adName: ad.name,
        status: ad.status ? metaStatusToPanel(ad.status) : '', budgetCents: 0
      });
    }
  }

  // 3c) Ação manual recente vence sync velho: se Marcos ligou/desligou ou
  // ajustou orçamento pelo painel nos últimos 10 min (ação confirmada
  // relendo a Meta e registrada no log), um sync que buscou a estrutura
  // ANTES da ação não pode desfazer o interruptor/orçamento ao gravar.
  // Fora dessa janela, a Meta volta a ser a fonte (mudança feita direto
  // no Gerenciador aparece normalmente).
  const recentActions = await db
    .select()
    .from(schema.metaActionLog)
    .where(
      and(
        eq(schema.metaActionLog.status, 'ok'),
        gte(schema.metaActionLog.createdAt, new Date(Date.now() - 10 * 60000))
      )
    )
    .orderBy(schema.metaActionLog.id);
  const manualStatus = new Map<string, string>();
  const manualBudget = new Map<string, number>();
  for (const a of recentActions) {
    if (!a.metaId) continue;
    if (a.action === 'ativar') manualStatus.set(a.metaId, 'ativo');
    else if (a.action === 'pausar') manualStatus.set(a.metaId, 'pausado');
    else if (a.action.includes('orcamento')) {
      const cents = parseInt(a.afterValue, 10);
      if (Number.isFinite(cents) && cents > 0) manualBudget.set(a.metaId, cents);
    }
  }
  for (const row of rows) {
    if (!row.metaId) continue;
    const st = manualStatus.get(row.metaId);
    if (st) row.status = st;
    const bg = manualBudget.get(row.metaId);
    if (bg && row.level !== 'ad') row.budgetCents = bg;
  }

  // 4) Upsert: dados da Meta vencem gasto/impressões/cliques/status/orçamento.
  // Campos utm_* nunca são tocados; linhas de demonstração nunca são alteradas
  // (se uma linha demo ocupa a chave, o dia é pulado e contado em skippedDemo).
  // Status vazio (Meta não devolveu status configurado) preserva o anterior:
  // interruptor nunca deriva de effective_status transitório.
  for (const row of rows) {
    counters.days.add(dayKey(row.date));
    const key = rowKey(row);
    const prev = byKey.get(key);
    if (prev) {
      if (prev.isDemo) {
        counters.skippedDemo++;
        continue;
      }
      await db
        .update(schema.campaignMetrics)
        .set({
          status: row.status || prev.status,
          metaId: row.metaId || prev.metaId,
          metaAccountId: row.metaAccountId || prev.metaAccountId,
          effectiveStatus: row.effectiveStatus || prev.effectiveStatus,
          spendCents: row.spendCents,
          budgetCents: row.budgetCents,
          impressions: row.impressions,
          clicks: row.clicks
        })
        .where(eq(schema.campaignMetrics.id, prev.id));
      counters.updated++;
    } else {
      const [created] = await db
        .insert(schema.campaignMetrics)
        .values({
          platform: 'meta',
          level: row.level,
          accountName: row.accountName,
          campaignName: row.campaignName,
          adsetName: row.adsetName,
          adName: row.adName,
          date: row.date,
          status: row.status || 'pausado',
          metaId: row.metaId,
          metaAccountId: row.metaAccountId,
          effectiveStatus: row.effectiveStatus,
          spendCents: row.spendCents,
          budgetCents: row.budgetCents,
          impressions: row.impressions,
          clicks: row.clicks,
          utmCampaign: row.level === 'campaign' ? row.campaignName : '',
          utmSource: 'facebook',
          utmMedium: 'cpc'
        })
        .returning();
      byKey.set(key, created);
      counters.inserted++;
    }
  }
  return { ...counters, currency, fx };
}

// Sincroniza TODAS as contas de anúncio ligadas no perfil (interruptores em
// Integrações → Meta Ads). Uma conta com falha não trava as demais; só o erro
// 190 (token inválido/expirado) interrompe tudo e marca a conexão como
// desconectada, porque o token vale para todas as contas.
export async function syncMetaAds(
  db: DB,
  opts: SyncOptions = {},
  client: MetaClient = realMetaClient
): Promise<SyncResult> {
  const [conn] = await db
    .select()
    .from(schema.metaConnections)
    .where(eq(schema.metaConnections.platform, 'meta'))
    .limit(1);
  if (!conn) {
    throw new Error('Nenhuma conexão com o Meta Ads. Conecte em Integrações → Meta Ads.');
  }
  if (!conn.accessToken) {
    throw new Error('Conexão com o Meta Ads sem token. Desconecte e conecte novamente.');
  }
  const token = conn.accessToken;

  // Contas ligadas: só registros vindos da conexão real com o Gerenciador
  // (source='meta') e com o interruptor ligado. Registros manuais digitados
  // à mão (source='manual') nunca entram no sync — não há token para eles.
  const enabledAccounts = await db
    .select()
    .from(schema.adAccounts)
    .where(
      and(
        eq(schema.adAccounts.platform, 'meta'),
        eq(schema.adAccounts.source, 'meta'),
        eq(schema.adAccounts.enabled, true)
      )
    )
    .orderBy(schema.adAccounts.id);
  let accountIds = enabledAccounts.map((a) => a.accountId).filter(Boolean);
  if (accountIds.length === 0 && conn.adAccountId) {
    // Compatibilidade: conexões manuais antigas sem registro espelhado.
    accountIds = [conn.adAccountId];
  }
  if (accountIds.length === 0) {
    throw new Error(
      'Nenhuma conta de anúncio ativada. Ative ao menos uma conta em Integrações → Meta Ads → Contas de Anúncio.'
    );
  }

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const thirtyDaysAgo = new Date(Date.now() - 29 * 86400000).toLocaleDateString('en-CA', {
    timeZone: 'America/Sao_Paulo'
  });
  const from = opts.from || thirtyDaysAgo;
  const to = opts.to || today;

  // Linhas existentes no período (todas as contas): o upsert casa pela chave
  // (que inclui o nome da conta), então uma única consulta basta.
  const fromDate = new Date(`${from}T00:00:00-03:00`);
  const toDate = new Date(`${to}T23:59:59-03:00`);
  const existing = await db
    .select()
    .from(schema.campaignMetrics)
    .where(
      and(
        eq(schema.campaignMetrics.platform, 'meta'),
        gte(schema.campaignMetrics.date, fromDate),
        lte(schema.campaignMetrics.date, toDate)
      )
    );
  const byKey = new Map(
    existing.map((r) => [
      ['meta', r.level, r.accountName, r.campaignName, r.adsetName, r.adName, dayKey(new Date(r.date))].join('|'),
      r
    ])
  );

  const total: SyncResult = {
    account: conn.profileName || conn.accountName,
    accounts: 0,
    campaigns: 0,
    adsets: 0,
    ads: 0,
    days: 0,
    inserted: 0,
    updated: 0,
    skippedDemo: 0,
    errors: [],
    currencies: []
  };
  const allDays = new Set<string>();
  let firstAccountName = '';

  for (const accountId of accountIds) {
    try {
      const c = await syncOneAccount(db, client, token, accountId, from, to, byKey, opts.fxRates);
      total.accounts++;
      total.currencies.push({ account: accountId, currency: c.currency, rateToBrl: c.fx.rate, source: c.fx.source, quotedAt: c.fx.quotedAt, stale: c.fx.stale });
      total.campaigns += c.campaigns;
      total.adsets += c.adsets;
      total.ads += c.ads;
      total.inserted += c.inserted;
      total.updated += c.updated;
      total.skippedDemo += c.skippedDemo;
      for (const d of c.days) allDays.add(d);
      if (!firstAccountName) {
        const [row] = await db
          .select()
          .from(schema.adAccounts)
          .where(
            and(eq(schema.adAccounts.platform, 'meta'), eq(schema.adAccounts.accountId, accountId))
          )
          .limit(1);
        firstAccountName = row?.name || '';
      }
    } catch (e) {
      if (e instanceof MetaApiError && e.code === 190) {
        await db
          .update(schema.metaConnections)
          .set({ status: 'desconectada' })
          .where(eq(schema.metaConnections.id, conn.id));
        throw e;
      }
      total.errors.push(`${accountId}: ${(e as Error).message}`);
    }
  }

  if (total.accounts === 0) {
    throw new Error(
      total.errors.length ? total.errors.join(' | ') : 'Nenhuma conta pôde ser sincronizada. Confira a conexão em Integrações → Meta Ads.'
    );
  }

  total.days = allDays.size;
  if (firstAccountName) total.account = firstAccountName;

  await db
    .update(schema.metaConnections)
    .set({ lastSyncAt: new Date(), status: 'conectada' })
    .where(eq(schema.metaConnections.id, conn.id));

  return total;
}

// Cliente da Meta Marketing API (Graph API v21.0) + sincronização das
// campanhas ativadas no Gerenciador de Anúncios para a tabela campaign_metrics.
//
// Autenticação por token nesta versão: o token de acesso (usuário do sistema,
// sem expiração, com permissão ads_read) fica guardado na tabela
// meta_connections, no banco do usuário — nunca em código, log ou resposta.
// O fluxo OAuth (login com Facebook) pode substituir este token no futuro:
// o cliente já recebe o token como parâmetro e a tabela já separa a
// credencial por conta de anúncio, então o OAuth só precisaria trocar a
// origem do token.
//
// O que a sincronização traz: estrutura (contas → campanhas → conjuntos →
// anúncios) com status e orçamento, e insights diários (gasto, impressões,
// cliques) dos últimos 30 dias. Não é tempo real — a Meta não empurra
// mudanças; a sincronização busca os dados quando o usuário clica em
// "Atualizar" (tela Meta) ou "Sincronizar agora" (Integrações).
import { and, eq, gte, lte } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import type { DB } from '../db/client.js';

export const GRAPH_VERSION = 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

// ------------------------------------------------------------------ erros
export class MetaApiError extends Error {
  code: number | null;
  constructor(message: string, code: number | null = null) {
    super(message);
    this.name = 'MetaApiError';
    this.code = code;
  }
}

// ------------------------------------------------------------------ tipos
export interface MetaCampaign {
  id: string;
  name: string;
  status: string;
  dailyBudgetCents: number;
  lifetimeBudgetCents: number;
}

export interface MetaAdset {
  id: string;
  name: string;
  status: string;
  dailyBudgetCents: number;
  lifetimeBudgetCents: number;
  campaignId: string;
}

export interface MetaAd {
  id: string;
  name: string;
  status: string;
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

export interface MetaClient {
  testConnection(
    token: string,
    adAccountId: string
  ): Promise<{ accountName: string; accountStatus: string }>;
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
}

// -------------------------------------------------------------- utilidades
// Aceita "act_6931458613765" ou só "6931458613765"; devolve "act_<números>".
export function normalizeAdAccountId(raw: string): string {
  const digits = String(raw ?? '').trim().replace(/^act_/i, '').replace(/\D/g, '');
  if (!digits) throw new Error('Informe o ID da conta de anúncio.');
  return `act_${digits}`;
}

// ACTIVE → ativo; qualquer outro status (PAUSED, ARCHIVED, DELETED...) → pausado.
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
    error?: { code?: number; message?: string; error_subcode?: number };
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
    throw new MetaApiError(`Meta respondeu: ${message}`, code);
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
        const err = (page as { error?: { code?: number; message?: string } } | null)?.error;
        if (err?.code === 190) {
          throw new MetaApiError(
            'Token inválido ou expirado (erro 190 da Meta). Gere um novo token e conecte novamente.',
            190
          );
        }
        throw new MetaApiError(`Meta respondeu: ${err?.message ?? `HTTP ${res.status}`}`, err?.code ?? null);
      }
    }
    if (Array.isArray(page?.data)) out.push(...page.data);
    url = page?.paging?.next ?? null;
  }
  return out;
}

function budgetOf(row: Record<string, unknown>): { dailyBudgetCents: number; lifetimeBudgetCents: number } {
  return {
    dailyBudgetCents: moneyToCents(row.daily_budget),
    lifetimeBudgetCents: moneyToCents(row.lifetime_budget)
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
    const row = (await graphGet(`/${id}`, token, { fields: 'name,account_status' })) as {
      name?: string;
      account_status?: number;
    };
    if (!row?.name) throw new MetaApiError('A Meta não devolveu o nome da conta — confira o ID e o token.');
    return { accountName: row.name, accountStatus: String(row.account_status ?? '') };
  },

  async listCampaigns(token, adAccountId) {
    const id = normalizeAdAccountId(adAccountId);
    const rows = await graphList<Record<string, unknown>>(`/${id}/campaigns`, token, {
      fields: 'id,name,status,daily_budget,lifetime_budget',
      limit: '100'
    });
    return rows.map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      status: String(r.status ?? ''),
      ...budgetOf(r)
    }));
  },

  async listAdsets(token, adAccountId) {
    const id = normalizeAdAccountId(adAccountId);
    const rows = await graphList<Record<string, unknown>>(`/${id}/adsets`, token, {
      fields: 'id,name,status,daily_budget,lifetime_budget,campaign_id',
      limit: '100'
    });
    return rows.map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      status: String(r.status ?? ''),
      campaignId: idOf(r.campaign_id),
      ...budgetOf(r)
    }));
  },

  async listAds(token, adAccountId) {
    const id = normalizeAdAccountId(adAccountId);
    const rows = await graphList<Record<string, unknown>>(`/${id}/ads`, token, {
      fields: 'id,name,status,campaign_id,adset_id',
      limit: '100'
    });
    return rows.map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      status: String(r.status ?? ''),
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
  }
};

// ------------------------------------------------------------- sincronização
export interface SyncOptions {
  from?: string; // YYYY-MM-DD; padrão: 30 dias atrás
  to?: string; // YYYY-MM-DD; padrão: hoje
}

export interface SyncResult {
  account: string;
  campaigns: number;
  adsets: number;
  ads: number;
  days: number;
  inserted: number;
  updated: number;
  skippedDemo: number;
}

interface UpsertRow {
  level: 'account' | 'campaign' | 'adset' | 'ad';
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
  const adAccountId = normalizeAdAccountId(conn.adAccountId);

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const thirtyDaysAgo = new Date(Date.now() - 29 * 86400000).toLocaleDateString('en-CA', {
    timeZone: 'America/Sao_Paulo'
  });
  const from = opts.from || thirtyDaysAgo;
  const to = opts.to || today;

  // 1) Valida o token e pega o nome da conta (erro 190 → desconecta).
  let accountName = conn.accountName;
  let accountStatus = '';
  try {
    const test = await client.testConnection(token, adAccountId);
    accountName = test.accountName;
    accountStatus = test.accountStatus;
  } catch (e) {
    if (e instanceof MetaApiError && e.code === 190) {
      await db
        .update(schema.metaConnections)
        .set({ status: 'desconectada' })
        .where(eq(schema.metaConnections.id, conn.id));
    }
    throw e;
  }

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

  const campaignById = new Map(campaigns.map((c) => [c.id, c]));
  const adsetById = new Map(adsets.map((a) => [a.id, a]));
  const adById = new Map(ads.map((a) => [a.id, a]));

  // 3) Monta as linhas diárias por nível.
  const rows: UpsertRow[] = [];
  for (const ins of accountInsights) {
    rows.push({
      level: 'account',
      accountName,
      campaignName: '',
      adsetName: '',
      adName: '',
      date: insightDateToTimestamp(ins.date),
      status: accountStatus === '1' ? 'ativo' : 'pausado',
      spendCents: ins.spendCents,
      budgetCents: 0,
      impressions: ins.impressions,
      clicks: ins.clicks
    });
  }
  for (const ins of campaignInsights) {
    const c = ins.campaignId ? campaignById.get(ins.campaignId) : undefined;
    rows.push({
      level: 'campaign',
      accountName,
      campaignName: c?.name ?? ins.campaignName ?? '',
      adsetName: '',
      adName: '',
      date: insightDateToTimestamp(ins.date),
      status: c ? metaStatusToPanel(c.status) : 'pausado',
      spendCents: ins.spendCents,
      budgetCents: c ? c.dailyBudgetCents || c.lifetimeBudgetCents : 0,
      impressions: ins.impressions,
      clicks: ins.clicks
    });
  }
  for (const ins of adsetInsights) {
    const a = ins.adsetId ? adsetById.get(ins.adsetId) : undefined;
    const c = a?.campaignId ? campaignById.get(a.campaignId) : undefined;
    rows.push({
      level: 'adset',
      accountName,
      campaignName: c?.name ?? ins.campaignName ?? '',
      adsetName: a?.name ?? ins.adsetName ?? '',
      adName: '',
      date: insightDateToTimestamp(ins.date),
      status: a ? metaStatusToPanel(a.status) : 'pausado',
      spendCents: ins.spendCents,
      budgetCents: a ? a.dailyBudgetCents || a.lifetimeBudgetCents : 0,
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
      accountName,
      campaignName: c?.name ?? ins.campaignName ?? '',
      adsetName: a?.name ?? ins.adsetName ?? '',
      adName: ad?.name ?? ins.adName ?? '',
      date: insightDateToTimestamp(ins.date),
      status: ad ? metaStatusToPanel(ad.status) : 'pausado',
      spendCents: ins.spendCents,
      budgetCents: 0,
      impressions: ins.impressions,
      clicks: ins.clicks
    });
  }

  // 4) Upsert: dados da Meta vencem gasto/impressões/cliques/status/orçamento.
  // Campos utm_* nunca são tocados; linhas de demonstração nunca são alteradas
  // (se uma linha demo ocupa a chave, o dia é pulado e contado em skippedDemo).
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

  let inserted = 0;
  let updated = 0;
  let skippedDemo = 0;
  const days = new Set<string>();
  for (const row of rows) {
    days.add(dayKey(row.date));
    const key = rowKey(row);
    const prev = byKey.get(key);
    if (prev) {
      if (prev.isDemo) {
        skippedDemo++;
        continue;
      }
      await db
        .update(schema.campaignMetrics)
        .set({
          status: row.status,
          spendCents: row.spendCents,
          budgetCents: row.budgetCents,
          impressions: row.impressions,
          clicks: row.clicks
        })
        .where(eq(schema.campaignMetrics.id, prev.id));
      updated++;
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
          status: row.status,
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
      inserted++;
    }
  }

  await db
    .update(schema.metaConnections)
    .set({ lastSyncAt: new Date(), status: 'conectada', accountName })
    .where(eq(schema.metaConnections.id, conn.id));

  return {
    account: accountName,
    campaigns: campaigns.length,
    adsets: adsets.length,
    ads: ads.length,
    days: days.size,
    inserted,
    updated,
    skippedDemo
  };
}

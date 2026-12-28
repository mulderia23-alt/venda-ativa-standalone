// API do painel Venda Ativa (dashboard).
// Todas as rotas exigem login, exceto /auth/login, /auth/logout e /health.
// O webhook da Wiapy é uma função separada (api/webhooks/wiapy.ts) e é público.
import { and, asc, desc, eq, gte, lte, ne, sql } from 'drizzle-orm';
import { getDb, seedIfEmpty, dbErrorDetail, type DB } from './db/client.js';
import { dedupeEvents, isRealEvent, isRealOrder, isTestOrder } from './lib/realData.js';
import * as schema from './db/schema.js';
import { enrichOrder, summarize, campaignMetrics as calcCampaignMetrics, metaFunnel, hourDistribution } from './lib/metrics.js';
import {
  isAuthenticated,
  verifyPassword,
  hashPassword,
  sessionCookieHeader,
  clearSessionCookieHeader
} from './lib/auth.js';
import { sendPurchaseToMeta } from './lib/capi.js';
import {
  UTM_TEMPLATES, slugify, pixelLoaderSnippet, utmScriptSnippet,
  pixelRemoteScript, utmRemoteScript
} from './lib/pixel.js';
import { sendJson, sendError, sendRedirect, apiPath, queryParams, type ReqLike, type ResLike } from './lib/http.js';
import {
  MetaApiError,
  normalizeAdAccountId,
  accountStatusLabel,
  realMetaClient,
  syncMetaAds
} from './lib/metaAds.js';
import { getFxRateToBrl, convertCentsToBrl, convertBrlCentsToCurrency } from './lib/fx.js';
import {
  getMetaAppConfig,
  buildOAuthStartUrl,
  oauthRedirectUri,
  makeOAuthState,
  oauthStateCookieHeader,
  clearOAuthStateCookieHeader,
  readOAuthStateCookie,
  statesMatch,
  exchangeCodeForToken,
  exchangeForLongLivedToken,
  tokenExpiryInfo
} from './lib/metaOAuth.js';

type Handler = (db: DB, req: ReqLike, res: ResLike, params: Record<string, string>) => Promise<void>;

const PUBLIC_PATHS = new Set(['/auth/login', '/auth/logout', '/health', '/meta/oauth/callback', '/meta/cron-sync', '/pixel/config', '/pixel/script.js', '/pixel/utms.js']);

function parseDate(s: string | null, fallback: Date): Date {
  if (!s) return fallback;
  const d = new Date(s.length === 10 ? s + 'T00:00:00-03:00' : s);
  return Number.isNaN(d.getTime()) ? fallback : d;
}

function endOfDay(d: Date): Date {
  // Fim do dia em America/Sao_Paulo, nunca no fuso do servidor: na Vercel
  // (UTC), setHours(23:59) cortava "Hoje" às 20:59 de Brasília e venda das
  // 21:34 sumia de Pedidos/funil (bug 2026-12-17, webhook do Kit).
  const ymd = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  return new Date(new Date(`${ymd}T00:00:00-03:00`).getTime() + 86400000 - 1);
}

async function taxMaps(db: DB) {
  const fees = await db.select().from(schema.paymentFees);
  const costs = await db.select().from(schema.productCosts);
  const [tax] = await db.select().from(schema.taxSettings).limit(1);
  return {
    feeMap: new Map(fees.map((f) => [f.paymentType, f.pct])),
    costMap: new Map(costs.map((c) => [c.product, c.costCents])),
    // Sem imposto no painel (ordem do Marcos 22/12, conta em dólar):
    // ignora qualquer percentual gravado no banco (produção tinha 6%).
    tax: { salesTaxPct: 0, adSpendTaxPct: 0, extraTaxPct: 0 }
  };
}

// Gasto do período: soma as linhas de nível "campaign"; se não houver nenhuma,
// usa o nível "account" (evita dupla contagem).
async function periodSpend(
  db: DB,
  from: Date,
  to: Date,
  account = '',
  platform = '',
  rowFilter?: (r: typeof schema.campaignMetrics.$inferSelect) => boolean
): Promise<number> {
  const all = await db
    .select()
    .from(schema.campaignMetrics)
    .where(and(gte(schema.campaignMetrics.date, from), lte(schema.campaignMetrics.date, to)));
  const rows = all.filter(
    (r) =>
      !r.isDemo &&
      (!account || r.accountName === account) &&
      (!platform || r.platform === platform) &&
      (!rowFilter || rowFilter(r))
  );
  const campaignRows = rows.filter((r) => r.level === 'campaign');
  const use = campaignRows.length > 0 ? campaignRows : rows.filter((r) => r.level === 'account');
  return use.reduce((s, r) => s + r.spendCents, 0);
}

// ------------------------------------------------- chavinha por conta (UTMify)
// Regra do Marcos (17/12 20:56): conta de anúncio desligada some de tudo —
// Resumo, Meta e filtros. Por padrão nenhuma ligada = dashboard vazio; só a
// conta com a chavinha ligada mostra dados/métricas. Campanha pausada DENTRO
// da conta ligada continua aparecendo (com toggle), como na UTMify.
const normActId = (id: string) => String(id || '').replace(/^act_/i, '');
type MetricRow = typeof schema.campaignMetrics.$inferSelect;
async function metaAccountScope(db: DB) {
  const all = await db
    .select()
    .from(schema.adAccounts)
    .where(and(eq(schema.adAccounts.platform, 'meta'), eq(schema.adAccounts.source, 'meta')))
    .orderBy(asc(schema.adAccounts.id));
  const enabled = all.filter((a) => a.enabled);
  const belongs = (r: MetricRow, onlyAccountName = '') =>
    enabled.some(
      (a) =>
        (!onlyAccountName || a.name === onlyAccountName) &&
        ((r.metaAccountId && normActId(r.metaAccountId) === normActId(a.accountId)) ||
          (!r.metaAccountId && !!r.accountName && r.accountName === a.name))
    );
  // Campanhas (nome e ID) das contas ligadas, em qualquer data: é por elas
  // que o pedido (utm_campaign) entra no escopo da conta ligada.
  const metricRows = await db
    .select()
    .from(schema.campaignMetrics)
    .where(eq(schema.campaignMetrics.platform, 'meta'));
  const campaignKeys = (onlyAccountName = '') => {
    const keys = new Set<string>();
    for (const r of metricRows) {
      if (!belongs(r, onlyAccountName)) continue;
      if (r.campaignName) keys.add(r.campaignName);
      if (r.level === 'campaign' && r.metaId) keys.add(r.metaId);
    }
    return keys;
  };
  const orderInScope = (utmCampaign: string, onlyAccountName = '') => {
    // Venda sem UTM não dá para atribuir a conta nenhuma: com alguma conta
    // ligada e sem filtro de conta, ela continua no Resumo (avisada como
    // "sem UTM", nunca escondida); puxando uma conta no filtro, sai.
    // Venda atribuída a conta desligada nunca aparece.
    if (!utmCampaign) return !onlyAccountName;
    const keys = campaignKeys(onlyAccountName);
    // utm_campaign pode vir "nome|id" (padrão UTMify) — casa qualquer parte.
    return utmCampaign.split('|').some((p) => keys.has(p.trim()));
  };
  return {
    all,
    enabled,
    enabledNames: enabled.map((a) => a.name).filter(Boolean),
    hasEnabled: enabled.length > 0,
    belongs,
    orderInScope,
    campaignKeys
  };
}

// Fonte única de eventos reais no escopo da conta ligada: Resumo, Eventos
// e aba Meta contam IC/PageView daqui, no mesmo período — é o que faz os
// números coexistirem entre telas. Teste/demonstração fora; sem conta
// ligada, vazio (regra da chavinha). Evento sem utm_campaign entra com
// alguma conta ligada e sem filtro de conta (linha "sem UTM" na Meta),
// igual à venda sem UTM; atribuído a conta desligada nunca aparece.
type MetaScope = Awaited<ReturnType<typeof metaAccountScope>>;
async function scopedRealEvents(
  db: DB,
  from: Date,
  to: Date,
  scope: MetaScope,
  account = ''
) {
  if (!scope.hasEnabled) return [];
  if (account && !scope.enabledNames.includes(account)) return [];
  const rows = await db
    .select()
    .from(schema.pixelEvents)
    .where(and(gte(schema.pixelEvents.occurredAt, from), lte(schema.pixelEvents.occurredAt, to)))
    .orderBy(desc(schema.pixelEvents.occurredAt));
  const real = rows.filter((e) => isRealEvent(e) && scope.orderInScope(e.utmCampaign, account));
  // Purchase só conta com pedido real aprovado correspondente: Purchase
  // órfão (pedido de teste filtrado, apagado ou nunca registrado) não é
  // venda — era o Purchase 4 × pedidos aprovados 3 de 22/12.
  const approvedOrders = (await db.select().from(schema.orders)).filter(
    (o) => o.status === 'aprovada' && isRealOrder(o)
  );
  const approvedKeys = new Set<string>();
  for (const o of approvedOrders) {
    if (o.externalId) approvedKeys.add(String(o.externalId));
    approvedKeys.add(`order-${o.id}`);
  }
  const reconciled = real.filter(
    (e) => e.eventName !== 'Purchase' || approvedKeys.has(String(e.externalId ?? ''))
  );
  return dedupeEvents(reconciled);
}

function publicOrder(o: typeof schema.orders.$inferSelect) {
  const { rawPayload, ...rest } = o as Record<string, unknown>;
  // Plataforma derivada da origem real do registro (sem coluna nova):
  // payload Wiapy tem payment, Hotmart tem data/event, sem payload é
  // cadastro manual/importação. Nunca inventa plataforma.
  const raw = (rawPayload ?? {}) as Record<string, unknown>;
  const platform = raw.payment
    ? 'Wiapy'
    : raw.data || raw.event
      ? 'Hotmart'
      : 'Manual/Importação';
  return { ...rest, platform };
}

function publicPixel(p: typeof schema.pixels.$inferSelect) {
  const { accessToken, ...rest } = p;
  return { ...rest, accessTokenSet: accessToken.length > 0 };
}

function publicWebhook(w: typeof schema.webhooks.$inferSelect, origin: string) {
  const { token, ...rest } = w;
  return {
    ...rest,
    tokenSet: token.length > 0,
    receiveUrl: `${origin}/api/webhooks/${w.platform}`
  };
}

function getOrigin(req: ReqLike): string {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const h = Array.isArray(host) ? host[0] : host;
  if (!h) return '';
  const proto = req.headers['x-forwarded-proto'];
  const p = Array.isArray(proto) ? proto[0] : proto || 'https';
  return `${p}://${h}`;
}

// ------------------------------------------------------------------ handlers
const routes: Array<{ method: string; pattern: RegExp; handler: Handler }> = [];

function route(method: string, pattern: string, handler: Handler) {
  const regex = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, '([^/]+)') + '$');
  routes.push({ method, pattern: regex, handler });
  return handler;
}

function matchPattern(pattern: RegExp, path: string): Record<string, string> | null {
  const m = path.match(pattern);
  if (!m) return null;
  return { id: m[1] };
}

// --------------------------------------------------------------------- auth
// Login por e-mail + senha, validados contra a tabela `users` (hash scrypt).
// A conta inicial é criada no seed a partir de ADMIN_EMAIL + DASHBOARD_PASSWORD.
route('POST', '/auth/login', async (db, req, res) => {
  const body = (req.body ?? {}) as { email?: string; password?: string };
  const email = String(body.email ?? '')
    .toLowerCase()
    .trim();
  const password = String(body.password ?? '');
  if (!email || !password) {
    return sendError(res, 400, 'Informe e-mail e senha.');
  }
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
  if (!user) {
    return sendError(res, 401, 'E-mail ou senha incorretos.');
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) return sendError(res, 401, 'E-mail ou senha incorretos.');
  res.setHeader('Set-Cookie', sessionCookieHeader());
  return sendJson(res, 200, { ok: true });
});

route('POST', '/auth/logout', async (_db, _req, res) => {
  res.setHeader('Set-Cookie', clearSessionCookieHeader());
  return sendJson(res, 200, { ok: true });
});

route('GET', '/auth/me', async (db, _req, res) => {
  const [user] = await db.select().from(schema.users).orderBy(asc(schema.users.id)).limit(1);
  return sendJson(res, 200, {
    ok: true,
    authenticated: true,
    user: user ? { email: user.email, name: user.name } : null
  });
});

// Troca de senha da conta logada (exige login; pede a senha atual).
route('POST', '/auth/change-password', async (db, req, res) => {
  const body = (req.body ?? {}) as {
    currentPassword?: string;
    newPassword?: string;
    confirmPassword?: string;
  };
  const current = String(body.currentPassword ?? '');
  const next = String(body.newPassword ?? '');
  const confirm = String(body.confirmPassword ?? '');
  if (!current || !next || !confirm) {
    return sendError(res, 400, 'Preencha a senha atual, a nova senha e a confirmação.');
  }
  if (next.length < 8) {
    return sendError(res, 400, 'A nova senha precisa ter pelo menos 8 caracteres.');
  }
  if (next !== confirm) {
    return sendError(res, 400, 'A nova senha e a confirmação não são iguais.');
  }
  const [user] = await db.select().from(schema.users).orderBy(asc(schema.users.id)).limit(1);
  if (!user) return sendError(res, 404, 'Conta não encontrada.');
  const ok = await verifyPassword(current, user.passwordHash);
  if (!ok) return sendError(res, 401, 'Senha atual incorreta.');
  await db
    .update(schema.users)
    .set({ passwordHash: await hashPassword(next) })
    .where(eq(schema.users.id, user.id));
  return sendJson(res, 200, { ok: true });
});

route('GET', '/health', async (_db, _req, res) => {
  return sendJson(res, 200, { ok: true, service: 'venda-ativa', version: 'pixel-utms-v1', time: new Date().toISOString() });
});

// ------------------------------------------------------------------ resumo
route('GET', '/summary', async (db, req, res) => {
  const q = queryParams(req.url);
  const now = new Date();
  const from = parseDate(q.get('from'), new Date(now.getFullYear(), now.getMonth(), 1));
  const to = endOfDay(parseDate(q.get('to'), now));
  const { feeMap, costMap, tax } = await taxMaps(db);
  const fProduct = q.get('product') || '';
  const fSource = q.get('source') || '';
  const fPlatform = q.get('platform') || '';
  const fAccount = q.get('account') || '';
  const fType = q.get('type') || ''; // status ou forma de pagamento
  const platformAliases: Record<string, string[]> = { meta: ['fb','facebook','meta','instagram','ig'], google: ['google','gads'], tiktok: ['tiktok','tt'], kwai: ['kwai'], taboola: ['taboola'] };
  // Chavinha por conta: no escopo Meta (padrão), só entra dado de conta
  // ligada. Nenhuma ligada = dashboard vazio honesto. Filtro de conta só
  // enxerga conta ligada (conta desligada no filtro = nada).
  const scope = await metaAccountScope(db);
  const metaScope = !fPlatform || fPlatform === 'meta';
  const accountInScope = !fAccount || scope.enabledNames.includes(fAccount);
  const rawOrderRows = (
    await db
      .select()
      .from(schema.orders)
      .where(and(gte(schema.orders.date, from), lte(schema.orders.date, to)))
  ).filter((o) => isRealOrder(o));
  const allOrderRows = !metaScope
    ? rawOrderRows
    : !accountInScope || !scope.hasEnabled
      ? []
      : rawOrderRows.filter((o) => scope.orderInScope(o.utmCampaign, fAccount));
  const orderRows = allOrderRows.filter((o) => {
    if (fProduct && o.product !== fProduct) return false;
    if (fSource && (o.utmSource || o.src) !== fSource) return false;
    if (fPlatform) { const src=(o.utmSource||o.src||'').toLowerCase(); if (!(platformAliases[fPlatform]||[fPlatform]).some(a=>src.includes(a))) return false; }
    if (fType && o.status !== fType && o.paymentType !== fType) return false;
    return true;
  });
  const enriched = orderRows.map((o) =>
    enrichOrder(
      {
        status: o.status,
        amountCents: o.amountCents,
        gatewayFeeCents: o.gatewayFeeCents,
        partnerFeeCents: o.partnerFeeCents,
        paymentType: o.paymentType,
        product: o.product
      },
      feeMap,
      costMap,
      tax
    )
  );
  const spendCents = await periodSpend(
    db,
    from,
    to,
    fAccount,
    fPlatform,
    metaScope
      ? (r) =>
          scope.hasEnabled &&
          accountInScope &&
          (fAccount ? r.platform === 'meta' && scope.belongs(r, fAccount) : r.platform !== 'meta' || scope.belongs(r))
      : undefined
  );
  const expenseRows = await db
    .select()
    .from(schema.expenses)
    .where(and(gte(schema.expenses.date, from), lte(schema.expenses.date, to)));
  // Sem conta ligada, por padrão nada aparece — nem despesa adicional.
  const expensesCents =
    metaScope && !scope.hasEnabled
      ? 0
      : expenseRows.filter((e) => !e.isDemo).reduce((s, e) => s + e.amountCents, 0);
  const summary = summarize({ orders: enriched, spendCents, expensesCents });

  // Funil (contagem de eventos no período, valores brutos, sem forçar
  // decrescente: a página do galinheiro não tem carrinho — AddToCart é 0 por
  // desenho — e travar o IC e o Purchase pelo AddToCart zeraria os dois
  // mesmo com vendas reais. O funil do Resumo mostra os números como são.)
  const scopedEvents = metaScope
    ? await scopedRealEvents(db, from, to, scope, fAccount)
    : dedupeEvents(
        (
          await db
            .select()
            .from(schema.pixelEvents)
            .where(and(gte(schema.pixelEvents.occurredAt, from), lte(schema.pixelEvents.occurredAt, to)))
        ).filter((e) => isRealEvent(e))
      );
  const funnelEvents = scopedEvents.filter((e) => {
    if (fSource && (e.utmSource || e.src) !== fSource) return false;
    if (fPlatform) {
      const src = (e.utmSource || e.src || '').toLowerCase();
      if (!(platformAliases[fPlatform] || [fPlatform]).some((a) => src.includes(a))) return false;
    }
    return true;
  });
  const count = (n: string) => funnelEvents.filter((e) => e.eventName === n).length;
  const funnel = {
    pageView: count('PageView'),
    viewContent: count('ViewContent'),
    addToCart: count('AddToCart'),
    initiateCheckout: count('InitiateCheckout'),
    purchase: count('Purchase')
  };

  // Vendas por produto / fonte / pagamento (só aprovadas)
  const approved = orderRows.filter((o) => o.status === 'aprovada');
  const byKey = (key: (o: (typeof orderRows)[number]) => string) => {
    const map = new Map<string, { sales: number; grossCents: number }>();
    for (const o of approved) {
      const k = key(o) || '(sem informação)';
      const cur = map.get(k) ?? { sales: 0, grossCents: 0 };
      cur.sales += 1;
      cur.grossCents += o.amountCents - o.gatewayFeeCents - o.partnerFeeCents;
      map.set(k, cur);
    }
    return [...map.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.grossCents - a.grossCents);
  };
  const noUtm = approved.filter(
    (o) => !o.utmSource && !o.utmMedium && !o.utmCampaign && !o.utmContent && !o.utmTerm
  ).length;

  // Metas do período
  const goalRows = await db
    .select()
    .from(schema.goals)
    .where(and(gte(schema.goals.date, from), lte(schema.goals.date, to)))
    .orderBy(asc(schema.goals.date));

  // ---- dados novos do Resumo (modelo UTMify) ----
  // Vendas pendentes (valor bruto) e taxas das vendas aprovadas.
  const pendingEnriched = enriched.filter((o) => o.status === 'pendente');
  const pendingCents = pendingEnriched.reduce((s, o) => s + o.grossCents, 0);
  const approvedEnriched = enriched.filter((o) => o.status === 'aprovada');
  // Taxas exibidas = só taxa da forma de pagamento das aprovadas.
  // Sem imposto no painel (ordem do Marcos 22/12, conta em dólar).
  // A taxa do gateway já saiu do Fat Bruto e vai à parte
  // (gatewayFeesCents, só para conferência).
  // Bruto − Taxas − Custo = Líquido, centavo a centavo.
  const methodFeesCents = approvedEnriched.reduce((s, o) => s + o.methodFeeCents, 0);
  const salesTaxCents = 0;
  const gatewayFeesCents = approvedEnriched.reduce((s, o) => s + o.gatewayFeeCents, 0);
  const feesCents = methodFeesCents;
  const metaAdsTaxCents = 0;
  const totalOrders = orderRows.length;
  const refundPct = totalOrders > 0 ? (summary.salesRefunded / totalOrders) * 100 : null;
  const chargebackPct = totalOrders > 0 ? (summary.salesChargeback / totalOrders) * 100 : null;
  // Vendas por hora (00h–23h, fuso de Brasília), só aprovadas.
  const salesByHour = hourDistribution(approved.map((o) => o.createdAt));

  // Funil de Conversão (Meta Ads): Cliques (Meta) → PageView → ICs →
  // Vendas Inic. → Vendas Apr. Percentuais sobre os Cliques. Vendas Inic.
  // pode ser maior que os ICs — esperado, não é erro.
  const metricRows = await db
    .select()
    .from(schema.campaignMetrics)
    .where(
      and(
        eq(schema.campaignMetrics.platform, 'meta'),
        gte(schema.campaignMetrics.date, from),
        lte(schema.campaignMetrics.date, to)
      )
    );
  const scopedMetricRows = metricRows.filter((r) => !r.isDemo && scope.belongs(r, fAccount));
  const campaignLevel = scopedMetricRows.filter((r) => r.level === 'campaign');
  const clickRows = campaignLevel.length > 0 ? campaignLevel : scopedMetricRows.filter((r) => r.level === 'account');
  const metaClicks = clickRows.reduce((s, r) => s + r.clicks, 0);
  const metaAdsFunnel = metaFunnel({
    clicks: metaClicks,
    pageView: funnel.pageView,
    initiateCheckout: funnel.initiateCheckout,
    ordersCreated: totalOrders,
    ordersApproved: summary.salesApproved
  });

  const productCostsCents = approvedEnriched.reduce((s2,o)=>s2+o.productCostCents,0);
  const refundedCents = enriched.filter(o=>o.status==='reembolsada').reduce((s2,o)=>s2+o.grossCents,0);
  const chargebackCents = enriched.filter(o=>o.status==='chargeback').reduce((s2,o)=>s2+o.grossCents,0);
  const approvalByPayment = ['cartao','pix','boleto','outros'].map((k)=>{
    const rows2 = orderRows.filter(o=> k==='outros' ? !['cartao','pix','boleto'].includes(o.paymentType) : o.paymentType===k);
    const ap = rows2.filter(o=>o.status==='aprovada').length;
    return { name:k, total:rows2.length, approved:ap, pct: rows2.length? (ap/rows2.length)*100 : null };
  });
  const filterOptions = {
    products:[...new Set(allOrderRows.map(o=>o.product).filter(Boolean))].sort(),
    sources:[...new Set(allOrderRows.map(o=>o.utmSource||o.src).filter(Boolean))].sort(),
  };
  // Filtro de Conta de Anúncio lista SÓ contas ligadas (chavinha).
  (filterOptions as Record<string,unknown>).accounts=[...scope.enabledNames].sort();
  return sendJson(res, 200, {
    ok: true,
    hasEnabledAccount: scope.hasEnabled,
    connectedAccounts: scope.all.length,
    enabledAccounts: scope.enabled.map((a) => ({ name: a.name, accountId: a.accountId })),
    summary,
    productCostsCents, refundedCents, chargebackCents, approvalByPayment, filterOptions,
    funnel,
    byProduct: byKey((o) => o.product),
    bySource: byKey((o) => o.utmSource || o.src),
    byPayment: byKey((o) => o.paymentType),
    noUtmSales: noUtm,
    goals: goalRows,
    pendingCents,
    feesCents,
    methodFeesCents,
    salesTaxCents,
    gatewayFeesCents,
    metaAdsTaxCents,
    refundPct,
    chargebackPct,
    salesByHour,
    metaFunnel: metaAdsFunnel
  });
});

// ----------------------------------------------------------------- pedidos
route('GET', '/orders', async (db, req, res) => {
  const q = queryParams(req.url);
  const now = new Date();
  const from = parseDate(q.get('from'), new Date(now.getFullYear(), now.getMonth(), 1));
  const to = endOfDay(parseDate(q.get('to'), now));
  const status = q.get('status') || '';
  const product = q.get('product') || '';
  const search = (q.get('q') || '').toLowerCase();
  const limit = Math.min(Math.max(Number(q.get('limit') || 500) || 500, 1), 1000);
  const offset = Math.max(Number(q.get('offset') || 0) || 0, 0);
  const scope = await metaAccountScope(db);
  const allRows = await db
    .select()
    .from(schema.orders)
    .where(and(gte(schema.orders.date, from), lte(schema.orders.date, to)))
    .orderBy(desc(schema.orders.date));
  // Só venda real, no escopo da conta ligada (chavinha): teste/demo fora
  // de Pedidos e dos totais, sempre.
  const rows = scope.hasEnabled
    ? allRows.filter((o) => isRealOrder(o) && scope.orderInScope(o.utmCampaign))
    : [];
  const { feeMap, costMap, tax } = await taxMaps(db);
  const filtered = rows.filter((o) => {
    if (status && o.status !== status) return false;
    if (product && o.product !== product) return false;
    if (
      search &&
      !`${o.email} ${o.customerName} ${o.utmCampaign} ${o.utmSource}`.toLowerCase().includes(search)
    )
      return false;
    return true;
  });
  const pageRows = filtered.slice(offset, offset + limit);
  const enriched = pageRows.map((o) => ({
    ...publicOrder(o),
    ...enrichOrder(
      {
        status: o.status,
        amountCents: o.amountCents,
        gatewayFeeCents: o.gatewayFeeCents,
        partnerFeeCents: o.partnerFeeCents,
        paymentType: o.paymentType,
        product: o.product
      },
      feeMap,
      costMap,
      tax
    )
  }));
  // Totais do período filtrado inteiro (não só da página carregada).
  const enrichedAll = filtered.map((o) =>
    enrichOrder(
      { status: o.status, amountCents: o.amountCents, gatewayFeeCents: o.gatewayFeeCents, partnerFeeCents: o.partnerFeeCents, paymentType: o.paymentType, product: o.product },
      feeMap, costMap, tax
    )
  );
  const approvedAll = enrichedAll.filter((o) => o.status === 'aprovada');
  const pendingAll = filtered.filter((o) => o.status === 'pendente');
  return sendJson(res, 200, {
    ok: true, orders: enriched, total: filtered.length, limit, offset,
    hasEnabledAccount: scope.hasEnabled,
    totals: {
      approvedCount: approvedAll.length,
      grossCents: approvedAll.reduce((sum, o) => sum + o.grossCents, 0),
      netCents: approvedAll.reduce((sum, o) => sum + o.netCents, 0),
      pendingCount: pendingAll.length,
      // Mesmo critério do Resumo: pendente pelo bruto (pago − gateway).
      pendingCents: pendingAll.reduce((sum, o) => sum + o.amountCents - o.gatewayFeeCents - o.partnerFeeCents, 0)
    }
  });
});

route('POST', '/orders', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const amount = Number(b.amountCents ?? Math.round(Number(b.amount ?? 0) * 100));
  if (!b.product || !amount || amount <= 0) {
    return sendError(res, 400, 'Informe produto e valor válido.');
  }
  if (
    isTestOrder({
      email: String(b.email ?? ''),
      product: String(b.product),
      customerName: String(b.customerName ?? ''),
      utmSource: String(b.utmSource ?? '')
    })
  ) {
    return sendError(res, 400, 'Venda de teste não é registrada: o painel só guarda venda real.');
  }
  const date = parseDate(typeof b.date === 'string' ? b.date : null, new Date());
  const [row] = await db
    .insert(schema.orders)
    .values({
      externalId: null,
      status: String(b.status ?? 'aprovada'),
      product: String(b.product),
      paymentType: String(b.paymentType ?? 'pix'),
      amountCents: amount,
      gatewayFeeCents: Number(b.gatewayFeeCents ?? 0),
      partnerFeeCents: Number(b.partnerFeeCents ?? 0),
      email: String(b.email ?? ''),
      customerName: String(b.customerName ?? ''),
      date,
      utmSource: String(b.utmSource ?? ''),
      utmMedium: String(b.utmMedium ?? ''),
      utmCampaign: String(b.utmCampaign ?? ''),
      utmContent: String(b.utmContent ?? ''),
      utmTerm: String(b.utmTerm ?? ''),
      src: String(b.src ?? ''),
      sck: String(b.sck ?? '')
    })
    .returning();
  // Envia o Purchase à Meta quando a venda é aprovada
  if (row.status === 'aprovada') await maybeSendPurchase(db, row);
  return sendJson(res, 200, { ok: true, order: publicOrder(row) });
});

route('DELETE', '/orders/:id', async (db, _req, res, params) => {
  const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, Number(params.id))).limit(1);
  await db.delete(schema.orders).where(eq(schema.orders.id, Number(params.id)));
  // Purchase do pedido excluído sai junto — senão vira órfão contando no funil.
  const key = order?.externalId || `order-${params.id}`;
  await db.delete(schema.pixelEvents).where(
    and(eq(schema.pixelEvents.eventName, 'Purchase'), eq(schema.pixelEvents.externalId, key))
  );
  return sendJson(res, 200, { ok: true });
});

route('POST', '/orders/import', async (db, req, res) => {
  const b = (req.body ?? {}) as { csv?: string };
  const csv = String(b.csv ?? '');
  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return sendError(res, 400, 'CSV vazio — cole a planilha com cabeçalho.');
  const header = lines[0].split(';').map((h) => h.trim().toLowerCase());
  const idx = (name: string) => header.indexOf(name);
  let imported = 0;
  let skipped = 0;
  for (const line of lines.slice(1)) {
    const cols = line.split(';').map((c) => c.trim());
    const get = (name: string) => cols[idx(name)] ?? '';
    const product = get('produto');
    const valor = Number(get('valor').replace(',', '.'));
    if (!product || !valor || valor <= 0) {
      skipped++;
      continue;
    }
    if (isTestOrder({ email: get('email'), product, utmSource: get('utm_source') })) {
      skipped++;
      continue;
    }
    const date = parseDate(get('data') || null, new Date());
    const email = get('email');
    const amountCents = Math.round(valor * 100);
    // Deduplicação: mesma data + e-mail + produto + valor não entra duas vezes
    const existing = await db
      .select({ id: schema.orders.id })
      .from(schema.orders)
      .where(
        and(
          eq(schema.orders.email, email),
          eq(schema.orders.product, product),
          eq(schema.orders.amountCents, amountCents),
          gte(schema.orders.date, new Date(date.toDateString())),
          lte(schema.orders.date, endOfDay(date))
        )
      )
      .limit(1);
    if (existing.length > 0) {
      skipped++;
      continue;
    }
    const statusMap: Record<string, string> = {
      aprovada: 'aprovada',
      aprovado: 'aprovada',
      pendente: 'pendente',
      reembolsada: 'reembolsada',
      reembolsado: 'reembolsada',
      chargeback: 'chargeback'
    };
    const paymentMap: Record<string, string> = {
      pix: 'pix',
      cartao: 'cartao',
      cartão: 'cartao',
      boleto: 'boleto'
    };
    await db.insert(schema.orders).values({
      externalId: null,
      status: statusMap[get('status').toLowerCase()] ?? 'aprovada',
      product,
      paymentType: paymentMap[get('pagamento').toLowerCase()] ?? 'pix',
      amountCents,
      gatewayFeeCents: 0,
      partnerFeeCents: 0,
      email,
      date,
      utmSource: get('utm_source'),
      utmMedium: get('utm_medium'),
      utmCampaign: get('utm_campaign'),
      utmContent: get('utm_content'),
      utmTerm: get('utm_term'),
      src: get('src'),
      sck: get('sck')
    });
    imported++;
  }
  return sendJson(res, 200, { ok: true, imported, skipped });
});

// ------------------------------------------------- envio do Purchase à Meta
// O funil do Resumo conta as linhas de pixelEvents: por isso TODO pedido
// aprovado registra um Purchase aqui — mesmo sem pixel configurado, sem
// token da Conversions API ou com falha no envio à Meta. O status/detail
// dizem o que aconteceu ('ok' só quando a Meta confirmou o recebimento).
// Deduplicação: a linha leva externalId = order.externalId e o insert usa
// onConflictDoNothing no índice único (event_name, external_id) — reenvios
// do webhook nunca contam 2 Purchases no funil.
async function recordPurchase(
  db: DB,
  externalId: string,
  status: 'ok' | 'erro',
  detail: string,
  pixelRefId?: number,
  order?: typeof schema.orders.$inferSelect
): Promise<void> {
  await db
    .insert(schema.pixelEvents)
    .values({
      eventName: 'Purchase',
      externalId,
      occurredAt: order?.date ?? new Date(),
      status,
      detail,
      pixelRefId: pixelRefId ?? null,
      eventId: externalId,
      utmSource: order?.utmSource ?? '',
      utmMedium: order?.utmMedium ?? '',
      utmCampaign: order?.utmCampaign ?? '',
      utmContent: order?.utmContent ?? '',
      utmTerm: order?.utmTerm ?? '',
      src: order?.src ?? '',
      sck: order?.sck ?? '',
      fbc: order?.fbc ?? '',
      fbp: order?.fbp ?? '',
      ip: order?.ip ?? '',
      userAgent: order?.userAgent ?? ''
    })
    .onConflictDoUpdate({
      target: [schema.pixelEvents.eventName, schema.pixelEvents.externalId],
      set: { status, detail, pixelRefId: pixelRefId ?? null, occurredAt: order?.date ?? new Date(),
        utmSource: order?.utmSource ?? '', utmMedium: order?.utmMedium ?? '',
        utmCampaign: order?.utmCampaign ?? '', utmContent: order?.utmContent ?? '', utmTerm: order?.utmTerm ?? '' }
    });
}

export async function maybeSendPurchase(db: DB, order: typeof schema.orders.$inferSelect): Promise<void> {
  if (isTestOrder(order)) return; // teste nunca vira Purchase
  const externalId = order.externalId || `order-${order.id}`;
  try {
    const all = await db.select().from(schema.pixels).where(eq(schema.pixels.platform, 'meta'));
    // Produto exato vence: venda do Kit Portugal casa só com o pixel de
    // Portugal (nunca com o BR "Qualquer" nem com o da Itália). Sem exato,
    // cai na regra antiga (substring / Qualquer).
    const exact = all.filter(
      (px) => px.enabled && px.product && px.product !== 'Qualquer' &&
        (px.product.toLowerCase() === order.product.toLowerCase() ||
          order.product.toLowerCase().startsWith(px.product.toLowerCase()))
    );
    const pixels = exact.length > 0 ? exact : all.filter(
      (px) =>
        px.enabled &&
        (!px.product || px.product === 'Qualquer' || order.product.toLowerCase().includes(px.product.toLowerCase()))
    );
    if (pixels.length === 0) {
      if (order.status === 'aprovada') await recordPurchase(db, externalId, 'erro', 'sem pixel configurado');
      return;
    }
    for (const pixel of pixels) {
      const mode = pixel.purchaseTrigger || 'aprovadas';
      const qualifies =
        mode === 'geradas'
          ? order.status === 'pendente'
          : mode === 'geradas_aprovadas'
            ? order.status === 'pendente' || order.status === 'aprovada'
            : order.status === 'aprovada';
      if (!qualifies) continue;
      const envTokenOk = !process.env.META_CAPI_PIXEL_ID || process.env.META_CAPI_PIXEL_ID === pixel.pixelId;
      const token = pixel.accessToken || (envTokenOk ? process.env.META_CAPI_TOKEN || '' : '');
      if (!pixel.pixelId || !token) {
        // Pixel nosso de tracking sem ID/token da Meta: a venda fica
        // registrada no funil/Pedidos; o envio à Meta aguarda o Marcos
        // colar ID + token no painel (declarado, nunca inventado).
        await recordPurchase(
          db, externalId, 'erro',
          !pixel.pixelId ? 'pixel sem ID da Meta (tracking nosso ativo)' : 'sem token da Conversions API',
          pixel.id, order
        );
        continue;
      }
      const valueBrl =
        pixel.valueMode === 'nao_enviar'
          ? undefined
          : pixel.valueMode === 'comissao'
            ? Math.max(order.amountCents - order.gatewayFeeCents - order.partnerFeeCents, 0) / 100
            : order.amountCents / 100;
      const result = await sendPurchaseToMeta({
        eventName: 'Purchase',
        pixelId: pixel.pixelId,
        accessToken: token,
        eventId: externalId,
        valueBrl,
        currency: 'BRL',
        contentName: pixel.contentName || order.product,
        numItems: 1,
        testEventCode: pixel.testEventCode || undefined,
        email: order.email || undefined,
        phone: order.customerPhone || undefined,
        countryIso:
          (order.rawPayload as { countryIso?: string; _vendaAtiva?: { countryIso?: string } } | null)?.countryIso ||
          (order.rawPayload as { _vendaAtiva?: { countryIso?: string } } | null)?._vendaAtiva?.countryIso ||
          (/portugal|-pt\b|modelos/i.test(`${order.product} ${order.utmCampaign}`)
            ? 'PT'
            : /italia|itália|-it\b|stelle|modelli/i.test(`${order.product} ${order.utmCampaign}`)
              ? 'IT'
              : undefined),
        fbc: order.fbc || undefined,
        fbp: order.fbp || undefined,
        ip: pixel.ipMode === 'nao_enviar' ? undefined : order.ip || undefined,
        userAgent: order.userAgent || undefined
      });
      await recordPurchase(
        db, externalId, result.sent ? 'ok' : 'erro',
        result.sent ? 'Conversions API' : result.reason, pixel.id, order
      );
    }
  } catch (e) {
    console.error('[venda-ativa] CAPI falhou:', (e as Error).message);
    try {
      await recordPurchase(db, externalId, 'erro', `erro interno: ${(e as Error).message}`);
    } catch {
      // sem banco, não há onde registrar
    }
  }
}

// UTM no padrão UTMify vem "nome|id" (utm_campaign={{campaign.name}}|{{campaign.id}},
// utm_content={{ad.name}}|{{ad.id}}, utm_medium={{adset.name}}). Casa por ID
// (parte após |) OU nome exato — venda da Wiapy marca no criativo na hora,
// sem esperar sync da Meta.
export function utmMatches(value: string, name: string, metaId = ''): boolean {
  if (!value) return false;
  const parts = value.split('|').map((p) => p.trim()).filter(Boolean);
  return parts.some((p) => (name && p === name) || (metaId && p === metaId));
}
// ------------------------------------------------------------- plataformas
route('GET', '/platform', async (db, req, res) => {
  const q = queryParams(req.url);
  const platform = q.get('platform') || 'meta';
  const level = q.get('level') || 'campaign';
  const now = new Date();
  const from = parseDate(q.get('from'), new Date(now.getFullYear(), now.getMonth(), 1));
  const to = endOfDay(parseDate(q.get('to'), now));
  const { feeMap, costMap, tax } = await taxMaps(db);
  // Chavinha por conta: na Meta, conta desligada não aparece em nenhum nível
  // (Contas/Campanhas/Conjuntos/Anúncios). Campanha pausada da conta ligada
  // continua na tabela, com toggle.
  const scope = platform === 'meta' ? await metaAccountScope(db) : null;
  const rawRows = await db
    .select()
    .from(schema.campaignMetrics)
    .where(
      and(
        eq(schema.campaignMetrics.platform, platform),
        eq(schema.campaignMetrics.level, level),
        gte(schema.campaignMetrics.date, from),
        lte(schema.campaignMetrics.date, to)
      )
    )
    .orderBy(desc(schema.campaignMetrics.date));
  const rows = (scope ? rawRows.filter((r) => scope.belongs(r)) : rawRows).filter((r) => !r.isDemo);
  const rawOrders = await db
    .select()
    .from(schema.orders)
    .where(and(gte(schema.orders.date, from), lte(schema.orders.date, to)));
  const realOrders = rawOrders.filter((o) => isRealOrder(o));
  const orders = scope
    ? scope.hasEnabled
      ? realOrders.filter((o) => scope.orderInScope(o.utmCampaign))
      : []
    : realOrders;
  // ICs do funil vêm de pixel_events (pixel da página). As linhas do sync
  // Meta NUNCA trazem initiate_checkout (a Graph não é a fonte do IC aqui),
  // então o IC de cada linha tem que ser atribuído destes eventos pelos
  // UTMs — era o bug 18/12: funil marcava IC e criativo marcava 0.
  // Mesma fonte/escopo do Resumo e de Eventos (scopedRealEvents): o IC da
  // aba Meta soma o IC do funil no mesmo período, sem teste/demo.
  const scopedEvents = scope
    ? await scopedRealEvents(db, from, to, scope)
    : dedupeEvents(
        (
          await db
            .select()
            .from(schema.pixelEvents)
            .where(and(gte(schema.pixelEvents.occurredAt, from), lte(schema.pixelEvents.occurredAt, to)))
        ).filter((e) => isRealEvent(e))
      );
  // Fora da Meta, IC é o lançado na linha (manual): evento do pixel é
  // tráfego Meta e somar os dois duplicava a aba TikTok/Kwai.
  const icEvents = platform === 'meta' ? scopedEvents.filter((e) => e.eventName === 'InitiateCheckout') : [];
  const keyOf = (r: (typeof rows)[number]) =>
    [r.accountName, r.campaignName, r.adsetName, r.adName].filter(Boolean).join(' / ');
  const groups = new Map<string, { row: (typeof rows)[number]; spendCents: number; impressions: number; clicks: number; initiateCheckout: number }>();
  for (const r of rows) {
    const k = keyOf(r);
    const g = groups.get(k) ?? {
      row: r,
      spendCents: 0,
      impressions: 0,
      clicks: 0,
      initiateCheckout: 0
    };
    g.spendCents += r.spendCents;
    g.impressions += r.impressions;
    g.clicks += r.clicks;
    g.initiateCheckout += r.initiateCheckout;
    groups.set(k, g);
  }
  // Mapa anúncio -> conjunto (para atribuir ao conjunto quando utm_medium
  // não casa mas utm_content identifica o criativo daquele conjunto).
  const adRowsForMap = level === 'adset'
    ? await db.select().from(schema.campaignMetrics).where(and(
        eq(schema.campaignMetrics.platform, platform),
        eq(schema.campaignMetrics.level, 'ad'),
        gte(schema.campaignMetrics.date, from),
        lte(schema.campaignMetrics.date, to)
      ))
    : [];
  const adRowsReal = adRowsForMap.filter((r) => !r.isDemo);
  type UtmLike = { utmCampaign: string; utmMedium: string; utmContent: string };
  const orderMatchesRow = (o: UtmLike, row: (typeof rows)[number]): boolean => {
    const campaignOk = !o.utmCampaign || utmMatches(o.utmCampaign, row.campaignName, level === 'campaign' ? row.metaId : '');
    if (level === 'account') {
      if (!o.utmCampaign) return true;
      if (!scope) return true;
      const keys = scope.campaignKeys(row.accountName);
      return o.utmCampaign.split('|').some((p) => keys.has(p.trim()));
    }
    if (level === 'campaign') return utmMatches(o.utmCampaign, row.campaignName, row.metaId);
    if (level === 'adset') {
      // ID do conjunto ou do criativo é único: casa mesmo se o nome da
      // campanha no UTM divergir do nome sincronizado.
      if (row.metaId && o.utmMedium.split('|').some((p) => p.trim() === row.metaId)) return true;
      if (adRowsReal.some((a) => a.adsetName === row.adsetName && a.metaId &&
          o.utmContent.split('|').some((p) => p.trim() === a.metaId))) return true;
      if (utmMatches(o.utmMedium, row.adsetName, row.metaId) && campaignOk) return true;
      // Criativo pelo nome: só atribui ao conjunto se esse nome de anúncio
      // existir em um único conjunto (sem inventar atribuição ambígua).
      const adMatches = adRowsReal.filter((a) => utmMatches(o.utmContent, a.adName, a.metaId));
      const adsetsOfAd = new Set(adMatches.map((a) => a.adsetName));
      return adsetsOfAd.size === 1 && adsetsOfAd.has(row.adsetName);
    }
    // anúncio/criativo: utm_content = nome|id do criativo (ex.: IMG2)
    if (row.metaId && o.utmContent.split('|').some((p) => p.trim() === row.metaId)) return true;
    if (campaignOk && utmMatches(o.utmContent, row.adName, row.metaId)) return true;
    // Nome do criativo único entre as linhas: casa mesmo se o nome da
    // campanha no UTM divergir do sincronizado (sem inventar se ambíguo).
    if (utmMatches(o.utmContent, row.adName)) {
      const sameName = new Set(rows.filter((r) => r.adName === row.adName).map((r) => keyOf(r)));
      // Linhas sintéticas (evento/pedido) entram em `groups`, não em `rows`.
      for (const g of groups.values()) if (g.row.adName === row.adName) sameName.add(keyOf(g.row));
      return sameName.size === 1;
    }
    return false;
  };

  // ---- linhas sintéticas: criativo/conjunto/campanha que só tem IC ou
  // venda (sem gasto sincronizado) também aparece no painel, mesclado com
  // a linha do sync quando ela existir (aí não cria nada — sem duplicar).
  const utmName = (v: string) => (v || '').split('|')[0].trim();
  const utmId = (v: string) => {
    const parts = (v || '').split('|').map((p) => p.trim()).filter(Boolean);
    return parts.find((p) => /^\d{5,}$/.test(p)) ?? '';
  };
  const relevantUtm = (o: UtmLike) =>
    level === 'ad' ? o.utmContent : level === 'adset' ? o.utmMedium || o.utmContent : level === 'campaign' ? o.utmCampaign : '';
  let syntheticSeq = 0;
  const ensureSyntheticRow = (o: UtmLike) => {
    if (level === 'account') return;
    const existing = [...groups.values()].some((g) => orderMatchesRow(o, g.row));
    if (existing) return;
    const campaignName = utmName(o.utmCampaign);
    const adsetName = level === 'campaign' ? '' : utmName(o.utmMedium);
    const adName = level === 'ad' ? utmName(o.utmContent) : '';
    const label = level === 'ad' ? adName : level === 'adset' ? adsetName || utmName(o.utmContent) : campaignName;
    if (!label) return; // sem UTM do nível: vira linha "sem UTM" abaixo
    const accountName = scope?.enabledNames.length === 1 ? scope.enabledNames[0] : '';
    const row = {
      id: -(++syntheticSeq),
      platform,
      level,
      accountName,
      campaignName,
      adsetName: level === 'adset' && !adsetName ? label : adsetName,
      adName,
      date: now,
      status: 'ativo',
      metaId: utmId(relevantUtm(o)),
      metaAccountId: '',
      effectiveStatus: '',
      spendCents: 0,
      budgetCents: 0,
      impressions: 0,
      clicks: 0,
      initiateCheckout: 0,
      utmCampaign: o.utmCampaign,
      utmMedium: o.utmMedium,
      utmSource: '',
      utmContent: o.utmContent,
      utmTerm: '',
      isDemo: false,
      createdAt: now
    } as (typeof rows)[number];
    const k = keyOf(row);
    if (!groups.has(k)) {
      groups.set(k, { row, spendCents: 0, impressions: 0, clicks: 0, initiateCheckout: 0 });
    }
  };
  for (const e of icEvents) ensureSyntheticRow(e);
  for (const o of orders) if (o.status === 'aprovada') ensureSyntheticRow(o);
  // IC sem UTM do nível: linha honesta "sem UTM" para a soma das linhas
  // bater com o funil, sem inventar criativo.
  const icWithoutUtm = icEvents.filter((e) => !relevantUtm(e)).length;
  const approvedWithoutUtm = orders.filter(
    (o) => o.status === 'aprovada' && !relevantUtm(o)
  ).length;
  let semUtmKey = '';
  if (
    level !== 'account' &&
    (icWithoutUtm > 0 || approvedWithoutUtm > 0) &&
    (!scope || scope.hasEnabled)
  ) {
    const row = {
      id: -(++syntheticSeq), platform, level,
      accountName: scope?.enabledNames.length === 1 ? scope.enabledNames[0] : '',
      campaignName: level === 'campaign' ? 'sem UTM' : '',
      adsetName: level === 'adset' ? 'sem UTM' : '',
      adName: level === 'ad' ? 'sem UTM' : '',
      date: now, status: 'ativo', metaId: '', metaAccountId: '', effectiveStatus: '',
      spendCents: 0, budgetCents: 0, impressions: 0, clicks: 0, initiateCheckout: 0,
      utmCampaign: '', utmMedium: '', utmSource: '', utmContent: '', utmTerm: '',
      isDemo: false, createdAt: now
    } as (typeof rows)[number];
    semUtmKey = keyOf(row) || `sem-utm-${level}`;
    groups.set(semUtmKey, {
      row, spendCents: 0, impressions: 0, clicks: 0, initiateCheckout: 0
    });
  }

  // Atribuição de IC: cada evento conta UMA vez, na melhor linha (ID >
  // campanha+conjunto > nome). Empate ambíguo não duplica: cai na linha
  // sintética do próprio UTM (criada acima quando não havia casamento).
  const icByGroupKey = new Map<string, number>();
  for (const e of icEvents) {
    if (!relevantUtm(e)) continue; // já contado na linha "sem UTM"
    const candidates = [...groups.entries()].filter(([, g]) => orderMatchesRow(e, g.row));
    if (candidates.length === 0) continue;
    const score = (row: (typeof rows)[number]) =>
      (row.metaId && relevantUtm(e).split('|').some((p) => p.trim() === row.metaId) ? 4 : 0) +
      (utmMatches(e.utmCampaign, row.campaignName) ? 2 : 0) +
      (utmMatches(e.utmMedium, row.adsetName) ? 1 : 0);
    candidates.sort((a, b) => score(b[1].row) - score(a[1].row));
    const bestKey = candidates[0][0];
    icByGroupKey.set(bestKey, (icByGroupKey.get(bestKey) ?? 0) + 1);
  }
  // Venda aprovada conta UMA vez, na melhor linha (mesma regra do IC):
  // sem UTM do nível vai para a linha "sem UTM" (antes ela sumia do total
  // de vendas da tabela); com UTM, melhor casamento por ID/campanha/conjunto.
  const approvedByGroupKey = new Map<string, typeof orders>();
  const assignApproved = (key: string, o: (typeof orders)[number]) => {
    const arr = approvedByGroupKey.get(key) ?? [];
    arr.push(o);
    approvedByGroupKey.set(key, arr);
  };
  for (const o of orders.filter((x) => x.status === 'aprovada')) {
    if (level === 'account') {
      // Só atribui à conta quando ela é única; sem UTM/ambígua cai na
      // linha "sem UTM" abaixo — nunca inventa a dona da venda.
      const candidates = [...groups.entries()].filter(([, g]) => orderMatchesRow(o, g.row));
      if (o.utmCampaign && candidates.length === 1) assignApproved(candidates[0][0], o);
      continue;
    }
    if (!relevantUtm(o)) {
      if (semUtmKey) assignApproved(semUtmKey, o);
      continue;
    }
    const candidates = [...groups.entries()].filter(
      ([key, g]) => key !== semUtmKey && orderMatchesRow(o, g.row)
    );
    if (candidates.length === 0) {
      if (semUtmKey) assignApproved(semUtmKey, o);
      continue;
    }
    const score = (row: (typeof rows)[number]) =>
      (row.metaId && relevantUtm(o).split('|').some((part) => part.trim() === row.metaId) ? 4 : 0) +
      (utmMatches(o.utmCampaign, row.campaignName) ? 2 : 0) +
      (utmMatches(o.utmMedium, row.adsetName) ? 1 : 0);
    candidates.sort((a, b) => score(b[1].row) - score(a[1].row));
    assignApproved(candidates[0][0], o);
  }
  // Nível Contas: IC atribuído à conta dona da campanha só quando ela é
  // única. O restante (sem UTM, ambíguo ou sem linha de conta no período)
  // vai para a linha honesta "sem UTM", para a soma das linhas bater com
  // o funil em qualquer cenário de contas ligadas.
  const icByAccountKey = new Map<string, number>();
  if (level === 'account') {
    for (const e of icEvents) {
      const candidates = [...groups.entries()].filter(([, g]) => orderMatchesRow(e, g.row));
      if (e.utmCampaign && candidates.length === 1) {
        const key = candidates[0][0];
        icByAccountKey.set(key, (icByAccountKey.get(key) ?? 0) + 1);
      }
    }
    const assignedIc = [...icByAccountKey.values()].reduce((a, b) => a + b, 0);
    const assignedIds = new Set([...approvedByGroupKey.values()].flat().map((o) => o.id));
    const leftoverIc = icEvents.length - assignedIc;
    const leftoverApproved = orders.filter((o) => o.status === 'aprovada' && !assignedIds.has(o.id));
    if ((leftoverIc > 0 || leftoverApproved.length > 0) && (!scope || scope.hasEnabled)) {
      const row = {
        id: -(++syntheticSeq), platform, level,
        accountName: 'sem UTM', campaignName: '', adsetName: '', adName: '',
        date: now, status: 'ativo', metaId: '', metaAccountId: '', effectiveStatus: '',
        spendCents: 0, budgetCents: 0, impressions: 0, clicks: 0, initiateCheckout: 0,
        utmCampaign: '', utmMedium: '', utmSource: '', utmContent: '', utmTerm: '',
        isDemo: false, createdAt: now
      } as (typeof rows)[number];
      const k = keyOf(row) || 'sem-utm-account';
      groups.set(k, { row, spendCents: 0, impressions: 0, clicks: 0, initiateCheckout: 0 });
      if (leftoverIc > 0) icByAccountKey.set(k, leftoverIc);
      for (const o of leftoverApproved) assignApproved(k, o);
    }
  }

  const out = [...groups.entries()].map(([groupKey, g]) => {
    // IC da linha = IC manual lançado na linha (sync Meta grava 0) + ICs
    // do pixel atribuídos pelo UTM. Soma das linhas = IC do funil.
    // Na Meta o IC vem só do pixel (sync grava 0; IC manual/demo não soma
    // por cima). Nas outras plataformas o IC lançado na linha continua.
    const initiateCheckout =
      (platform === 'meta' ? 0 : g.initiateCheckout) +
      (groupKey === semUtmKey ? icWithoutUtm : 0) +
      (icByGroupKey.get(groupKey) ?? 0) +
      (icByAccountKey.get(groupKey) ?? 0);
    const approved = approvedByGroupKey.get(groupKey) ?? [];
    const enriched = approved.map((o) =>
      enrichOrder(
        {
          status: o.status,
          amountCents: o.amountCents,
          gatewayFeeCents: o.gatewayFeeCents,
          partnerFeeCents: o.partnerFeeCents,
          paymentType: o.paymentType,
          product: o.product
        },
        feeMap,
        costMap,
        tax
      )
    );
    const grossCents = enriched.reduce((s, o) => s + o.grossCents, 0);
    const netCents = enriched.reduce((s, o) => s + o.netCents, 0);
    return {
      id: g.row.id,
      level,
      metaId: g.row.metaId,
      metaAccountId: g.row.metaAccountId,
      effectiveStatus: g.row.effectiveStatus,
      budgetCents: g.row.budgetCents,
      updatedAt: g.row.createdAt,
      accountName: g.row.accountName,
      campaignName: g.row.campaignName,
      adsetName: g.row.adsetName,
      adName: g.row.adName,
      name: keyOf(g.row),
      status: g.row.status,
      spendCents: g.spendCents,
      impressions: g.impressions,
      clicks: g.clicks,
      initiateCheckout,
      salesApproved: approved.length,
      grossCents,
      netCents,
      ...calcCampaignMetrics({
        spendCents: g.spendCents,
        impressions: g.impressions,
        clicks: g.clicks,
        initiateCheckout,
        salesApproved: approved.length,
        grossCents,
        netCents
      })
    };
  });
  out.sort((a, b) => b.profitCents - a.profitCents);

  // Vendas aprovadas sem utm_campaign: não dá para saber de qual anúncio vieram.
  // Sem conta ligada, nada aparece — nem o aviso.
  const untrackedSales =
    scope && !scope.hasEnabled
      ? 0
      : realOrders.filter((o) => o.status === 'aprovada' && !o.utmCampaign).length;

  // PageViews do período (para o CPV = gasto / PageView da tela Meta).
  const pageViews = scopedEvents.filter((e) => e.eventName === 'PageView').length;

  // Produto de cada campanha (primeiro pedido aprovado com aquela utm_campaign),
  // para o filtro de Produto da tela Meta.
  const campaignProducts: Record<string, string> = {};
  for (const o of orders) {
    const campaignNamePart = o.utmCampaign.split('|')[0].trim();
    if (o.status === 'aprovada' && campaignNamePart && !campaignProducts[campaignNamePart]) {
      campaignProducts[campaignNamePart] = o.product;
    }
  }

  return sendJson(res, 200, {
    ok: true,
    rows: out,
    // Conferência funil × linhas: soma do IC das linhas (sem IC manual)
    // tem que bater com o IC do funil no mesmo período/escopo.
    funnelInitiateCheckout: icEvents.length,
    rowsInitiateCheckout: out.reduce((s, r) => s + r.initiateCheckout, 0),
    untrackedSales,
    pageViews,
    campaignProducts,
    // Carimbos honestos por fonte: gasto/cliques vêm do sync Meta (linhas
    // de métrica), IC/PageView vêm do pixel em tempo real.
    metricsUpdatedAt: rows.length
      ? new Date(Math.max(...rows.map((r) => new Date(r.createdAt).getTime()))).toISOString()
      : null,
    eventsUpdatedAt: scopedEvents.length
      ? new Date(Math.max(...scopedEvents.map((e) => new Date(e.occurredAt).getTime()))).toISOString()
      : null,
    hasEnabledAccount: scope ? scope.hasEnabled : true,
    connectedAccounts: scope ? scope.all.length : 0,
    enabledAccounts: scope
      ? scope.enabled.map((a) => ({ name: a.name, accountId: a.accountId }))
      : []
  });
});

route('POST', '/platform/spend', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const platform = String(b.platform ?? 'meta');
  const level = String(b.level ?? 'campaign');
  const spend = Number(b.spendCents ?? Math.round(Number(b.spend ?? 0) * 100));
  if (!b.campaignName && level !== 'account') {
    return sendError(res, 400, 'Informe o nome da campanha.');
  }
  const date = parseDate(typeof b.date === 'string' ? b.date : null, new Date());
  const key = {
    platform,
    level,
    accountName: String(b.accountName ?? ''),
    campaignName: String(b.campaignName ?? ''),
    adsetName: String(b.adsetName ?? ''),
    adName: String(b.adName ?? '')
  };
  // Upsert pela chave do índice único: um segundo gasto manual da mesma
  // campanha no mesmo dia soma ao anterior, em vez de duplicar a linha.
  const [existing] = await db
    .select()
    .from(schema.campaignMetrics)
    .where(
      and(
        eq(schema.campaignMetrics.platform, key.platform),
        eq(schema.campaignMetrics.level, key.level),
        eq(schema.campaignMetrics.accountName, key.accountName),
        eq(schema.campaignMetrics.campaignName, key.campaignName),
        eq(schema.campaignMetrics.adsetName, key.adsetName),
        eq(schema.campaignMetrics.adName, key.adName),
        eq(schema.campaignMetrics.date, date)
      )
    )
    .limit(1);
  if (existing) {
    if (existing.isDemo) {
      return sendError(
        res,
        400,
        'Já existe uma linha antiga para essa campanha e data. Exclua a linha para cadastrar o gasto.'
      );
    }
    const [row] = await db
      .update(schema.campaignMetrics)
      .set({
        status: String(b.status ?? existing.status),
        spendCents: existing.spendCents + spend,
        budgetCents: Number(b.budgetCents ?? existing.budgetCents),
        impressions: existing.impressions + Number(b.impressions ?? 0),
        clicks: existing.clicks + Number(b.clicks ?? 0),
        initiateCheckout: existing.initiateCheckout + Number(b.initiateCheckout ?? 0)
      })
      .where(eq(schema.campaignMetrics.id, existing.id))
      .returning();
    return sendJson(res, 200, { ok: true, row });
  }
  const [row] = await db
    .insert(schema.campaignMetrics)
    .values({
      platform,
      level,
      accountName: key.accountName,
      campaignName: key.campaignName,
      adsetName: key.adsetName,
      adName: key.adName,
      date,
      status: String(b.status ?? 'ativo'),
      spendCents: spend,
      budgetCents: Number(b.budgetCents ?? 0),
      impressions: Number(b.impressions ?? 0),
      clicks: Number(b.clicks ?? 0),
      initiateCheckout: Number(b.initiateCheckout ?? 0),
      utmCampaign: String(b.utmCampaign ?? b.campaignName ?? ''),
      utmMedium: String(b.utmMedium ?? ''),
      utmSource: String(b.utmSource ?? platform),
      utmContent: String(b.utmContent ?? ''),
      utmTerm: String(b.utmTerm ?? '')
    })
    .returning();
  return sendJson(res, 200, { ok: true, row });
});

// Ações em massa da tela de plataforma. Para linhas da Meta com meta_id
// (campanha/conjunto/anúncio vindos do sync), a ação chama a Graph API de
// verdade (Fase 2): pausar/ativar e orçamento diário, com confirmação
// relendo o objeto e log em meta_action_log. Linhas manuais/demo e de
// outras plataformas continuam locais, como antes.
route('POST', '/platform/bulk', async (db, req, res) => {
  const b = (req.body ?? {}) as { ids?: number[]; action?: string; valueCents?: number };
  const ids = [...new Set((b.ids ?? []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  const action = String(b.action ?? '');
  const ACTIONS = ['ativar', 'pausar', 'aumentar_orcamento', 'diminuir_orcamento', 'definir_orcamento'];
  if (ids.length === 0) return sendError(res, 400, 'Nenhuma linha selecionada.');
  if (!ACTIONS.includes(action)) return sendError(res, 400, 'Ação inválida.');
  const value = Math.round(Number(b.valueCents ?? 0));
  const isBudget = action.includes('orcamento');
  if (isBudget && value <= 0) {
    return sendError(res, 400, 'Informe o valor do orçamento (maior que zero). Nada foi alterado.');
  }

  const rows: Array<typeof schema.campaignMetrics.$inferSelect> = [];
  for (const id of ids) {
    const [row] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, id)).limit(1);
    if (row) rows.push(row);
  }
  if (rows.length === 0) return sendError(res, 404, 'Linhas não encontradas. Atualize a tela.');

  // Conta desligada no interruptor não recebe ação em massa: recusa clara
  // por item, sem tocar na Meta.
  const scope = await metaAccountScope(db);
  const blocked = rows.filter((r) => r.platform === 'meta' && !scope.belongs(r));
  const allowed = rows.filter((r) => !blocked.includes(r));
  const metaRows = allowed.filter((r) => r.platform === 'meta' && r.metaId && !r.isDemo);
  const localRows = allowed.filter((r) => !metaRows.includes(r));

  interface BulkResult {
    id: number;
    metaId: string;
    name: string;
    ok: boolean;
    error?: string;
    status?: string;
    effectiveStatus?: string;
    budgetCents?: number;
  }
  const results: BulkResult[] = [];
  const nameOf = (r: (typeof rows)[number]) =>
    r.level === 'account' ? r.accountName : r.level === 'campaign' ? r.campaignName : r.level === 'adset' ? r.adsetName : r.adName;
  for (const r of blocked) {
    results.push({ id: r.id, metaId: r.metaId, name: nameOf(r), ok: false, error: 'Conta desligada no interruptor: ligue a conta em Integrações → Anúncios para agir nela. Nada foi alterado.' });
  }
  // ID selecionado que não existe mais: falha por item, nunca some calado.
  for (const id of ids) {
    if (!rows.some((r) => r.id === id)) {
      results.push({ id, metaId: '', name: `linha ${id}`, ok: false, error: 'Linha não encontrada. Atualize a tela. Nada foi alterado nela.' });
    }
  }

  if (metaRows.length > 0) {
    const conn = await loadMetaConnection(db);
    if (!conn || !conn.accessToken) {
      return sendError(
        res,
        400,
        'Nenhum perfil da Meta conectado. Conecte em Integrações → Meta Ads para pausar/ativar e editar orçamento de verdade.'
      );
    }
    // Um objeto da Meta pode ter várias linhas (uma por dia): age uma vez só.
    const byMetaId = new Map<string, (typeof rows)[number]>();
    for (const r of metaRows) if (!byMetaId.has(r.metaId)) byMetaId.set(r.metaId, r);

    for (const [metaId, row] of byMetaId) {
      const name = nameOf(row);
      try {
        let before = '';
        let after = '';
        let state;
        let statusRestored = false;
        // Moeda da conta: o painel digita/exibe BRL; a Meta recebe na moeda
        // da conta (ex.: USD). Converte nos dois sentidos com a cotação do dia.
        const acct = row.metaAccountId
          ? await realMetaClient.testConnection(conn.accessToken, row.metaAccountId)
          : { currency: 'BRL' };
        const fx = await getFxRateToBrl(acct.currency);
        const level = row.level === 'ad' || row.level === 'adset' || row.level === 'campaign' ? row.level : undefined;
        if (action === 'ativar' || action === 'pausar') {
          const wanted = action === 'ativar' ? 'ACTIVE' : 'PAUSED';
          const current = await realMetaClient.getObjectState(conn.accessToken, metaId, level);
          before = current.status || row.status;
          state = await realMetaClient.updateStatus(
            conn.accessToken,
            metaId,
            wanted,
            // Nível certo na releitura: anúncio não tem daily_budget
            // (pedir esse campo num Ad = erro #100, bug 20/12 IMG2).
            level
          );
          after = state.status;
          // Obedecer sempre: só é sucesso se a releitura confirmar o status
          // CONFIGURADO pedido. Se a Meta devolver outro, atualiza o local
          // para o estado real e reporta erro claro (nunca "confirmado").
          if (state.status.toUpperCase() !== wanted) {
            await db
              .update(schema.campaignMetrics)
              .set({
                status: state.status.toUpperCase() === 'ACTIVE' ? 'ativo' : 'pausado',
                effectiveStatus: state.effectiveStatus
              })
              .where(eq(schema.campaignMetrics.metaId, metaId));
            throw new Error(
              `A Meta não confirmou ${action === 'ativar' ? 'a ativação' : 'a pausa'} de "${name}": status relido ficou ${state.status || '(vazio)'} (effective_status ${state.effectiveStatus || '-'}). Confira no Gerenciador de Anúncios.`
            );
          }
        } else {
          if (row.level === 'ad') {
            // Anúncio não tem orçamento próprio na Meta (fica na campanha/
            // conjunto) — nunca mandar daily_budget para um Ad.
            throw new Error('Anúncio não tem orçamento próprio na Meta; edite o orçamento da campanha ou do conjunto. Nada foi alterado.');
          }
          // Orçamento: relê o valor atual na Meta antes de somar/subtrair,
          // para não dobrar em cima de número velho do painel.
          const current = await realMetaClient.getObjectState(
            conn.accessToken,
            metaId,
            row.level === 'adset' || row.level === 'campaign' ? row.level : undefined
          );
          // Orçamento mora num nível só: CBO na campanha, ABO no conjunto.
          // Sem orçamento neste nível, recusar claro em vez de criar um
          // orçamento novo no nível errado. Vitalício edita lifetime_budget,
          // nunca daily_budget (senão muda o tipo do orçamento).
          const budgetField = current.dailyBudgetCents > 0 ? 'daily' : current.lifetimeBudgetCents > 0 ? 'lifetime' : null;
          if (!budgetField) {
            throw new Error(
              `"${name}" não tem orçamento neste nível na Meta (CBO fica na campanha, ABO fica no conjunto). Edite no nível que tem o orçamento. Nada foi alterado.`
            );
          }
          const currentBudget = budgetField === 'daily' ? current.dailyBudgetCents : current.lifetimeBudgetCents; // centavos na moeda da conta
          const valueInCurrency = convertBrlCentsToCurrency(value, fx.rate);
          const next =
            action === 'definir_orcamento'
              ? valueInCurrency
              : action === 'aumentar_orcamento'
                ? currentBudget + valueInCurrency
                : currentBudget - valueInCurrency;
          if (next <= 0) {
            throw new Error(
              `Orçamento resultante seria ${next} centavos — a Meta exige valor maior que zero. Nada foi alterado.`
            );
          }
          before = String(convertCentsToBrl(currentBudget, fx.rate));
          const budgetLevel = row.level === 'adset' || row.level === 'campaign' ? row.level : undefined;
          state =
            budgetField === 'daily'
              ? await realMetaClient.updateDailyBudget(conn.accessToken, metaId, next, budgetLevel)
              : await realMetaClient.updateLifetimeBudget(conn.accessToken, metaId, next, budgetLevel);
          const confirmedBudget = budgetField === 'daily' ? state.dailyBudgetCents : state.lifetimeBudgetCents;
          after = String(convertCentsToBrl(confirmedBudget, fx.rate));
          if (confirmedBudget !== next) {
            await db
              .update(schema.campaignMetrics)
              .set({ budgetCents: convertCentsToBrl(confirmedBudget, fx.rate) || row.budgetCents })
              .where(eq(schema.campaignMetrics.metaId, metaId));
            throw new Error(
              `A Meta não confirmou o orçamento de "${name}": relido ${confirmedBudget} centavos na moeda da conta, pedido ${next}. Confira no Gerenciador de Anúncios.`
            );
          }
          // Editar orçamento NUNCA muda o status (bug 20/12: aumentar/baixar
          // orçamento desativava a campanha). O POST leva só daily_budget;
          // se mesmo assim a Meta devolver status diferente do anterior,
          // restaura o status anterior na hora.
          const prevStatus = (current.status || '').toUpperCase();
          if ((prevStatus === 'ACTIVE' || prevStatus === 'PAUSED') && state.status.toUpperCase() !== prevStatus) {
            state = await realMetaClient.updateStatus(
              conn.accessToken,
              metaId,
              prevStatus,
              row.level === 'adset' || row.level === 'campaign' ? row.level : undefined
            );
            if (state.status.toUpperCase() !== prevStatus) {
              throw new Error(
                `Orçamento de "${name}" foi atualizado, mas a Meta não confirmou restaurar o status ${prevStatus} (relido ${state.status || '(vazio)'}). Confira no Gerenciador de Anúncios.`
              );
            }
            statusRestored = true;
          }
        }
        // Status do painel = status CONFIGURADO na Meta, não o
        // effective_status (CAMPAIGN_PAUSED/IN_PROCESS não é "desativado").
        const panelStatus =
          action === 'ativar' || action === 'pausar'
            ? state.status.toUpperCase() === 'ACTIVE'
              ? 'ativo'
              : 'pausado'
            : row.status; // orçamento: status local fica EXATAMENTE como estava
        // Atualiza todas as linhas locais desse objeto (todos os dias).
        // Ação de orçamento grava SÓ o orçamento — status/effective_status
        // locais não são tocados, para o interruptor nunca virar sozinho.
        await db
          .update(schema.campaignMetrics)
          .set(
            action === 'ativar' || action === 'pausar'
              ? {
                  status: panelStatus,
                  effectiveStatus: state.effectiveStatus,
                  budgetCents: convertCentsToBrl(state.dailyBudgetCents || state.lifetimeBudgetCents, fx.rate) || row.budgetCents
                }
              : {
                  budgetCents: convertCentsToBrl(state.dailyBudgetCents || state.lifetimeBudgetCents, fx.rate) || row.budgetCents
                }
          )
          .where(eq(schema.campaignMetrics.metaId, metaId));
        await db.insert(schema.metaActionLog).values({
          action,
          level: row.level,
          metaId,
          name: state.name || name,
          beforeValue: before,
          afterValue: after,
          status: 'ok',
          detail: `Confirmado relendo o objeto na Meta. Moeda da conta: ${fx.currency}, cotação ${fx.rate} BRL (${fx.source}).${statusRestored ? ' Status restaurado após edição de orçamento (orçamento não altera status).' : ''}`
        });
        results.push({
          id: row.id,
          metaId,
          name: state.name || name,
          ok: true,
          status: panelStatus,
          effectiveStatus: state.effectiveStatus,
          budgetCents: convertCentsToBrl(state.dailyBudgetCents || state.lifetimeBudgetCents, fx.rate)
        });
      } catch (e) {
        const message = (e as Error).message;
        if (e instanceof MetaApiError && e.code === 190) {
          await db
            .update(schema.metaConnections)
            .set({ status: 'desconectada' })
            .where(eq(schema.metaConnections.id, conn.id));
        }
        await db.insert(schema.metaActionLog).values({
          action,
          level: row.level,
          metaId,
          name,
          beforeValue: '',
          afterValue: '',
          status: 'erro',
          detail: message
        });
        results.push({ id: row.id, metaId, name, ok: false, error: message });
      }
    }
  }

  // Linhas locais (manual/demo/TikTok/Kwai): comportamento antigo, só painel.
  for (const row of localRows) {
    if (row.platform === 'meta' && row.level === 'account') {
      // Conta de anúncio não liga/desliga na Meta por aqui: a chavinha da
      // conta fica em Integrações. Nunca fingir que pausou a conta.
      results.push({
        id: row.id, metaId: row.metaId, name: nameOf(row), ok: false,
        error: 'Conta não é ligada/desligada por aqui; use a chavinha da conta em Integrações → Anúncios. Nada foi alterado.'
      });
      continue;
    }
    if (row.platform === 'meta' && !row.metaId && !row.isDemo) {
      results.push({
        id: row.id, metaId: row.metaId, name: nameOf(row), ok: false,
        error: 'Sem ID da Meta nesta linha — sincronize para habilitar o controle. Nada foi alterado.'
      });
      continue;
    }
    if (action === 'ativar' || action === 'pausar') {
      await db
        .update(schema.campaignMetrics)
        .set({ status: action === 'ativar' ? 'ativo' : 'pausado' })
        .where(eq(schema.campaignMetrics.id, row.id));
    } else {
      const next =
        action === 'definir_orcamento'
          ? value
          : action === 'aumentar_orcamento'
            ? row.budgetCents + value
            : Math.max(0, row.budgetCents - value);
      await db
        .update(schema.campaignMetrics)
        .set({ budgetCents: next })
        .where(eq(schema.campaignMetrics.id, row.id));
    }
    results.push({ id: row.id, metaId: row.metaId, name: nameOf(row), ok: true });
  }

  const okCount = results.filter((r) => r.ok).length;
  if (okCount === 0) {
    // Todas falharam: erro claro por item, não só o primeiro.
    const detail = results.map((r) => `${r.name}: ${r.error || 'não aplicado'}`).join(' · ');
    return sendError(res, 400, detail || 'Nenhuma ação foi aplicada.');
  }
  return sendJson(res, 200, { ok: true, updated: okCount, results });
});

// Log visível das ações feitas na Meta pelo painel (mais recentes primeiro).
route('GET', '/meta/action-log', async (db, _req, res) => {
  const rows = await db
    .select()
    .from(schema.metaActionLog)
    .orderBy(desc(schema.metaActionLog.id))
    .limit(50);
  return sendJson(res, 200, { ok: true, log: rows });
});

route('DELETE', '/platform/rows', async (db, req, res) => {
  const b = (req.body ?? {}) as { ids?: number[] };
  const ids = (b.ids ?? []).map(Number);
  let deleted = 0;
  for (const id of ids) {
    if (!Number.isFinite(id) || id <= 0) continue; // linha sintética não existe no banco
    const gone = await db
      .delete(schema.campaignMetrics)
      .where(eq(schema.campaignMetrics.id, id))
      .returning({ id: schema.campaignMetrics.id });
    deleted += gone.length;
  }
  return sendJson(res, 200, { ok: true, deleted, skipped: ids.length - deleted });
});

// -------------------------------------------------------------------- UTMs
const UTM_FIELDS = ['utm_campaign', 'utm_medium', 'utm_content', 'utm_source', 'utm_term', 'src', 'sck'] as const;
type UtmField = (typeof UTM_FIELDS)[number];

route('GET', '/utms', async (db, req, res) => {
  const q = queryParams(req.url);
  const groupBy = (UTM_FIELDS.includes(q.get('groupBy') as UtmField) ? q.get('groupBy') : 'utm_campaign') as UtmField;
  const now = new Date();
  const from = parseDate(q.get('from'), new Date(now.getFullYear(), now.getMonth(), 1));
  const to = endOfDay(parseDate(q.get('to'), now));
  const { feeMap, costMap, tax } = await taxMaps(db);
  const scope = await metaAccountScope(db);
  const orders = (
    await db
      .select()
      .from(schema.orders)
      .where(and(gte(schema.orders.date, from), lte(schema.orders.date, to)))
  ).filter((o) => isRealOrder(o) && scope.hasEnabled && scope.orderInScope(o.utmCampaign));
  const spendRows = await db
    .select()
    .from(schema.campaignMetrics)
    .where(
      and(
        eq(schema.campaignMetrics.level, 'campaign'),
        gte(schema.campaignMetrics.date, from),
        lte(schema.campaignMetrics.date, to)
      )
    );
  const orderField = (o: (typeof orders)[number]): string => {
    switch (groupBy) {
      case 'utm_campaign': return o.utmCampaign;
      case 'utm_medium': return o.utmMedium;
      case 'utm_content': return o.utmContent;
      case 'utm_source': return o.utmSource;
      case 'utm_term': return o.utmTerm;
      case 'src': return o.src;
      case 'sck': return o.sck;
    }
  };
  const spendField = (r: (typeof spendRows)[number]): string => {
    switch (groupBy) {
      case 'utm_campaign': return r.utmCampaign;
      case 'utm_medium': return r.utmMedium;
      case 'utm_content': return r.utmContent;
      case 'utm_source': return r.utmSource;
      case 'utm_term': return r.utmTerm;
      default: return '';
    }
  };
  const scopedEvents = await scopedRealEvents(db, from, to, scope);
  const eventField = (e: (typeof scopedEvents)[number]): string => {
    switch (groupBy) {
      case 'utm_campaign': return e.utmCampaign;
      case 'utm_medium': return e.utmMedium;
      case 'utm_content': return e.utmContent;
      case 'utm_source': return e.utmSource;
      case 'utm_term': return e.utmTerm;
      case 'src': return e.src;
      case 'sck': return e.sck;
    }
  };
  const groups = new Map<string, { sales: number; grossCents: number; netCents: number; spendCents: number; clicks: number; initiateCheckout: number; pageViews: number }>();
  const groupOf = (k: string) => {
    const g = groups.get(k) ?? { sales: 0, grossCents: 0, netCents: 0, spendCents: 0, clicks: 0, initiateCheckout: 0, pageViews: 0 };
    groups.set(k, g);
    return g;
  };
  for (const o of orders.filter((x) => x.status === 'aprovada')) {
    const k = orderField(o) || '(sem utm)';
    const g = groupOf(k);
    const e = enrichOrder(
      { status: o.status, amountCents: o.amountCents, gatewayFeeCents: o.gatewayFeeCents, partnerFeeCents: o.partnerFeeCents, paymentType: o.paymentType, product: o.product },
      feeMap, costMap, tax
    );
    g.sales += 1;
    g.grossCents += e.grossCents;
    g.netCents += e.netCents;
    groups.set(k, g);
  }
  for (const r of spendRows.filter((x) => !x.isDemo && scope.hasEnabled && (x.platform !== 'meta' || scope.belongs(x)))) {
    const k = spendField(r) || '(sem utm)';
    const g = groupOf(k);
    g.spendCents += r.spendCents;
    g.clicks += r.clicks;
  }
  for (const e of scopedEvents) {
    if (e.eventName !== 'InitiateCheckout' && e.eventName !== 'PageView') continue;
    const g = groupOf(eventField(e) || '(sem utm)');
    if (e.eventName === 'InitiateCheckout') g.initiateCheckout += 1;
    else g.pageViews += 1;
  }
  const rows = [...groups.entries()]
    .map(([name, g]) => ({
      name,
      ...g,
      roas: g.spendCents > 0 ? g.grossCents / g.spendCents : null,
      cpaCents: g.sales > 0 ? Math.round(g.spendCents / g.sales) : null,
      profitCents: g.netCents - g.spendCents
    }))
    .sort((a, b) => b.grossCents - a.grossCents);
  return sendJson(res, 200, { ok: true, groupBy, rows });
});

// -------------------------------------------------------------- integrações
route('GET', '/integrations', async (db, req, res) => {
  const accounts = await db.select().from(schema.adAccounts).orderBy(asc(schema.adAccounts.id));
  const webhookRows = await db.select().from(schema.webhooks).orderBy(asc(schema.webhooks.id));
  const pixelRows = await db.select().from(schema.pixels).orderBy(asc(schema.pixels.id));
  const origin = getOrigin(req);
  const [lastPurchase] = (
    await db
      .select()
      .from(schema.pixelEvents)
      .where(eq(schema.pixelEvents.eventName, 'Purchase'))
      .orderBy(desc(schema.pixelEvents.occurredAt))
      .limit(20)
  ).filter((e) => isRealEvent(e));
  const [lastWebhook] = await db
    .select()
    .from(schema.webhookEvents)
    .orderBy(desc(schema.webhookEvents.receivedAt))
    .limit(1);
  return sendJson(res, 200, {
    ok: true,
    accounts,
    webhooks: webhookRows.map((w) => publicWebhook(w, origin)),
    pixels: pixelRows.map(publicPixel),
    lastPurchase: lastPurchase
      ? { occurredAt: new Date(lastPurchase.occurredAt).getTime(), status: lastPurchase.status, detail: lastPurchase.detail }
      : null,
    lastWebhook: lastWebhook
      ? { receivedAt: new Date(lastWebhook.receivedAt).getTime(), label: lastWebhook.eventLabel, status: lastWebhook.status }
      : null
  });
});

route('POST', '/ad-accounts', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (!b.name || !b.platform) return sendError(res, 400, 'Informe plataforma e nome.');
  const values = {
    platform: String(b.platform),
    name: String(b.name),
    accountId: String(b.accountId ?? ''),
    status: String(b.status ?? 'conectada')
  };
  const [row] = b.id
    ? await db.update(schema.adAccounts).set(values).where(eq(schema.adAccounts.id, Number(b.id))).returning()
    : await db.insert(schema.adAccounts).values(values).returning();
  return sendJson(res, 200, { ok: true, account: row });
});

route('DELETE', '/ad-accounts/:id', async (db, _req, res, params) => {
  await db.delete(schema.adAccounts).where(eq(schema.adAccounts.id, Number(params.id)));
  return sendJson(res, 200, { ok: true });
});

route('POST', '/webhooks', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (!b.name || !b.platform) return sendError(res, 400, 'Informe plataforma e nome.');
  if (!['wiapy', 'hotmart', 'zuptos'].includes(String(b.platform))) {
    return sendError(res, 400, 'Plataforma sem recebimento no painel: use Wiapy, Hotmart ou Zuptos.');
  }
  const values = {
    platform: String(b.platform),
    name: String(b.name),
    status: String(b.status ?? 'ativo'),
    token: String(b.token ?? '').trim()
  };
  const [row] = b.id
    ? await db.update(schema.webhooks).set(values).where(eq(schema.webhooks.id, Number(b.id))).returning()
    : await db.insert(schema.webhooks).values(values).returning();
  return sendJson(res, 200, { ok: true, webhook: publicWebhook(row, getOrigin(req)) });
});

route('DELETE', '/webhooks/:id', async (db, _req, res, params) => {
  await db.delete(schema.webhooks).where(eq(schema.webhooks.id, Number(params.id)));
  return sendJson(res, 200, { ok: true });
});

// ------------------------------------------------------------------- pixels
// Modelo UTMify (mapeado 17/12): lista nome/tipo/produto/status, formulário
// completo, Salvar gera o Código do Pixel (loader curto + script remoto
// nosso versionado). Token só no servidor, nunca na página nem na API.
function pixelValues(b: Record<string, unknown>) {
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  return {
    platform: String(b.platform ?? 'meta'),
    name: String(b.name ?? ''),
    enabled: bool(b.enabled, true),
    pixelId: String(b.pixelId ?? ''),
    nickname: String(b.nickname ?? ''),
    testEventCode: String(b.testEventCode ?? ''),
    googleIcConversion: String(b.googleIcConversion ?? ''),
    googlePurchaseConversion: String(b.googlePurchaseConversion ?? ''),
    tiktokDomain: String(b.tiktokDomain ?? ''),
    tiktokWebEvents: bool(b.tiktokWebEvents, false),
    leadEnabled: bool(b.leadEnabled, false),
    addToCartEnabled: bool(b.addToCartEnabled, false),
    initiateCheckoutEnabled: bool(b.initiateCheckoutEnabled, true),
    icRuleType: String(b.icRuleType ?? 'contem_texto'),
    icRuleText: String(b.icRuleText ?? 'COMPRAR AGORA'),
    keywordEnabled: bool(b.keywordEnabled, true),
    purchaseTrigger: String(b.purchaseTrigger ?? 'aprovadas'),
    valueMode: String(b.valueMode ?? 'total'),
    checkoutEvent: String(b.checkoutEvent ?? 'botao_pagina'),
    product: String(b.product ?? 'Qualquer') || 'Qualquer',
    ipMode: String(b.ipMode ?? 'ipv6_ipv4'),
    checkoutDomains: String(b.checkoutDomains ?? 'pay.wiapy.com') || 'pay.wiapy.com',
    valueCents: Number.isFinite(Number(b.valueCents)) ? Math.round(Number(b.valueCents)) : 0,
    currency: String(b.currency ?? 'BRL') || 'BRL',
    contentName: String(b.contentName ?? ''),
    ...(typeof b.accessToken === 'string' && b.accessToken.length > 0
      ? { accessToken: b.accessToken }
      : {})
  };
}

route('GET', '/pixels', async (db, _req, res) => {
  const rows = await db.select().from(schema.pixels).orderBy(asc(schema.pixels.id));
  return sendJson(res, 200, { ok: true, pixels: rows.map(publicPixel) });
});

route('POST', '/pixels', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (!b.name || !b.platform) return sendError(res, 400, 'Informe tipo e nome do pixel.');
  // Editar preserva o que o formulário não enviou (enabled, valor, moeda,
  // checkout...): editar pixel desligado nunca religa nem zera config.
  let merged: Record<string, unknown> = b;
  if (b.id) {
    const [existing] = await db.select().from(schema.pixels).where(eq(schema.pixels.id, Number(b.id))).limit(1);
    if (existing) merged = { ...(existing as unknown as Record<string, unknown>), ...b };
  }
  const values = pixelValues(merged);
  let row;
  if (b.id) {
    [row] = await db.update(schema.pixels).set(values).where(eq(schema.pixels.id, Number(b.id))).returning();
    if (row && !row.publicId) {
      [row] = await db
        .update(schema.pixels)
        .set({ publicId: `${slugify(row.name)}-${row.id}` })
        .where(eq(schema.pixels.id, row.id))
        .returning();
    }
  } else {
    [row] = await db
      .insert(schema.pixels)
      .values({ ...values, accessToken: values.accessToken ?? '', publicId: '' })
      .returning();
    [row] = await db
      .update(schema.pixels)
      .set({ publicId: `${slugify(row.name)}-${row.id}` })
      .where(eq(schema.pixels.id, row.id))
      .returning();
  }
  const origin = getOrigin(req) || 'https://venda-ativa-standalone.vercel.app';
  return sendJson(res, 200, {
    ok: true,
    pixel: publicPixel(row),
    snippet: pixelLoaderSnippet(origin, row.publicId),
    utmScript: utmScriptSnippet(origin, row.checkoutDomains)
  });
});

route('POST', '/pixels/:id/toggle', async (db, req, res, params) => {
  const b = (req.body ?? {}) as { enabled?: boolean };
  const [row] = await db
    .update(schema.pixels)
    .set({ enabled: b.enabled !== false })
    .where(eq(schema.pixels.id, Number(params.id)))
    .returning();
  if (!row) return sendError(res, 404, 'Pixel não encontrado.');
  return sendJson(res, 200, { ok: true, pixel: publicPixel(row) });
});

route('DELETE', '/pixels/:id', async (db, _req, res, params) => {
  await db.delete(schema.pixels).where(eq(schema.pixels.id, Number(params.id)));
  return sendJson(res, 200, { ok: true });
});

route('GET', '/pixels/:id/snippet', async (db, req, res, params) => {
  const [row] = await db.select().from(schema.pixels).where(eq(schema.pixels.id, Number(params.id))).limit(1);
  if (!row) return sendError(res, 404, 'Pixel não encontrado.');
  const origin = getOrigin(req) || 'https://venda-ativa-standalone.vercel.app';
  return sendJson(res, 200, {
    ok: true,
    snippet: pixelLoaderSnippet(origin, row.publicId || String(row.id)),
    utmScript: utmScriptSnippet(origin, row.checkoutDomains)
  });
});

// Templates de UTM por plataforma + script de UTMs (Integrações > UTMs).
route('GET', '/utm-templates', async (_db, req, res) => {
  const origin = getOrigin(req) || 'https://venda-ativa-standalone.vercel.app';
  return sendJson(res, 200, {
    ok: true,
    templates: UTM_TEMPLATES,
    utmScript: utmScriptSnippet(origin)
  });
});

// --- público: config/script do pixel e script de UTMs (página de vendas)
function sendJs(res: ResLike, code: string) {
  res.status(200);
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.end(code);
}

route('GET', '/pixel/config', async (db, req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const publicId = queryParams(req.url).get('pixelId') || '';
  const rows = await db.select().from(schema.pixels);
  const row = rows.find((r) => r.publicId === publicId || String(r.id) === publicId);
  if (!row) return sendError(res, 404, 'Pixel não encontrado.');
  // Só config pública: NUNCA token.
  return sendJson(res, 200, {
    ok: true,
    config: {
      publicId: row.publicId,
      platform: row.platform,
      enabled: row.enabled,
      metaPixelId: row.platform === 'meta' ? row.pixelId : '',
      leadEnabled: row.leadEnabled,
      addToCartEnabled: row.addToCartEnabled,
      initiateCheckoutEnabled: row.initiateCheckoutEnabled,
      icRuleType: row.icRuleType,
      icRuleText: row.icRuleText,
      keywordEnabled: row.keywordEnabled,
      checkoutDomains: row.checkoutDomains,
      valueCents: row.valueCents,
      currency: row.currency,
      contentName: row.contentName
    }
  });
});

route('GET', '/pixel/script.js', async (_db, req, res) => {
  const origin = getOrigin(req) || 'https://venda-ativa-standalone.vercel.app';
  return sendJs(res, pixelRemoteScript(origin));
});

route('GET', '/pixel/utms.js', async (_db, _req, res) => {
  return sendJs(res, utmRemoteScript());
});

// ------------------------------------------------- Meta Ads (Gerenciador)
// Conexão em nível de PERFIL do Facebook (modelo UTMify): o usuário autoriza
// com o login do Facebook ("Adicionar perfil") e liga/desliga cada conta de
// anúncio com um interruptor; o sync puxa as campanhas de TODAS as contas
// ligadas. O token (OAuth de longa duração ou manual de usuário do sistema)
// fica guardado só no banco e NUNCA aparece em resposta, log ou erro — só o
// flag accessTokenSet e a validade (expiresAt).
//
// REGRA DE HONESTIDADE: o status "conectada" vem SOMENTE de meta_connections
// (conexão real com token). Registros manuais digitados à mão na tela
// Integrações (ad_accounts source='manual', ex.: o antigo "Galinheiro [AD4]")
// nunca entram no sync e nunca aparecem como conectados — eles continuam no
// banco (o Marcos decide se remove), mas a tela não mente sobre eles.

interface PublicMetaAccount {
  id: number;
  accountId: string;
  name: string;
  metaStatus: string;
  enabled: boolean;
  status: string;
}

// Contas vindas da conexão real com o Gerenciador (source='meta').
// Registros manuais (source='manual') ficam de fora — não há token para eles.
async function metaAccountsOf(db: DB): Promise<PublicMetaAccount[]> {
  const rows = await db
    .select()
    .from(schema.adAccounts)
    .where(and(eq(schema.adAccounts.platform, 'meta'), eq(schema.adAccounts.source, 'meta')))
    .orderBy(asc(schema.adAccounts.id));
  return rows.map((r) => ({
    id: r.id,
    accountId: r.accountId,
    name: r.name,
    metaStatus: r.metaStatus,
    enabled: r.enabled,
    status: r.status
  }));
}

function publicMetaConnection(
  c: typeof schema.metaConnections.$inferSelect,
  accounts: PublicMetaAccount[]
) {
  const { accessToken, ...rest } = c;
  void accessToken;
  return {
    ...rest,
    accessTokenSet: c.accessToken.length > 0,
    ...tokenExpiryInfo(c.tokenExpiresAt),
    accounts
  };
}

async function loadMetaConnection(db: DB) {
  const [conn] = await db
    .select()
    .from(schema.metaConnections)
    .where(eq(schema.metaConnections.platform, 'meta'))
    .limit(1);
  return conn ?? null;
}

// Espelha uma conta da Meta em ad_accounts (upsert por accountId).
// Contas novas entram desligadas, exceto quando o perfil tem uma só conta
// (nesse caso ela já nasce ligada). Contas que já existem mantêm o
// interruptor como o usuário deixou.
async function upsertMetaAccount(
  db: DB,
  account: { id: string; name: string; accountStatus: number },
  onlyAccount: boolean
): Promise<void> {
  const accountId = normalizeAdAccountId(account.id);
  const metaStatus = accountStatusLabel(account.accountStatus);
  const [existing] = await db
    .select()
    .from(schema.adAccounts)
    .where(
      and(eq(schema.adAccounts.platform, 'meta'), eq(schema.adAccounts.accountId, accountId))
    )
    .limit(1);
  if (existing) {
    await db
      .update(schema.adAccounts)
      .set({ name: account.name, metaStatus, source: 'meta', status: 'conectada' })
      .where(eq(schema.adAccounts.id, existing.id));
  } else {
    await db.insert(schema.adAccounts).values({
      platform: 'meta',
      name: account.name,
      accountId,
      status: 'conectada',
      source: 'meta',
      enabled: onlyAccount,
      metaStatus
    });
  }
}

route('GET', '/meta/connection', async (db, _req, res) => {
  const conn = await loadMetaConnection(db);
  if (!conn) return sendJson(res, 200, { ok: true, connection: null });
  const accounts = await metaAccountsOf(db);
  return sendJson(res, 200, { ok: true, connection: publicMetaConnection(conn, accounts) });
});

// ------------------------------------------------------- OAuth (Facebook)
// GET /meta/oauth/start — abre o login do Facebook (requer login no painel).
// GET /meta/oauth/callback — volta do Facebook (pública, verificada por state).
route('GET', '/meta/oauth/start', async (db, req, res) => {
  void db;
  let url: string;
  let state: string;
  try {
    const origin = getOrigin(req);
    if (!origin) throw new Error('Não foi possível determinar o endereço do painel.');
    state = makeOAuthState();
    url = buildOAuthStartUrl(origin, state);
  } catch (e) {
    return sendError(res, 400, (e as Error).message);
  }
  return sendRedirect(res, url, oauthStateCookieHeader(state));
});

route('GET', '/meta/oauth/callback', async (db, req, res) => {
  const origin = getOrigin(req) || 'https://venda-ativa-standalone.vercel.app';
  const fail = (motivo: string) => {
    const m = encodeURIComponent(String(motivo).slice(0, 120));
    return sendRedirect(res, `/?meta=erro&motivo=${m}`, clearOAuthStateCookieHeader());
  };
  try {
    const q = queryParams(req.url);
    const fbError = q.get('error');
    if (fbError) {
      return fail(q.get('error_description') || 'Autorização negada no Facebook.');
    }
    const code = q.get('code');
    const state = q.get('state');
    if (!code) return fail('O Facebook não devolveu o código de autorização.');
    if (!statesMatch(readOAuthStateCookie(req), state)) {
      return fail('Sessão de login expirada ou inválida. Clique em "Adicionar perfil" novamente.');
    }
    const redirectUri = oauthRedirectUri(origin);
    const short = await exchangeCodeForToken(code, redirectUri);
    const long = await exchangeForLongLivedToken(short.accessToken);
    const profile = await realMetaClient.fetchProfile(long.accessToken);
    const accounts = await realMetaClient.listAdAccounts(long.accessToken);
    const expiresAt = long.expiresInSeconds
      ? new Date(Date.now() + long.expiresInSeconds * 1000)
      : null;

    const existing = await loadMetaConnection(db);
    const singleAccount = accounts.length === 1;
    const values = {
      platform: 'meta',
      adAccountId: singleAccount ? normalizeAdAccountId(accounts[0].id) : '',
      accessToken: long.accessToken,
      accountName: profile.name,
      status: 'conectada',
      lastSyncAt: null as Date | null,
      facebookUserId: profile.id,
      profileName: profile.name,
      tokenExpiresAt: expiresAt,
      authType: 'oauth'
    };
    if (existing) {
      await db
        .update(schema.metaConnections)
        .set(values)
        .where(eq(schema.metaConnections.id, existing.id));
    } else {
      await db.insert(schema.metaConnections).values(values);
    }
    for (const a of accounts) await upsertMetaAccount(db, a, singleAccount);
    return sendRedirect(res, '/?meta=conectado', clearOAuthStateCookieHeader());
  } catch (e) {
    return fail((e as Error).message || 'Falha ao conectar com o Facebook.');
  }
});

// Lista TODAS as contas do perfil (ao vivo, da Meta) com o interruptor de cada uma.
route('GET', '/meta/accounts', async (db, _req, res) => {
  const conn = await loadMetaConnection(db);
  if (!conn || !conn.accessToken) {
    return sendError(res, 400, 'Nenhum perfil conectado. Clique em "Adicionar perfil" em Integrações → Meta Ads.');
  }
  let accounts;
  try {
    accounts = await realMetaClient.listAdAccounts(conn.accessToken);
  } catch (e) {
    if (e instanceof MetaApiError && e.code === 190) {
      await db
        .update(schema.metaConnections)
        .set({ status: 'desconectada' })
        .where(eq(schema.metaConnections.id, conn.id));
      return sendError(res, 400, 'Token expirado ou revogado (erro 190 da Meta). Clique em "Reconectar" e autorize novamente.');
    }
    return sendError(res, 400, (e as Error).message);
  }
  const singleAccount = accounts.length === 1;
  for (const a of accounts) await upsertMetaAccount(db, a, singleAccount);
  return sendJson(res, 200, { ok: true, accounts: await metaAccountsOf(db) });
});

// Liga/desliga UMA conta (interruptor da lista "Contas de Anúncio (Meta)").
route('POST', '/meta/accounts/toggle', async (db, req, res) => {
  const b = (req.body ?? {}) as { accountId?: string; enabled?: boolean };
  let accountId: string;
  try {
    accountId = normalizeAdAccountId(String(b.accountId ?? ''));
  } catch {
    return sendError(res, 400, 'Informe o ID da conta de anúncio.');
  }
  const [row] = await db
    .select()
    .from(schema.adAccounts)
    .where(
      and(
        eq(schema.adAccounts.platform, 'meta'),
        eq(schema.adAccounts.source, 'meta'),
        eq(schema.adAccounts.accountId, accountId)
      )
    )
    .limit(1);
  if (!row) {
    return sendError(res, 404, 'Conta não encontrada na conexão Meta. Clique em "Atualizar lista" para buscar as contas do perfil.');
  }
  const [updated] = await db
    .update(schema.adAccounts)
    .set({ enabled: b.enabled === true })
    .where(eq(schema.adAccounts.id, row.id))
    .returning();
  return sendJson(res, 200, {
    ok: true,
    account: {
      id: updated.id,
      accountId: updated.accountId,
      name: updated.name,
      metaStatus: updated.metaStatus,
      enabled: updated.enabled,
      status: updated.status
    }
  });
});

// Liga/desliga TODAS as contas de uma vez ("Ativar todas").
route('POST', '/meta/accounts/enable-all', async (db, req, res) => {
  const b = (req.body ?? {}) as { enabled?: boolean };
  const enabled = b.enabled === true;
  const rows = await db
    .select({ id: schema.adAccounts.id })
    .from(schema.adAccounts)
    .where(and(eq(schema.adAccounts.platform, 'meta'), eq(schema.adAccounts.source, 'meta')));
  if (rows.length > 0) {
    await db
      .update(schema.adAccounts)
      .set({ enabled })
      .where(and(eq(schema.adAccounts.platform, 'meta'), eq(schema.adAccounts.source, 'meta')));
  }
  return sendJson(res, 200, { ok: true, updated: rows.length, enabled });
});

// ------------------------------------------------- conexão manual (token)
// Alternativa ao OAuth: token de usuário do sistema (sem expiração).
// Continua validando o token na Meta antes de salvar.
route('POST', '/meta/connection', async (db, req, res) => {
  const b = (req.body ?? {}) as { accessToken?: string; adAccountId?: string };
  const token = String(b.accessToken ?? '').trim();
  if (!token) return sendError(res, 400, 'Informe o token de acesso da Meta.');
  let adAccountId: string;
  try {
    adAccountId = normalizeAdAccountId(String(b.adAccountId ?? ''));
  } catch {
    return sendError(res, 400, 'Informe o ID da conta de anúncio (ex.: act_6931458613765).');
  }
  // Valida o token na Meta ANTES de salvar qualquer coisa.
  let accountName: string;
  try {
    const test = await realMetaClient.testConnection(token, adAccountId);
    accountName = test.accountName;
  } catch (e) {
    return sendError(res, 400, (e as Error).message);
  }
  const existing = await loadMetaConnection(db);
  const values = {
    platform: 'meta',
    adAccountId,
    accessToken: token,
    accountName,
    status: 'conectada',
    lastSyncAt: null as Date | null,
    facebookUserId: '',
    profileName: '',
    tokenExpiresAt: null as Date | null,
    authType: 'manual'
  };
  let conn: typeof schema.metaConnections.$inferSelect;
  if (existing) {
    [conn] = await db
      .update(schema.metaConnections)
      .set(values)
      .where(eq(schema.metaConnections.id, existing.id))
      .returning();
  } else {
    [conn] = await db.insert(schema.metaConnections).values(values).returning();
  }
  // Espelha a conta como vinda da conexão real — e desliga as demais contas
  // da conexão anterior: o token manual só cobre esta conta.
  const [acc] = await db
    .select()
    .from(schema.adAccounts)
    .where(
      and(eq(schema.adAccounts.platform, 'meta'), eq(schema.adAccounts.accountId, adAccountId))
    )
    .limit(1);
  if (acc) {
    await db
      .update(schema.adAccounts)
      .set({ name: accountName, status: 'conectada', source: 'meta', enabled: true, metaStatus: '' })
      .where(eq(schema.adAccounts.id, acc.id));
  } else {
    await db.insert(schema.adAccounts).values({
      platform: 'meta',
      name: accountName,
      accountId: adAccountId,
      status: 'conectada',
      source: 'meta',
      enabled: true,
      metaStatus: ''
    });
  }
  await db
    .update(schema.adAccounts)
    .set({ enabled: false })
    .where(
      and(
        eq(schema.adAccounts.platform, 'meta'),
        eq(schema.adAccounts.source, 'meta'),
        ne(schema.adAccounts.accountId, adAccountId)
      )
    );
  return sendJson(res, 200, { ok: true, connection: publicMetaConnection(conn, await metaAccountsOf(db)) });
});

route('POST', '/meta/connection/test', async (db, _req, res) => {
  const conn = await loadMetaConnection(db);
  if (!conn || !conn.accessToken) {
    return sendError(res, 400, 'Nenhuma conexão com o Meta Ads salva. Conecte primeiro.');
  }
  try {
    if (conn.authType === 'oauth') {
      // Valida o token pelo perfil; depois testa a primeira conta ligada.
      const profile = await realMetaClient.fetchProfile(conn.accessToken);
      if (profile.name !== conn.profileName) {
        await db
          .update(schema.metaConnections)
          .set({ profileName: profile.name, accountName: profile.name })
          .where(eq(schema.metaConnections.id, conn.id));
      }
      const [first] = await db
        .select()
        .from(schema.adAccounts)
        .where(
          and(
            eq(schema.adAccounts.platform, 'meta'),
            eq(schema.adAccounts.source, 'meta'),
            eq(schema.adAccounts.enabled, true)
          )
        )
        .orderBy(asc(schema.adAccounts.id))
        .limit(1);
      if (first) {
        const test = await realMetaClient.testConnection(conn.accessToken, first.accountId);
        await db
          .update(schema.metaConnections)
          .set({ status: 'conectada' })
          .where(eq(schema.metaConnections.id, conn.id));
        return sendJson(res, 200, { ok: true, accountName: test.accountName, accountStatus: test.accountStatus });
      }
      await db
        .update(schema.metaConnections)
        .set({ status: 'conectada' })
        .where(eq(schema.metaConnections.id, conn.id));
      return sendJson(res, 200, { ok: true, accountName: profile.name, accountStatus: '' });
    }
    const test = await realMetaClient.testConnection(conn.accessToken, conn.adAccountId);
    await db
      .update(schema.metaConnections)
      .set({ status: 'conectada', accountName: test.accountName })
      .where(eq(schema.metaConnections.id, conn.id));
    return sendJson(res, 200, { ok: true, accountName: test.accountName, accountStatus: test.accountStatus });
  } catch (e) {
    if (e instanceof MetaApiError && e.code === 190) {
      await db
        .update(schema.metaConnections)
        .set({ status: 'desconectada' })
        .where(eq(schema.metaConnections.id, conn.id));
    }
    return sendError(res, 400, (e as Error).message);
  }
});

// Sync manual (botão) e automático (ao abrir a tela Meta, { auto: true } —
// pula se o último sync tiver menos de 10 min, para não bater na Meta à toa).
route('POST', '/meta/sync', async (db, req, res) => {
  const b = (req.body ?? {}) as { from?: string; to?: string; auto?: boolean };
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if ((b.from && !dateRe.test(b.from)) || (b.to && !dateRe.test(b.to))) {
    return sendError(res, 400, 'Datas inválidas — use o formato AAAA-MM-DD.');
  }
  if (b.auto) {
    const conn = await loadMetaConnection(db);
    if (!conn || !conn.accessToken) {
      return sendJson(res, 200, { ok: true, skipped: true, reason: 'sem-conexao' });
    }
    if (conn.lastSyncAt && Date.now() - new Date(conn.lastSyncAt).getTime() < 10 * 60000) {
      return sendJson(res, 200, { ok: true, skipped: true, reason: 'recente', lastSyncAt: conn.lastSyncAt });
    }
  }
  try {
    const result = await syncMetaAds(db, { from: b.from, to: b.to });
    return sendJson(res, 200, { ok: true, ...result });
  } catch (e) {
    return sendError(res, 400, (e as Error).message);
  }
});

// Sync automático a cada 20 min, chamado por agendador EXTERNO nosso
// (a conta Hobby da Vercel só permite cron diário, então não há crons no
// vercel.json). Rota pública porque quem chama não tem cookie: se
// CRON_SECRET estiver cadastrado, exige "Authorization: Bearer
// <CRON_SECRET>". Sem o segredo, aceita a chamada, mas no máximo 1 sync a
// cada 15 min (trava abaixo) — o pior caso de abuso é sincronizar os
// próprios dados do dono um pouco antes da hora, sem abusar da Graph API.
route('GET', '/meta/cron-sync', async (db, req, res) => {
  const secret = (process.env.CRON_SECRET || '').trim();
  const auth = String(req.headers.authorization ?? '');
  if (secret && auth !== `Bearer ${secret}`) {
    return sendError(res, 401, 'Não autorizado.');
  }
  const conn = await loadMetaConnection(db);
  if (!conn || !conn.accessToken) {
    return sendJson(res, 200, { ok: true, skipped: true, reason: 'sem-conexao' });
  }
  if (conn.lastSyncAt && Date.now() - new Date(conn.lastSyncAt).getTime() < 15 * 60000) {
    return sendJson(res, 200, { ok: true, skipped: true, reason: 'recente', lastSyncAt: conn.lastSyncAt });
  }
  try {
    const result = await syncMetaAds(db, {});
    return sendJson(res, 200, { ok: true, ...result });
  } catch (e) {
    // Cron não pode quebrar: registra e responde 200 com o erro legível.
    console.error('[venda-ativa] cron-sync falhou:', (e as Error).message);
    return sendJson(res, 200, { ok: false, error: (e as Error).message });
  }
});

route('DELETE', '/meta/connection', async (db, _req, res) => {
  const conn = await loadMetaConnection(db);
  if (conn) {
    await db.delete(schema.metaConnections).where(eq(schema.metaConnections.id, conn.id));
    // Desliga as contas da conexão apagada; registros manuais não são tocados.
    await db
      .update(schema.adAccounts)
      .set({ enabled: false, status: 'desconectada' })
      .where(and(eq(schema.adAccounts.platform, 'meta'), eq(schema.adAccounts.source, 'meta')));
  }
  return sendJson(res, 200, { ok: true });
});

// ------------------------------------------------------------------- regras
route('GET', '/rules', async (db, _req, res) => {
  const rows = await db.select().from(schema.rules).orderBy(asc(schema.rules.id));
  return sendJson(res, 200, { ok: true, rules: rows });
});

route('POST', '/rules', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (!b.name || !b.action || !b.metric) return sendError(res, 400, 'Informe nome, ação e métrica.');
  const values = {
    name: String(b.name),
    product: String(b.product ?? ''),
    platform: String(b.platform ?? 'meta'),
    targetType: String(b.targetType ?? 'campaign'),
    nameFilter: String(b.nameFilter ?? ''),
    action: String(b.action),
    actionValueCents: Number(b.actionValueCents ?? 0),
    metric: String(b.metric),
    operator: String(b.operator ?? '>'),
    threshold: Number(b.threshold ?? 0),
    periodDays: Number(b.periodDays ?? 7),
    frequencyMinutes: Number(b.frequencyMinutes ?? 15),
    dailyLimit: Number(b.dailyLimit ?? 10),
    active: b.active !== false
  };
  const [row] = b.id
    ? await db.update(schema.rules).set(values).where(eq(schema.rules.id, Number(b.id))).returning()
    : await db.insert(schema.rules).values(values).returning();
  return sendJson(res, 200, { ok: true, rule: row });
});

route('DELETE', '/rules/:id', async (db, _req, res, params) => {
  await db.delete(schema.rules).where(eq(schema.rules.id, Number(params.id)));
  return sendJson(res, 200, { ok: true });
});

// ------------------------------------------------------------------- taxas
route('GET', '/taxes', async (db, _req, res) => {
  const [tax] = await db.select().from(schema.taxSettings).limit(1);
  const fees = await db.select().from(schema.paymentFees);
  const costs = await db.select().from(schema.productCosts);
  return sendJson(res, 200, { ok: true, tax, paymentFees: fees, productCosts: costs });
});

route('POST', '/taxes', async (db, req, res) => {
  const b = (req.body ?? {}) as {
    tax?: { salesTaxPct?: number; adSpendTaxPct?: number; extraTaxPct?: number };
    paymentFees?: Array<{ paymentType: string; pct: number }>;
    productCosts?: Array<{ product: string; costCents: number }>;
  };
  if (b.tax) {
    const [row] = await db.select().from(schema.taxSettings).limit(1);
    if (!row) {
      await db.insert(schema.taxSettings).values({
        salesTaxPct: 0, // sem imposto no painel
        adSpendTaxPct: 0,
        extraTaxPct: 0
      });
    } else {
      await db
        .update(schema.taxSettings)
        .set({
          salesTaxPct: 0, // sem imposto no painel
          adSpendTaxPct: 0,
          extraTaxPct: 0
        })
        .where(eq(schema.taxSettings.id, row.id));
    }
  }
  if (Array.isArray(b.paymentFees)) {
    for (const f of b.paymentFees) {
      const [row] = await db
        .select()
        .from(schema.paymentFees)
        .where(eq(schema.paymentFees.paymentType, f.paymentType))
        .limit(1);
      if (row) {
        await db.update(schema.paymentFees).set({ pct: Number(f.pct) }).where(eq(schema.paymentFees.id, row.id));
      } else {
        await db.insert(schema.paymentFees).values({ paymentType: f.paymentType, pct: Number(f.pct), basis: 'faturamento' });
      }
    }
  }
  if (Array.isArray(b.productCosts)) {
    // A lista enviada é a lista final: custo removido na tela é apagado.
    const keep = new Set(b.productCosts.map((c) => c.product));
    for (const old of await db.select().from(schema.productCosts)) {
      if (!keep.has(old.product)) {
        await db.delete(schema.productCosts).where(eq(schema.productCosts.id, old.id));
      }
    }
    for (const c of b.productCosts) {
      const [row] = await db
        .select()
        .from(schema.productCosts)
        .where(eq(schema.productCosts.product, c.product))
        .limit(1);
      if (row) {
        await db.update(schema.productCosts).set({ costCents: Number(c.costCents) }).where(eq(schema.productCosts.id, row.id));
      } else {
        await db.insert(schema.productCosts).values({ product: c.product, costCents: Number(c.costCents) });
      }
    }
  }
  return sendJson(res, 200, { ok: true });
});

// ---------------------------------------------------------------- despesas
route('GET', '/expenses', async (db, req, res) => {
  const q = queryParams(req.url);
  const now = new Date();
  const from = parseDate(q.get('from'), new Date(now.getFullYear(), now.getMonth(), 1));
  const to = endOfDay(parseDate(q.get('to'), now));
  const rows = (
    await db
      .select()
      .from(schema.expenses)
      .where(and(gte(schema.expenses.date, from), lte(schema.expenses.date, to)))
      .orderBy(desc(schema.expenses.date))
  ).filter((e) => !e.isDemo);
  return sendJson(res, 200, { ok: true, expenses: rows });
});

route('POST', '/expenses', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const amount = Number(b.amountCents ?? Math.round(Number(b.amount ?? 0) * 100));
  if (!b.name || !amount) return sendError(res, 400, 'Informe nome e valor.');
  const [row] = await db
    .insert(schema.expenses)
    .values({ name: String(b.name), amountCents: amount, date: parseDate(typeof b.date === 'string' ? b.date : null, new Date()) })
    .returning();
  return sendJson(res, 200, { ok: true, expense: row });
});

route('DELETE', '/expenses/:id', async (db, _req, res, params) => {
  await db.delete(schema.expenses).where(eq(schema.expenses.id, Number(params.id)));
  return sendJson(res, 200, { ok: true });
});

// ------------------------------------------------------------ metas diárias
route('GET', '/goals', async (db, req, res) => {
  const q = queryParams(req.url);
  const now = new Date();
  const from = parseDate(q.get('from'), new Date(now.getFullYear(), now.getMonth(), 1));
  const to = endOfDay(parseDate(q.get('to'), now));
  const rows = await db
    .select()
    .from(schema.goals)
    .where(and(gte(schema.goals.date, from), lte(schema.goals.date, to)))
    .orderBy(asc(schema.goals.date));
  return sendJson(res, 200, { ok: true, goals: rows });
});

route('POST', '/goals', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const target = Number(b.targetCents ?? Math.round(Number(b.target ?? 0) * 100));
  if (!target) return sendError(res, 400, 'Informe o valor da meta.');
  const [row] = await db
    .insert(schema.goals)
    .values({
      date: parseDate(typeof b.date === 'string' ? b.date : null, new Date()),
      type: String(b.type ?? 'liquido'),
      targetCents: target
    })
    .returning();
  return sendJson(res, 200, { ok: true, goal: row });
});

route('DELETE', '/goals/:id', async (db, _req, res, params) => {
  await db.delete(schema.goals).where(eq(schema.goals.id, Number(params.id)));
  return sendJson(res, 200, { ok: true });
});

// --------------------------------------------------------------- relatórios
route('GET', '/report', async (db, req, res) => {
  const q = queryParams(req.url);
  const now = new Date();
  const from = parseDate(q.get('from'), new Date(now.getFullYear(), now.getMonth(), 1));
  const to = endOfDay(parseDate(q.get('to'), now));
  const spDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
  const singleDay = spDay(from) === spDay(to);
  const { feeMap, costMap, tax } = await taxMaps(db);
  const scope = await metaAccountScope(db);
  const orders = (
    await db
      .select()
      .from(schema.orders)
      .where(and(gte(schema.orders.date, from), lte(schema.orders.date, to)))
  ).filter((o) => isRealOrder(o) && scope.hasEnabled && scope.orderInScope(o.utmCampaign));
  const metrics = await db
    .select()
    .from(schema.campaignMetrics)
    .where(
      and(
        eq(schema.campaignMetrics.level, 'campaign'),
        gte(schema.campaignMetrics.date, from),
        lte(schema.campaignMetrics.date, to)
      )
    );
  const expenses = (
    await db
      .select()
      .from(schema.expenses)
      .where(and(gte(schema.expenses.date, from), lte(schema.expenses.date, to)))
  ).filter((e) => !e.isDemo && scope.hasEnabled);
  const buckets = new Map<string, { sales: number; grossCents: number; netCents: number; spendCents: number; expensesCents: number }>();
  const keyOf = (d: Date) =>
    singleDay
      ? `${d
          .toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false })
          .padStart(2, '0')}:00`
      : d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const bucket = (d: Date) => {
    const k = keyOf(d);
    const b = buckets.get(k) ?? { sales: 0, grossCents: 0, netCents: 0, spendCents: 0, expensesCents: 0 };
    buckets.set(k, b);
    return b;
  };
  for (const o of orders.filter((x) => x.status === 'aprovada')) {
    const e = enrichOrder(
      { status: o.status, amountCents: o.amountCents, gatewayFeeCents: o.gatewayFeeCents, partnerFeeCents: o.partnerFeeCents, paymentType: o.paymentType, product: o.product },
      feeMap, costMap, tax
    );
    const b = bucket(new Date(o.date));
    b.sales += 1;
    b.grossCents += e.grossCents;
    b.netCents += e.netCents;
  }
  for (const m of metrics.filter((x) => !x.isDemo && scope.hasEnabled && (x.platform !== 'meta' || scope.belongs(x)))) bucket(new Date(m.date)).spendCents += m.spendCents;
  for (const e of expenses) bucket(new Date(e.date)).expensesCents += e.amountCents;
  const rows = [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, b]) => ({
      label,
      ...b,
      profitCents: b.netCents - b.spendCents - b.expensesCents,
      roas: b.spendCents > 0 ? b.grossCents / b.spendCents : null
    }));
  return sendJson(res, 200, { ok: true, hourly: singleDay, rows });
});

// ----------------------------------------------------------------- eventos
route('GET', '/events', async (db, req, res) => {
  const q = queryParams(req.url);
  const now = new Date();
  const from = parseDate(q.get('from'), new Date(now.getFullYear(), now.getMonth(), 1));
  const to = endOfDay(parseDate(q.get('to'), now));
  const type = q.get('type') || '';
  const status = q.get('status') || '';
  const search = (q.get('q') || '').toLowerCase();
  const limit = Math.min(Math.max(Number(q.get('limit') || 50) || 50, 1), 200);
  const offset = Math.max(Number(q.get('offset') || 0) || 0, 0);
  // Mesma fonte/escopo do Resumo e da Meta: contador e lista contam a
  // mesma coisa, no mesmo período. Filtro e paginação no servidor — a
  // lista mostra o que o contador conta (antes: últimos 100 de todos os
  // tipos, filtro no cliente, IC antigo sumia).
  const scope = await metaAccountScope(db);
  const all = await scopedRealEvents(db, from, to, scope);
  const count = (n: string) => all.filter((e) => e.eventName === n).length;
  const funnel = {
    pageView: count('PageView'),
    viewContent: count('ViewContent'),
    addToCart: count('AddToCart'),
    initiateCheckout: count('InitiateCheckout'),
    purchase: count('Purchase')
  };
  const ok = all.filter((e) => e.status === 'ok').length;
  const erro = all.filter((e) => e.status === 'erro').length;
  const filtered = all.filter((e) => {
    if (type && e.eventName !== type) return false;
    if (status && e.status !== status) return false;
    if (
      search &&
      !`${e.eventName} ${e.url} ${e.utmSource} ${e.utmCampaign} ${e.utmContent} ${e.detail}`
        .toLowerCase()
        .includes(search)
    )
      return false;
    return true;
  });
  const page = filtered.slice(offset, offset + limit);
  const webhookAll = await db
    .select()
    .from(schema.webhookEvents)
    .where(
      and(gte(schema.webhookEvents.receivedAt, from), lte(schema.webhookEvents.receivedAt, to))
    )
    .orderBy(desc(schema.webhookEvents.receivedAt));
  const webhookReal = webhookAll.filter((w) => {
    const raw = JSON.stringify(w.rawPayload ?? '');
    return (
      !/teste|test/i.test(w.eventLabel) &&
      !/teste|test/i.test(raw) &&
      !/demo@exemplo\.com|cliente@exemplo\.com|joao\.silva@exemplo\.com|produto de teste/i.test(raw)
    );
  });
  return sendJson(res, 200, {
    ok: true,
    funnel,
    total: all.length,
    okCount: ok,
    erroCount: erro,
    events: page,
    filteredTotal: filtered.length,
    limit,
    offset,
    webhookEvents: webhookReal.slice(0, 50),
    webhookTotal: webhookReal.length,
    hasEnabledAccount: scope.hasEnabled
  });
});

// ------------------------------------------------------------ notificações
route('GET', '/notifications', async (db, _req, res) => {
  const [row] = await db.select().from(schema.notificationSettings).limit(1);
  return sendJson(res, 200, { ok: true, notifications: row ?? null });
});

route('POST', '/notifications', async (db, req, res) => {
  const b = (req.body ?? {}) as { salesApproved?: boolean; salesPending?: boolean; reportTimes?: string };
  const [row] = await db.select().from(schema.notificationSettings).limit(1);
  if (!row) {
    await db.insert(schema.notificationSettings).values({
      salesApproved: b.salesApproved ?? true,
      salesPending: b.salesPending ?? false,
      reportTimes: b.reportTimes ?? ''
    });
  } else {
    await db
      .update(schema.notificationSettings)
      .set({
        salesApproved: b.salesApproved ?? row.salesApproved,
        salesPending: b.salesPending ?? row.salesPending,
        reportTimes: b.reportTimes ?? row.reportTimes
      })
      .where(eq(schema.notificationSettings.id, row.id));
  }
  return sendJson(res, 200, { ok: true });
});

// --------------------------------------------------------- perfil / conta
route('GET', '/profile', async (db, _req, res) => {
  const [row] = await db.select().from(schema.profile).limit(1);
  return sendJson(res, 200, { ok: true, profile: row ?? null });
});

route('POST', '/profile', async (db, req, res) => {
  const b = (req.body ?? {}) as { name?: string; email?: string };
  const [row] = await db.select().from(schema.profile).limit(1);
  if (!row) {
    await db.insert(schema.profile).values({ name: String(b.name ?? ''), email: String(b.email ?? '') });
  } else {
    await db
      .update(schema.profile)
      .set({ name: String(b.name ?? row.name), email: String(b.email ?? row.email) })
      .where(eq(schema.profile.id, row.id));
  }
  return sendJson(res, 200, { ok: true });
});

// ------------------------------------------------------------- dashboards
route('GET', '/dashboards', async (db, _req, res) => {
  const rows = await db.select().from(schema.dashboards).orderBy(asc(schema.dashboards.position));
  return sendJson(res, 200, { ok: true, dashboards: rows });
});

route('POST', '/dashboards', async (db, req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (!b.name) return sendError(res, 400, 'Informe o nome do dashboard.');
  const values = {
    name: String(b.name),
    revenueType: String(b.revenueType ?? 'liquido'),
    timezone: String(b.timezone ?? 'America/Sao_Paulo'),
    currency: String(b.currency ?? 'BRL'),
    countInterest: b.countInterest === true,
    countShipping: b.countShipping === true,
    position: Number(b.position ?? 0)
  };
  const [row] = b.id
    ? await db.update(schema.dashboards).set(values).where(eq(schema.dashboards.id, Number(b.id))).returning()
    : await db.insert(schema.dashboards).values(values).returning();
  return sendJson(res, 200, { ok: true, dashboard: row });
});

route('DELETE', '/dashboards/:id', async (db, _req, res, params) => {
  await db.delete(schema.dashboards).where(eq(schema.dashboards.id, Number(params.id)));
  return sendJson(res, 200, { ok: true });
});

route('POST', '/dashboards/:id/move', async (db, req, res, params) => {
  const b = (req.body ?? {}) as { direction?: string };
  const id = Number(params.id);
  const rows = await db.select().from(schema.dashboards).orderBy(asc(schema.dashboards.position));
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return sendError(res, 404, 'Dashboard não encontrado.');
  const j = b.direction === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= rows.length) return sendJson(res, 200, { ok: true });
  const a = rows[i];
  const c = rows[j];
  await db.update(schema.dashboards).set({ position: c.position }).where(eq(schema.dashboards.id, a.id));
  await db.update(schema.dashboards).set({ position: a.position }).where(eq(schema.dashboards.id, c.id));
  return sendJson(res, 200, { ok: true });
});

// ------------------------------------------------------------------ entrada
export async function handleDashboardApi(req: ReqLike, res: ResLike): Promise<void> {
  const path = apiPath(req.url);
  const method = (req.method || 'GET').toUpperCase();
  // Health não toca no banco por padrão: monitor/healthcheck frequente
  // acordando o compute do Neon free queima a cota mensal e derruba o
  // painel (foi o que aconteceu em 27/12). /api/health?db=1 confere o
  // banco de verdade e devolve a causa real se estiver fora.
  if (path === '/health' && method === 'GET') {
    const checkDb = queryParams(req.url).get('db') === '1';
    if (!checkDb) {
      return sendJson(res, 200, { ok: true, service: 'venda-ativa', version: 'db-hardening-v2', time: new Date().toISOString() });
    }
    try {
      const db = await getDb();
      await db.execute(sql`select 1`);
      return sendJson(res, 200, { ok: true, service: 'venda-ativa', version: 'db-hardening-v2', db: 'ok', time: new Date().toISOString() });
    } catch (e) {
      return sendJson(res, 200, { ok: false, service: 'venda-ativa', version: 'db-hardening-v2', db: 'erro', error: dbErrorDetail(e), time: new Date().toISOString() });
    }
  }
  try {
    const db = await getDb();
    if (!PUBLIC_PATHS.has(path) && !isAuthenticated(req)) {
      return sendError(res, 401, 'Não autenticado. Faça login no painel.');
    }
    for (const r of routes) {
      if (r.method !== method) continue;
      const params = matchPattern(r.pattern, path);
      if (params) {
        await r.handler(db, req, res, params);
        return;
      }
    }
    return sendError(res, 404, `Rota não encontrada: ${method} ${path}`);
  } catch (e) {
    console.error('[venda-ativa] erro na API:', e);
    return sendError(res, 500, dbErrorDetail(e) || 'Erro interno.');
  }
}

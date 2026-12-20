// Teste da conexão Meta Ads + sincronização + registro do Purchase no funil.
// Usa o banco em memória (pg-mem) — sem Meta real, sem Neon.
// O cliente da Graph API é substituído por um mock com fixtures realistas.
// Uso: npm run test:meta
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'admin123';

const { getDb, dedupeCampaignMetrics } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { eq, and, sql } = await import('drizzle-orm');
const metaAds = await import('../server/lib/metaAds.js');
const { maybeSendPurchase } = await import('../server/routes.js');

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

const db = await getDb();

// ------------------------------------------------------------------ fixtures
// Estrutura: 2 campanhas, 2 conjuntos, 2 anúncios; insights de 2 dias.
const fixture = {
  campaigns: [
    { id: '111', name: 'galinheiro', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 5000, lifetimeBudgetCents: 0 },
    { id: '222', name: 'salmos', status: 'PAUSED', effectiveStatus: 'PAUSED', dailyBudgetCents: 0, lifetimeBudgetCents: 20000 }
  ],
  adsets: [
    { id: '101', name: 'conjunto-a', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 3000, lifetimeBudgetCents: 0, campaignId: '111' },
    { id: '202', name: 'conjunto-b', status: 'PAUSED', effectiveStatus: 'PAUSED', dailyBudgetCents: 0, lifetimeBudgetCents: 0, campaignId: '222' }
  ],
  ads: [
    { id: '1001', name: 'VD1', status: 'ACTIVE', effectiveStatus: 'ACTIVE', campaignId: '111', adsetId: '101' },
    { id: '2002', name: 'VD2', status: 'PAUSED', effectiveStatus: 'PAUSED', campaignId: '222', adsetId: '202' }
  ],
  insights: {
    account: [
      { date: '2026-12-07', spendCents: 10000, impressions: 5000, clicks: 100 },
      { date: '2026-12-08', spendCents: 12000, impressions: 6000, clicks: 120 }
    ],
    campaign: [
      { date: '2026-12-07', campaignId: '111', campaignName: 'galinheiro', spendCents: 8000, impressions: 4000, clicks: 80 },
      { date: '2026-12-08', campaignId: '111', campaignName: 'galinheiro', spendCents: 9000, impressions: 4500, clicks: 90 },
      { date: '2026-12-07', campaignId: '222', campaignName: 'salmos', spendCents: 2000, impressions: 1000, clicks: 20 },
      { date: '2026-12-08', campaignId: '222', campaignName: 'salmos', spendCents: 3000, impressions: 1500, clicks: 30 }
    ],
    adset: [
      { date: '2026-12-07', campaignId: '111', campaignName: 'galinheiro', adsetId: '101', adsetName: 'conjunto-a', spendCents: 8000, impressions: 4000, clicks: 80 },
      { date: '2026-12-08', campaignId: '111', campaignName: 'galinheiro', adsetId: '101', adsetName: 'conjunto-a', spendCents: 9000, impressions: 4500, clicks: 90 },
      { date: '2026-12-07', campaignId: '222', campaignName: 'salmos', adsetId: '202', adsetName: 'conjunto-b', spendCents: 2000, impressions: 1000, clicks: 20 },
      { date: '2026-12-08', campaignId: '222', campaignName: 'salmos', adsetId: '202', adsetName: 'conjunto-b', spendCents: 3000, impressions: 1500, clicks: 30 }
    ],
    ad: [
      { date: '2026-12-07', campaignId: '111', campaignName: 'galinheiro', adsetId: '101', adsetName: 'conjunto-a', adId: '1001', adName: 'VD1', spendCents: 8000, impressions: 4000, clicks: 80 },
      { date: '2026-12-08', campaignId: '111', campaignName: 'galinheiro', adsetId: '101', adsetName: 'conjunto-a', adId: '1001', adName: 'VD1', spendCents: 9000, impressions: 4500, clicks: 90 },
      { date: '2026-12-07', campaignId: '222', campaignName: 'salmos', adsetId: '202', adsetName: 'conjunto-b', adId: '2002', adName: 'VD2', spendCents: 2000, impressions: 1000, clicks: 20 },
      { date: '2026-12-08', campaignId: '222', campaignName: 'salmos', adsetId: '202', adsetName: 'conjunto-b', adId: '2002', adName: 'VD2', spendCents: 3000, impressions: 1500, clicks: 30 }
    ]
  }
};

const mockClient: metaAds.MetaClient = {
  testConnection: async () => ({ accountName: 'Conta Teste', accountStatus: '1', currency: 'BRL' }),
  fetchProfile: async () => ({ id: '999', name: 'Perfil Teste' }),
  listAdAccounts: async () => [{ id: '6931458613765', name: 'Conta Teste', accountStatus: 1 }],
  listCampaigns: async () => fixture.campaigns,
  listAdsets: async () => fixture.adsets,
  listAds: async () => fixture.ads,
  getInsights: async (_token, _id, level) => fixture.insights[level],
  getObjectState: async (_token, metaId) => ({ id: metaId, name: 'obj', status: 'ACTIVE', effectiveStatus: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 5000, lifetimeBudgetCents: 0 }),
  updateStatus: async (_token, metaId, status) => ({ id: metaId, name: 'obj', status, effectiveStatus: status, dailyBudgetCents: 5000, lifetimeBudgetCents: 0 }),
  updateDailyBudget: async (_token, metaId, cents) => ({ id: metaId, name: 'obj', status: 'ACTIVE', effectiveStatus: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: cents, lifetimeBudgetCents: 0 }),
  updateLifetimeBudget: async (_token, metaId, cents) => ({ id: metaId, name: 'obj', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 0, lifetimeBudgetCents: cents })
};

// ------------------------------------------------------- conexão fake no banco
await db.insert(schema.metaConnections).values({
  platform: 'meta',
  adAccountId: 'act_6931458613765',
  accessToken: 'TOKEN_FAKE_SOMENTE_PARA_TESTE',
  accountName: '',
  status: 'conectada'
});

// Linha de demonstração ocupando a chave de galinheiro / 2026-12-07:
// a sincronização NÃO pode alterá-la e deve pular esse dia (skippedDemo).
await db.insert(schema.campaignMetrics).values({
  platform: 'meta',
  level: 'campaign',
  accountName: 'Conta Teste',
  campaignName: 'galinheiro',
  date: new Date('2026-12-07T00:00:00-03:00'),
  status: 'ativo',
  spendCents: 99999,
  budgetCents: 0,
  impressions: 0,
  clicks: 0,
  isDemo: true
});

const metricsWhere = (extra = '') =>
  db
    .select()
    .from(schema.campaignMetrics)
    .where(and(eq(schema.campaignMetrics.platform, 'meta'), eq(schema.campaignMetrics.isDemo, false)));

// ------------------------------------------------------------ 1ª sincronização
const r1 = await metaAds.syncMetaAds(db, { from: '2026-12-07', to: '2026-12-08' }, mockClient);
check('sync 1: 2 campanhas, 2 conjuntos, 2 anúncios', r1.campaigns === 2 && r1.adsets === 2 && r1.ads === 2, JSON.stringify(r1));
check('sync 1: 2 dias', r1.days === 2, `days=${r1.days}`);
check('sync 1: 13 inseridas (1 dia pulado por demo)', r1.inserted === 13, `inserted=${r1.inserted}`);
check('sync 1: 0 atualizadas', r1.updated === 0, `updated=${r1.updated}`);
check('sync 1: 1 pulada (demo)', r1.skippedDemo === 1, `skippedDemo=${r1.skippedDemo}`);

const rows1 = await metricsWhere();
check('13 linhas reais no banco', rows1.length === 13, `rows=${rows1.length}`);

const find = (level: string, name: string, date: string) =>
  rows1.find(
    (r) =>
      r.level === level &&
      (r.campaignName === name || r.adsetName === name || r.adName === name) &&
      metaAds.dayKey(new Date(r.date)) === date
  );

const gal0808 = find('campaign', 'galinheiro', '2026-12-08');
check(
  'mapeamento campanha galinheiro 08/12: gasto 9000, ativo, orçamento 5000, utm',
  !!gal0808 &&
    gal0808.spendCents === 9000 &&
    gal0808.status === 'ativo' &&
    gal0808.budgetCents === 5000 &&
    gal0808.utmCampaign === 'galinheiro' &&
    gal0808.impressions === 4500 &&
    gal0808.clicks === 90,
  JSON.stringify(gal0808)
);
const sal0707 = find('campaign', 'salmos', '2026-12-07');
check(
  'mapeamento campanha salmos 07/12: gasto 2000, pausado, orçamento vitalício 20000',
  !!sal0707 && sal0707.spendCents === 2000 && sal0707.status === 'pausado' && sal0707.budgetCents === 20000,
  JSON.stringify(sal0707)
);
const acc0707 = rows1.find((r) => r.level === 'account' && metaAds.dayKey(new Date(r.date)) === '2026-12-07');
check(
  'linha de conta 07/12: gasto 10000, nome da conta',
  !!acc0707 && acc0707.spendCents === 10000 && acc0707.accountName === 'Conta Teste',
  JSON.stringify(acc0707)
);
const vd10808 = find('ad', 'VD1', '2026-12-08');
check(
  'linha de anúncio VD1 08/12: nomes do conjunto e da campanha',
  !!vd10808 && vd10808.adsetName === 'conjunto-a' && vd10808.campaignName === 'galinheiro' && vd10808.spendCents === 9000,
  JSON.stringify(vd10808)
);
const demoRow = (
  await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.isDemo, true))
)[0];
check('linha demo intacta (gasto 99999)', !!demoRow && demoRow.spendCents === 99999, JSON.stringify(demoRow));

const [conn1] = await db.select().from(schema.metaConnections);
check('conexão com lastSyncAt após sync', !!conn1.lastSyncAt && conn1.status === 'conectada', JSON.stringify(conn1));

// ------------------------------------------------------------ 2ª sincronização
const r2 = await metaAds.syncMetaAds(db, { from: '2026-12-07', to: '2026-12-08' }, mockClient);
check('sync 2: 0 inseridas (sem duplicar)', r2.inserted === 0, `inserted=${r2.inserted}`);
check('sync 2: 13 atualizadas', r2.updated === 13, `updated=${r2.updated}`);
check('sync 2: 1 pulada (demo)', r2.skippedDemo === 1, `skippedDemo=${r2.skippedDemo}`);
const rows2 = await metricsWhere();
check('ainda 13 linhas reais (sem duplicatas)', rows2.length === 13, `rows=${rows2.length}`);

// ------------------------------------------------- conta USD → BRL
const usdClient: metaAds.MetaClient = {
  ...mockClient,
  testConnection: async () => ({ accountName: 'Conta Teste', accountStatus: '1', currency: 'USD' })
};
const rUsd = await metaAds.syncMetaAds(db, { from: '2026-12-07', to: '2026-12-08', fxRates: { USD: 5 } }, usdClient);
const rowsUsd = await metricsWhere();
const galUsd = rowsUsd.find((r) => r.level === 'campaign' && r.campaignName === 'galinheiro' && metaAds.dayKey(new Date(r.date)) === '2026-12-08');
check('USD: gasto US$90,00 vira R$450,00 e orçamento US$50,00 vira R$250,00', !!galUsd && galUsd.spendCents === 45000 && galUsd.budgetCents === 25000, JSON.stringify(galUsd));
check('USD: sync reporta moeda e cotação', rUsd.currencies[0]?.currency === 'USD' && rUsd.currencies[0]?.rateToBrl === 5, JSON.stringify(rUsd.currencies));

// ------------------------------------------------- 3ª sync: valor mudou → atualiza
fixture.insights.campaign.find((c) => c.campaignName === 'salmos' && c.date === '2026-12-08')!.spendCents = 3100;
await metaAds.syncMetaAds(db, { from: '2026-12-07', to: '2026-12-08' }, mockClient);
const rows3 = await metricsWhere();
const sal0808 = rows3.find(
  (r) => r.level === 'campaign' && r.campaignName === 'salmos' && metaAds.dayKey(new Date(r.date)) === '2026-12-08'
);
check('sync 3: gasto atualizado 3000 → 3100', !!sal0808 && sal0808.spendCents === 3100, JSON.stringify(sal0808));

// ------------------------------------------------------------- erro 190
const failingClient: metaAds.MetaClient = {
  ...mockClient,
  testConnection: async () => {
    throw new metaAds.MetaApiError('Token inválido ou expirado (erro 190 da Meta).', 190);
  }
};
let threw190 = false;
try {
  await metaAds.syncMetaAds(db, { from: '2026-12-07', to: '2026-12-08' }, failingClient);
} catch (e) {
  threw190 = (e as Error).message.includes('190');
}
check('erro 190: sync lança erro claro em pt-BR', threw190);
const [conn2] = await db.select().from(schema.metaConnections);
check('erro 190: conexão marcada como desconectada', conn2.status === 'desconectada', `status=${conn2.status}`);

// ------------------------------------------------------- dedupe (migração 0002)
// O índice único já impede duplicatas: para testar o dedupe, solta-se o
// índice, criam-se 2 linhas com a mesma chave, roda-se o dedupe e recria-se
// o índice — provando que, após o dedupe, a migração passa.
await db.execute(sql.raw('DROP INDEX "campaign_metrics_upsert_unique"'));
await db.insert(schema.campaignMetrics).values([
  { platform: 'meta', level: 'campaign', accountName: 'Conta Teste', campaignName: 'dedupe-teste', date: new Date('2026-12-07T00:00:00-03:00'), status: 'ativo', spendCents: 1000, budgetCents: 0, impressions: 100, clicks: 10, isDemo: false },
  { platform: 'meta', level: 'campaign', accountName: 'Conta Teste', campaignName: 'dedupe-teste', date: new Date('2026-12-07T00:00:00-03:00'), status: 'ativo', spendCents: 2000, budgetCents: 0, impressions: 200, clicks: 20, isDemo: false }
]);
const removed = await dedupeCampaignMetrics(db);
check('dedupe: 1 linha duplicada removida', removed === 1, `removed=${removed}`);
const deduped = await db
  .select()
  .from(schema.campaignMetrics)
  .where(eq(schema.campaignMetrics.campaignName, 'dedupe-teste'));
check(
  'dedupe: 1 linha restante com valores somados (3000/300/30)',
  deduped.length === 1 && deduped[0].spendCents === 3000 && deduped[0].impressions === 300 && deduped[0].clicks === 30,
  JSON.stringify(deduped)
);
await db.execute(
  sql.raw(
    'CREATE UNIQUE INDEX "campaign_metrics_upsert_unique" ON "campaign_metrics" USING btree ("platform","level","account_name","campaign_name","adset_name","ad_name","date")'
  )
);
check('dedupe: índice único recriado sem erro (migração passa)', true);
await db.delete(schema.campaignMetrics).where(eq(schema.campaignMetrics.campaignName, 'dedupe-teste'));

// ---------------------------------------------------------- utilidades
check('normalizeAdAccountId aceita act_ e só números', metaAds.normalizeAdAccountId('act_6931458613765') === 'act_6931458613765' && metaAds.normalizeAdAccountId('6931458613765') === 'act_6931458613765');
check('moneyToCents: "123.45" → 12345', metaAds.moneyToCents('123.45') === 12345);
check('metaStatusToPanel: ACTIVE→ativo, PAUSED→pausado', metaAds.metaStatusToPanel('ACTIVE') === 'ativo' && metaAds.metaStatusToPanel('PAUSED') === 'pausado');

// ------------------------------------------------- Purchase no funil (adendo)
const purchaseCount = async () =>
  Number(
    (
      await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.pixelEvents)
        .where(eq(schema.pixelEvents.eventName, 'Purchase'))
    )[0]?.n ?? 0
  );

const [order1] = await db
  .insert(schema.orders)
  .values({
    externalId: 'pay-test-1',
    status: 'aprovada',
    product: '60 Projetos Galinheiro e Viveiro',
    paymentType: 'pix',
    amountCents: 2700,
    gatewayFeeCents: 40,
    email: 'teste@exemplo.com',
    date: new Date()
  })
  .returning();
await maybeSendPurchase(db, order1);
check('Purchase registrado p/ pedido aprovado (sem token CAPI)', (await purchaseCount()) === 1);
const [p1] = await db
  .select()
  .from(schema.pixelEvents)
  .where(eq(schema.pixelEvents.externalId, 'pay-test-1'));
check(
  'Purchase com externalId, status erro e motivo claro',
  !!p1 && p1.status === 'erro' && p1.detail === 'sem token da Conversions API',
  JSON.stringify(p1)
);

// Reenvio do mesmo pagamento → NÃO duplica o Purchase
await maybeSendPurchase(db, order1);
check('reenvio do mesmo pagamento: ainda 1 Purchase', (await purchaseCount()) === 1);

const [order2] = await db
  .insert(schema.orders)
  .values({
    externalId: 'pay-test-2',
    status: 'aprovada',
    product: '60 Projetos Galinheiro e Viveiro',
    paymentType: 'cartao',
    amountCents: 2700,
    gatewayFeeCents: 135,
    email: 'teste2@exemplo.com',
    date: new Date()
  })
  .returning();
await maybeSendPurchase(db, order2);
check('segundo pedido aprovado: 2 Purchases no funil', (await purchaseCount()) === 2);

// Sem pixel configurado → registra como erro com motivo
await db.delete(schema.pixels);
const [order3] = await db
  .insert(schema.orders)
  .values({
    externalId: 'pay-test-3',
    status: 'aprovada',
    product: '60 Projetos Galinheiro e Viveiro',
    paymentType: 'pix',
    amountCents: 2700,
    gatewayFeeCents: 40,
    email: 'teste3@exemplo.com',
    date: new Date()
  })
  .returning();
await maybeSendPurchase(db, order3);
const [p3] = await db
  .select()
  .from(schema.pixelEvents)
  .where(eq(schema.pixelEvents.externalId, 'pay-test-3'));
check(
  'sem pixel: Purchase registrado como erro "sem pixel configurado"',
  !!p3 && p3.status === 'erro' && p3.detail === 'sem pixel configurado',
  JSON.stringify(p3)
);
check('funil Purchase = 3 (igual às aprovadas)', (await purchaseCount()) === 3);

console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} TESTE(S) FALHARAM`);
process.exit(failures === 0 ? 0 : 1);

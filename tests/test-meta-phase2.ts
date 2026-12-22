// Teste da Fase 2: tela Meta (agregação gasto+receita, IC/CPI/CPV, vendas não
// trackeadas) e Resumo (funil Meta com Vendas Inic. > ICs, vendas por hora,
// reembolso/chargeback, pendentes). Banco em memória (pg-mem), sem Meta real.
// Uso: npm run test:phase2
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'admin123';

const { getDb } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { eq, sql } = await import('drizzle-orm');
const metrics = await import('../server/lib/metrics.js');
const { handleDashboardApi } = await import('../server/routes.js');

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

const db = await getDb();

interface Captured {
  status: number;
  headers: Record<string, string | string[]>;
  json: any;
}
function makeRes(): { res: any; cap: Captured } {
  const cap: Captured = { status: 200, headers: {}, json: null };
  const res: any = {
    status(code: number) {
      cap.status = code;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      cap.headers[name] = value;
    },
    json(data: unknown) {
      cap.json = data;
    },
    end() {}
  };
  return { res, cap };
}
async function callApi(method: string, url: string, body?: unknown, cookie?: string): Promise<Captured> {
  const { res, cap } = makeRes();
  const req: any = { method, headers: { host: 'localhost:3000', cookie: cookie ?? '' }, url, body };
  await handleDashboardApi(req, res);
  return cap;
}

const loginCap = await callApi('POST', '/api/auth/login', {
  email: 'mulder.ia23@gmail.com',
  password: 'admin123'
});
const session = String(loginCap.headers['Set-Cookie'] ?? '').split(';')[0];
check('login local OK', loginCap.status === 200 && !!session.startsWith('va_session='));

// ---------------------------------------------------------- fixtures
// Campanhas: galinheiro (gasto 17000, 8500 impr, 170 cliques, 17 ICs) e
// salmos (gasto 5000, 2500 impr, 50 cliques, 5 ICs), 2 dias, nível campanha.
const day = (d: string) => new Date(`${d}T00:00:00-03:00`);
// Chavinha ligada na Conta A (sem conta ligada, nada aparece — regra 17/12).
await db.insert(schema.adAccounts).values([
  { platform: 'meta', name: 'Conta A', accountId: 'act_111', status: 'conectada', source: 'meta', enabled: true, metaStatus: 'Ativa' }
] as any);
await db.insert(schema.campaignMetrics).values([
  { platform: 'meta', level: 'campaign', accountName: 'Conta A', campaignName: 'galinheiro', date: day('2026-12-07'), status: 'ativo', spendCents: 8000, budgetCents: 5000, impressions: 4000, clicks: 80, initiateCheckout: 0 },
  { platform: 'meta', level: 'campaign', accountName: 'Conta A', campaignName: 'galinheiro', date: day('2026-12-08'), status: 'ativo', spendCents: 9000, budgetCents: 5000, impressions: 4500, clicks: 90, initiateCheckout: 0 },
  { platform: 'meta', level: 'campaign', accountName: 'Conta A', campaignName: 'salmos', date: day('2026-12-07'), status: 'pausado', spendCents: 2000, budgetCents: 20000, impressions: 1000, clicks: 20, initiateCheckout: 0 },
  { platform: 'meta', level: 'campaign', accountName: 'Conta A', campaignName: 'salmos', date: day('2026-12-08'), status: 'pausado', spendCents: 3000, budgetCents: 20000, impressions: 1500, clicks: 30, initiateCheckout: 0 },
  { platform: 'meta', level: 'account', accountName: 'Conta A', campaignName: '', date: day('2026-12-07'), status: 'ativo', spendCents: 10000, budgetCents: 0, impressions: 5000, clicks: 100, initiateCheckout: 0 },
  { platform: 'meta', level: 'account', accountName: 'Conta A', campaignName: '', date: day('2026-12-08'), status: 'ativo', spendCents: 12000, budgetCents: 0, impressions: 6000, clicks: 120, initiateCheckout: 0 }
]);

// Pedidos: 3 galinheiro aprovados + 1 salmos aprovado + 2 aprovados SEM utm +
// 1 pendente + 1 reembolsado + 1 chargeback = 9 criados, 6 aprovados.
// Todos Pix R$ 27 (taxa gateway R$ 0,40 → bruto R$ 26,60).
const orderDate = new Date('2026-12-07T12:00:00-03:00');
const mkOrder = (over: Record<string, unknown>) => ({
  externalId: `pay-${Math.random().toString(36).slice(2, 8)}`,
  status: 'aprovada',
  product: '60 Projetos Galinheiro e Viveiro',
  paymentType: 'pix',
  amountCents: 2700,
  gatewayFeeCents: 40,
  partnerFeeCents: 0,
  email: 't@exemplo.com',
  date: orderDate,
  createdAt: new Date('2026-12-07T10:00:00-03:00'),
  utmSource: 'facebook',
  utmMedium: 'cpc',
  utmCampaign: 'galinheiro',
  ...over
});
await db.insert(schema.orders).values([
  mkOrder({ externalId: 'pay-g1' }),
  mkOrder({ externalId: 'pay-g2', createdAt: new Date('2026-12-07T10:30:00-03:00') }),
  mkOrder({ externalId: 'pay-g3', createdAt: new Date('2026-12-07T14:00:00-03:00') }),
  mkOrder({ externalId: 'pay-s1', product: 'Mapa Visual dos Salmos', utmCampaign: 'salmos', createdAt: new Date('2026-12-07T14:15:00-03:00') }),
  mkOrder({ externalId: 'pay-u1', utmCampaign: '', utmSource: '', utmMedium: '', createdAt: new Date('2026-12-07T22:00:00-03:00') }),
  mkOrder({ externalId: 'pay-u2', utmCampaign: '', utmSource: '', utmMedium: '', createdAt: new Date('2026-12-08T10:00:00-03:00') }),
  mkOrder({ externalId: 'pay-p1', status: 'pendente', createdAt: new Date('2026-12-07T11:00:00-03:00') }),
  mkOrder({ externalId: 'pay-r1', status: 'reembolsada', createdAt: new Date('2026-12-07T12:00:00-03:00') }),
  mkOrder({ externalId: 'pay-c1', status: 'chargeback', createdAt: new Date('2026-12-07T13:00:00-03:00') })
]);

// Eventos do pixel: 100 PageView, 80 ViewContent, 22 IC (17 galinheiro +
// 5 salmos, fonte única do IC na Meta), 4 Purchase, 0 AddToCart.
// (A página não tem carrinho — o funil NÃO pode zerar IC/Purchase por isso.)
async function addEvents(name: string, n: number, utmCampaign = '', externalIds: string[] = []) {
  for (let i = 0; i < n; i++) {
    await db.insert(schema.pixelEvents).values({
      eventName: name,
      occurredAt: new Date('2026-12-07T12:00:00-03:00'),
      status: 'ok',
      detail: 'teste fase 2',
      utmCampaign,
      externalId: externalIds[i] ?? null
    });
  }
}
await addEvents('PageView', 100);
await addEvents('ViewContent', 80);
await addEvents('InitiateCheckout', 17, 'galinheiro');
await addEvents('InitiateCheckout', 5, 'salmos');
await addEvents('Purchase', 3, 'galinheiro', ['pay-g1', 'pay-g2', 'pay-g3']);
await addEvents('Purchase', 1, 'salmos', ['pay-s1']);

// ---------------------------------------------------------- unidade
check('cpvCents: 17000/100 = 170; sem PageView = null', metrics.cpvCents(17000, 100) === 170 && metrics.cpvCents(100, 0) === null);
const mf = metrics.metaFunnel({ clicks: 220, pageView: 100, initiateCheckout: 5, ordersCreated: 9, ordersApproved: 6 });
check(
  'metaFunnel: Vendas Inic. (9) > ICs (5) NÃO é travado; % sobre cliques',
  mf.ordersCreated === 9 && mf.initiateCheckout === 5 && Math.abs((mf.pctOrdersCreated ?? 0) - (9 / 220) * 100) < 0.01,
  JSON.stringify(mf)
);
const hours = metrics.hourDistribution([
  new Date('2026-12-07T10:00:00-03:00'),
  new Date('2026-12-07T10:30:00-03:00'),
  new Date('2026-12-07T14:00:00-03:00')
]);
check('hourDistribution: 2 às 10h, 1 às 14h, resto 0', hours[10] === 2 && hours[14] === 1 && hours[0] === 0 && hours.length === 24);

// ---------------------------------------------------------- /api/platform (Meta)
const plat = await callApi(
  'GET',
  '/api/platform?platform=meta&level=campaign&from=2026-12-07&to=2026-12-08',
  undefined,
  session
);
check('platform Meta 200', plat.status === 200, `status=${plat.status}`);
const gal = plat.json?.rows?.find((r: any) => r.campaignName === 'galinheiro');
const sal = plat.json?.rows?.find((r: any) => r.campaignName === 'salmos');
check(
  'galinheiro agrega gasto (17000) + receita (3×2660=7980) + IC (17)',
  !!gal && gal.spendCents === 17000 && gal.grossCents === 7980 && gal.initiateCheckout === 17 && gal.salesApproved === 3,
  JSON.stringify(gal)
);
check(
  'galinheiro: CPI 1000 (17000/17), CPC 100 (17000/170), CPM 2000, CTR 2%',
  !!gal && gal.cpiCents === 1000 && gal.cpcCents === 100 && gal.cpmCents === 2000 && Math.abs((gal.ctrPct ?? 0) - 2) < 0.01,
  JSON.stringify(gal)
);
check(
  'galinheiro: ROAS 7980/17000, lucro = líquido − gasto',
  !!gal && Math.abs((gal.roas ?? 0) - 7980 / 17000) < 0.001 && gal.profitCents === 6960 - 17000,
  `roas=${gal?.roas} profit=${gal?.profitCents}`
);
check(
  'salmos agrega: gasto 5000, bruto 2660, IC 5, pausado',
  !!sal && sal.spendCents === 5000 && sal.grossCents === 2660 && sal.initiateCheckout === 5 && sal.status === 'pausado',
  JSON.stringify(sal)
);
check('vendas não trackeadas: 2 aprovadas sem utm_campaign', plat.json?.untrackedSales === 2, `untracked=${plat.json?.untrackedSales}`);
check('PageViews do período: 100 (para o CPV)', plat.json?.pageViews === 100, `pageViews=${plat.json?.pageViews}`);
check(
  'mapa campanha→produto',
  plat.json?.campaignProducts?.galinheiro === '60 Projetos Galinheiro e Viveiro' &&
    plat.json?.campaignProducts?.salmos === 'Mapa Visual dos Salmos',
  JSON.stringify(plat.json?.campaignProducts)
);

// ---------------------------------------------------------- /api/summary
const sum = await callApi('GET', '/api/summary?from=2026-12-07&to=2026-12-08', undefined, session);
check('summary 200', sum.status === 200, `status=${sum.status}`);
check(
  'funil do pixel NÃO trava: Purchase 4 mesmo com AddToCart 0',
  sum.json?.funnel?.purchase === 4 && sum.json?.funnel?.initiateCheckout === 22 && sum.json?.funnel?.pageView === 100,
  JSON.stringify(sum.json?.funnel)
);
check(
  'funil Meta: cliques 220 → PV 100 → IC 22 → Inic. 9 → Apr. 6',
  sum.json?.metaFunnel?.clicks === 220 &&
    sum.json?.metaFunnel?.pageView === 100 &&
    sum.json?.metaFunnel?.initiateCheckout === 22 &&
    sum.json?.metaFunnel?.ordersCreated === 9 &&
    sum.json?.metaFunnel?.ordersApproved === 6,
  JSON.stringify(sum.json?.metaFunnel)
);
check(
  'reembolso 1/9 e chargeback 1/9',
  Math.abs((sum.json?.refundPct ?? 0) - (1 / 9) * 100) < 0.01 &&
    Math.abs((sum.json?.chargebackPct ?? 0) - (1 / 9) * 100) < 0.01,
  `refund=${sum.json?.refundPct} cb=${sum.json?.chargebackPct}`
);
check('vendas pendentes: 1 pedido × R$ 26,60 = 2660', sum.json?.pendingCents === 2660, `pending=${sum.json?.pendingCents}`);
check(
  'taxas sem imposto: método 240; bruto − taxas − custo = líquido',
  sum.json?.methodFeesCents === 240 &&
    sum.json?.salesTaxCents === 0 &&
    sum.json?.feesCents === 240 &&
    sum.json?.summary?.grossCents - sum.json?.feesCents - sum.json?.productCostsCents ===
      sum.json?.summary?.netCents,
  `fees=${sum.json?.feesCents} metodo=${sum.json?.methodFeesCents} imposto=${sum.json?.salesTaxCents} bruto=${sum.json?.summary?.grossCents} liquido=${sum.json?.summary?.netCents}`
);
check('sem imposto no painel: salesTax/metaAdsTax zerados', sum.json?.metaAdsTaxCents === 0 && sum.json?.salesTaxCents === 0);
const byHour = sum.json?.salesByHour ?? [];
check(
  'vendas por hora: 10h=3, 14h=2, 22h=1, total 6 aprovadas',
  byHour[10] === 3 && byHour[14] === 2 && byHour[22] === 1 && byHour.reduce((a: number, b: number) => a + b, 0) === 6,
  JSON.stringify(byHour)
);
const byProd = sum.json?.byProduct ?? [];
const galProd = byProd.find((r: any) => r.name === '60 Projetos Galinheiro e Viveiro');
check('vendas por produto: galinheiro 5 aprovadas', !!galProd && galProd.sales === 5, JSON.stringify(byProd));

console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} TESTE(S) FALHARAM`);
process.exit(failures === 0 ? 0 : 1);

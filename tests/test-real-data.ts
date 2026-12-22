// Regressões da varredura 22/12/2026: só dado real, IC com fonte/escopo
// únicos (Resumo = Eventos = Meta), limpeza de teste/demo, coletor sem
// robô/teste e CAPI sem payload que derruba com HTTP 400.
// Uso: npm run test:real
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'teste-local';

const { getDb, cleanupTestData } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { handleDashboardApi } = await import('../server/routes.js');
const { isTestOrder, isTestEvent, isBotUserAgent, dedupeEvents, isRealEvent, nextOrderStatus } = await import('../server/lib/realData.js');
const { sendPurchaseToMeta, validFbc, validFbp, phoneForHash } = await import('../server/lib/capi.js');
const collect = (await import('../api/events/collect.js')).default;
const wiapy = (await import('../api/webhooks/wiapy.js')).default;

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

const db = await getDb();
function makeRes() {
  const cap: any = { status: 200, headers: {}, json: null, text: '' };
  const res: any = {
    status(c: number) { cap.status = c; return res; },
    setHeader(n: string, v: unknown) { cap.headers[n] = v; },
    json(d: unknown) { cap.json = d; },
    end(d?: string) { cap.text = d ?? ''; }
  };
  return { res, cap };
}
async function call(method: string, url: string, body?: unknown, cookie = '') {
  const { res, cap } = makeRes();
  await handleDashboardApi({ method, headers: { host: 'localhost', cookie }, url, body } as any, res);
  return cap;
}
const login = await call('POST', '/api/auth/login', {
  email: process.env.ADMIN_EMAIL,
  password: process.env.DASHBOARD_PASSWORD
});
const cookie = String(login.headers['Set-Cookie'] ?? '').split(';')[0];
check('login local OK', login.status === 200 && cookie.startsWith('va_session='));

// ---------------------------------------------------------- classificação
check('Wiapy teste é teste', isTestOrder({ email: 'teste+wiapy@venda-ativa.com', product: 'Produto de Teste Wiapy' }));
check('DEMO Hotmart é teste', isTestOrder({ externalId: 'TESTE-INTEGRACAO-PT', email: 'teste@teste.venda-ativa' }));
check('João Silva nº1 é teste', isTestOrder({ email: 'joao.silva@exemplo.com', externalId: '1' }));
check('venda real não é teste', !isTestOrder({ email: 'cliente@gmail.com', product: 'Kit do Anfitrião 5 Estrelas', utmSource: 'FB' }));
check('evento utm_source=teste é teste', isTestEvent({ utmSource: 'teste', url: 'https://x.pt/?utm_source=teste' }));
check('evento real não é teste', !isTestEvent({ utmSource: 'ig', url: 'https://x.it/' }));
check('robô/preview detectado', isBotUserAgent('facebookexternalhit/1.1') && isBotUserAgent('Mozilla HeadlessChrome'));
check('status nunca regride: aprovada→pendente fica aprovada', nextOrderStatus('aprovada', 'pendente') === 'aprovada');
check('status avança: pendente→aprovada, aprovada→reembolsada', nextOrderStatus('pendente', 'aprovada') === 'aprovada' && nextOrderStatus('aprovada', 'reembolsada') === 'reembolsada');
check('navegador real não é robô', !isBotUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari'));

// ---------------------------------------------------------- CAPI
check('fbc válido aceito, inválido omitido', validFbc('fb.1.1700000000.AbC') === 'fb.1.1700000000.AbC' && validFbc('lixo') === undefined);
check('fbp válido aceito, inválido omitido', validFbp('fb.1.1700000000.123456') !== undefined && validFbp('fb.1.abc') === undefined);
check('telefone BR ganha código do país', phoneForHash('(11) 98765-4321') === '5511987654321');
check('telefone curto omitido', phoneForHash('1234') === undefined);
check('telefone PT ganha 351', phoneForHash('912 345 678', 'PT') === '351912345678');
check('telefone IT ganha 39 (não 55)', phoneForHash('333 1234567', 'IT') === '393331234567');
check('celular IT sem país é omitido, não vira BR', phoneForHash('3331234567') === undefined);
check('BR com zero inicial normaliza', phoneForHash('011987654321', 'BR') === '5511987654321');
check('WhatsApp in-app de visitante real não é robô', !isBotUserAgent('Mozilla/5.0 (Linux; Android 13) AppleWebKit Chrome Mobile Safari WhatsApp/2.23'));
check('preview do WhatsApp é robô', isBotUserAgent('WhatsApp/2.23.20.0 A'));
{
  const originalFetch = globalThis.fetch;
  let sentBody: any = null;
  globalThis.fetch = (async (_url: string, init: any) => {
    sentBody = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => ({ events_received: 1 }) } as any;
  }) as any;
  const r = await sendPurchaseToMeta({
    eventName: 'InitiateCheckout', pixelId: '123', accessToken: 'tok', eventId: 'e1',
    fbc: 'invalido', fbp: 'fb.1.1700000000.999', ip: '1.2.3.4', userAgent: 'UA',
    eventSourceUrl: 'https://loja.exemplo.com/'
  });
  globalThis.fetch = originalFetch;
  check('CAPI IC sem valor: sem custom_data currency órfão', r.sent && sentBody?.data?.[0]?.custom_data === undefined, JSON.stringify(sentBody?.data?.[0]));
  check('CAPI omite fbc inválido e mantém fbp válido', sentBody?.data?.[0]?.user_data?.fbc === undefined && !!sentBody?.data?.[0]?.user_data?.fbp);
}
{
  // PageView/ViewContent sem valor (erro 22/12 13:05: "(#100) The
  // parameter value[0][value] is required"): nenhum custom_data pode ir.
  const originalFetch = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (_url: string, init: any) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ events_received: 1 }) } as any;
  }) as any;
  for (const [eventName, valueBrl] of [['PageView', undefined], ['ViewContent', 0], ['ViewContent', Number.NaN]] as const) {
    await sendPurchaseToMeta({
      eventName, pixelId: '123', accessToken: 'tok', eventId: `e-${eventName}`,
      ip: '1.2.3.4', userAgent: 'UA', eventSourceUrl: 'https://loja.exemplo.com/',
      valueBrl, currency: 'BRL', contentName: 'Kit', numItems: 1
    });
  }
  globalThis.fetch = originalFetch;
  check('CAPI PageView/ViewContent sem valor: sem custom_data (sem value vazio)',
    bodies.length === 3 && bodies.every((b) => b?.data?.[0]?.custom_data === undefined),
    JSON.stringify(bodies.map((b) => b?.data?.[0])));
}
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    ({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: 'Invalid parameter', code: 100, error_subcode: 2804008, fbtrace_id: 'abc123' } })
    }) as any) as any;
  const r = await sendPurchaseToMeta({
    eventName: 'PageView', pixelId: '123', accessToken: 'tok', eventId: 'e2', ip: '1.2.3.4', userAgent: 'UA'
  });
  globalThis.fetch = originalFetch;
  check('CAPI erro guarda causa da Meta', !r.sent && r.reason.includes('Invalid parameter') && r.reason.includes('2804008') && r.reason.includes('abc123'), r.reason);
}

// ---------------------------------------------------------- fixtures reais
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const now = new Date();
await db.insert(schema.adAccounts).values({
  platform: 'meta', name: 'BM2[AD2]', accountId: 'act_1', status: 'conectada',
  source: 'meta', enabled: true, metaStatus: 'Ativa'
} as any);
await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'campaign', accountName: 'BM2[AD2]', campaignName: 'Kit PT',
  metaId: '111', metaAccountId: 'act_1', date: now, status: 'ativo',
  spendCents: 380, budgetCents: 0, impressions: 7, clicks: 0, initiateCheckout: 0
} as any);
// 3 vendas reais do Kit (valores reais 18-19/12: pago 2700 x3,
// gateway 200/200/284, Pix/Pix/cartão -> bruto 7416, líquido 6776)
const realOrders = [
  { externalId: 'real-1', amountCents: 2700, gatewayFeeCents: 200, paymentType: 'pix' },
  { externalId: 'real-2', amountCents: 2700, gatewayFeeCents: 200, paymentType: 'pix' },
  { externalId: 'real-3', amountCents: 2700, gatewayFeeCents: 284, paymentType: 'cartao' }
];
for (const o of realOrders) {
  await db.insert(schema.orders).values({
    ...o, status: 'aprovada', product: 'Kit do Anfitrião 5 Estrelas',
    partnerFeeCents: 0, email: 'cliente@gmail.com', customerName: 'Cliente Real', date: now,
    utmSource: 'FB', utmMedium: 'Conjunto', utmCampaign: 'Kit PT', utmContent: 'IMG3'
  } as any);
}
// 4 testes que sujavam o painel (inseridos direto, como estavam no banco)
for (const testOrder of [
  { externalId: '8f7eaf7c-5d31-4d63-91c0-efb3e4f9d1a2', status: 'aprovada', product: 'Produto de Teste Wiapy', paymentType: 'pix', amountCents: 11303, gatewayFeeCents: 0, partnerFeeCents: 0, email: 'teste+wiapy@venda-ativa.com', customerName: 'Wiapy', date: now, isDemo: false },
  { externalId: '7c2e9a14-9b8f-4e6d-a1c2-3d4e5f6a7b8c', status: 'pendente', product: 'Produto de Teste Wiapy', paymentType: 'pix', amountCents: 11303, gatewayFeeCents: 0, partnerFeeCents: 0, email: 'teste+wiapy@venda-ativa.com', customerName: 'Wiapy', date: now, isDemo: false },
  { externalId: 'TESTE-INTEGRACAO-PT', status: 'aprovada', product: 'Kit Canva Editável', paymentType: 'mbway', amountCents: 5763, gatewayFeeCents: 0, partnerFeeCents: 0, email: 'teste@teste.venda-ativa', customerName: 'Cliente Demonstração', date: now, isDemo: true },
  { externalId: '1', status: 'aprovada', product: '60 Projetos Galinheiro e Viveiro', paymentType: 'pix', amountCents: 2660, gatewayFeeCents: 0, partnerFeeCents: 0, email: 'joao.silva@exemplo.com', customerName: 'João Silva', date: now, isDemo: false }
] as any[]) {
  await db.insert(schema.orders).values(testOrder);
}
// Eventos: 2 IC reais (1 campanha, 1 sem UTM), 1 IC de teste, Purchase do teste
for (const evRow of [
  { eventName: 'InitiateCheckout', occurredAt: now, status: 'erro', detail: 'CAPI: Meta respondeu HTTP 400', url: 'https://loja.pt/', utmSource: 'ig', utmCampaign: 'Kit PT', utmContent: 'IMG3' },
  { eventName: 'InitiateCheckout', occurredAt: now, status: 'ok', detail: 'pagina de vendas', url: 'https://loja.pt/', utmSource: '', utmCampaign: '' },
  { eventName: 'InitiateCheckout', occurredAt: now, status: 'erro', detail: 'teste', url: 'https://loja.pt/?utm_source=teste', utmSource: 'teste', utmCampaign: 'kit-pt-caixa-magica' },
  { eventName: 'Purchase', occurredAt: now, status: 'ok', detail: 'Conversions API', externalId: '8f7eaf7c-5d31-4d63-91c0-efb3e4f9d1a2' },
  { eventName: 'PageView', occurredAt: now, status: 'ok', detail: 'pagina de vendas', url: 'https://loja.pt/', utmCampaign: 'Kit PT' }
] as any[]) {
  await db.insert(schema.pixelEvents).values(evRow);
}
await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'campaign', accountName: 'Conta Demo', campaignName: 'demo',
  date: now, status: 'ativo', spendCents: 9999, impressions: 1, clicks: 1, initiateCheckout: 9, isDemo: true
} as any);
await db.insert(schema.expenses).values({ name: 'Despesa demo', amountCents: 4990, date: now, isDemo: true } as any);
await db.insert(schema.adAccounts).values({
  platform: 'meta', name: 'Conta Demo', accountId: 'act_demo', status: 'conectada',
  source: 'meta', enabled: true, metaStatus: 'Ativa'
} as any);

// Antes da limpeza, as telas já não contam teste (defesa na leitura)
const sumBefore = await call('GET', `/api/summary?from=${today}&to=${today}`, undefined, cookie);
check('Resumo antes da limpeza: aprovadas 3, bruto 7416', sumBefore.json?.summary?.salesApproved === 3 && sumBefore.json?.summary?.grossCents === 7416, JSON.stringify(sumBefore.json?.summary));
check('Resumo IC = 2 (teste fora)', sumBefore.json?.funnel?.initiateCheckout === 2, JSON.stringify(sumBefore.json?.funnel));

// Limpeza idempotente
const removed = await cleanupTestData(db);
check('limpeza remove 4 pedidos de teste', removed.orders === 4, JSON.stringify(removed));
check('limpeza remove IC de teste + Purchase de teste', removed.pixelEvents === 2, JSON.stringify(removed));
check('limpeza remove métrica/despesa/conta demo', removed.campaignMetrics === 1 && removed.expenses === 1 && removed.adAccounts === 1, JSON.stringify(removed));
const removed2 = await cleanupTestData(db);
check('limpeza idempotente (2ª vez remove 0)', Object.values(removed2).every((n) => n === 0), JSON.stringify(removed2));
const ordersLeft = await db.select().from(schema.orders);
check('sobram só as 3 vendas reais', ordersLeft.length === 3 && ordersLeft.every((o: any) => String(o.externalId).startsWith('real-')));

// Reconciliação Resumo × Eventos × Meta × Pedidos no mesmo período
const sum = await call('GET', `/api/summary?from=${today}&to=${today}`, undefined, cookie);
const ev = await call('GET', `/api/events?from=${today}&to=${today}&type=InitiateCheckout&limit=50&offset=0`, undefined, cookie);
const plat = await call('GET', `/api/platform?platform=meta&level=campaign&from=${today}&to=${today}`, undefined, cookie);
const ped = await call('GET', `/api/orders?from=${today}&to=${today}`, undefined, cookie);
const platIc = (plat.json?.rows ?? []).reduce((s: number, r: any) => s + r.initiateCheckout, 0);
const platSales = (plat.json?.rows ?? []).reduce((s: number, r: any) => s + r.salesApproved, 0);
check('IC coexiste: Resumo = Eventos contador = Eventos lista = Meta linhas',
  sum.json?.funnel?.initiateCheckout === 2 && ev.json?.funnel?.initiateCheckout === 2 &&
  ev.json?.filteredTotal === 2 && ev.json?.events?.length === 2 && platIc === 2,
  `resumo=${sum.json?.funnel?.initiateCheckout} eventos=${ev.json?.funnel?.initiateCheckout}/${ev.json?.filteredTotal} meta=${platIc}`);
check('vendas coexistem: Resumo = Meta linhas = Pedidos',
  sum.json?.summary?.salesApproved === 3 && platSales === 3 && ped.json?.total === 3,
  `resumo=${sum.json?.summary?.salesApproved} meta=${platSales} pedidos=${ped.json?.total}`);
check('Pedidos bruto aprovadas = 7416', ped.json.orders.filter((o: any) => o.status === 'aprovada').reduce((s: number, o: any) => s + o.grossCents, 0) === 7416);
check('pendentes zeradas (fake pendente fora)', sum.json?.pendingCents === 0 && sum.json?.summary?.salesPending === 0);
check('gasto só da conta real (demo fora)', sum.json?.summary?.spendCents === 380, `spend=${sum.json?.summary?.spendCents}`);

// Histórico inflado: duplicata 30min, robô antigo e Purchase órfão fora
{
  const t0 = new Date(now.getTime() - 10 * 60 * 1000);
  const dup = dedupeEvents([
    { eventName: 'InitiateCheckout', occurredAt: t0, visitorId: 'v1', eventId: 'a', pixelRefId: 1 },
    { eventName: 'InitiateCheckout', occurredAt: new Date(t0.getTime() + 5 * 60 * 1000), visitorId: 'v1', eventId: 'b', pixelRefId: 1 },
    { eventName: 'InitiateCheckout', occurredAt: new Date(t0.getTime() + 40 * 60 * 1000), visitorId: 'v1', eventId: 'c', pixelRefId: 1 },
    { eventName: 'InitiateCheckout', occurredAt: t0, visitorId: 'v2', eventId: 'a', pixelRefId: 1 }
  ] as any);
  check('dedup leitura: mesmo visitante 30min conta 1x, depois conta de novo, eventId repetido fora', dup.length === 2, `n=${dup.length}`);
  check('robô histórico não é evento real na leitura', !isRealEvent({ utmSource: 'ig', userAgent: 'facebookexternalhit/1.1' }));
  for (const evRow of [
    { eventName: 'InitiateCheckout', occurredAt: t0, status: 'ok', detail: 'pagina de vendas', url: 'https://loja.pt/', utmCampaign: 'Kit PT', utmContent: 'IMG3', visitorId: 'hist-1', eventId: 'hist-a' },
    { eventName: 'InitiateCheckout', occurredAt: new Date(t0.getTime() + 3 * 60 * 1000), status: 'ok', detail: 'pagina de vendas', url: 'https://loja.pt/', utmCampaign: 'Kit PT', utmContent: 'IMG3', visitorId: 'hist-1', eventId: 'hist-b' },
    { eventName: 'InitiateCheckout', occurredAt: t0, status: 'ok', detail: 'pagina de vendas', url: 'https://loja.pt/', utmCampaign: 'Kit PT', visitorId: 'bot-hist', userAgent: 'facebookexternalhit/1.1' },
    { eventName: 'Purchase', occurredAt: now, status: 'ok', detail: 'Conversions API', externalId: 'pagamento-sem-pedido', utmCampaign: 'Kit PT' }
  ] as any[]) {
    await db.insert(schema.pixelEvents).values(evRow);
  }
  const sumHist = await call('GET', `/api/summary?from=${today}&to=${today}`, undefined, cookie);
  check('IC histórico: duplicata+robô fora, IC real do visitante entra 1x (2→3)',
    sumHist.json?.funnel?.initiateCheckout === 3, JSON.stringify(sumHist.json?.funnel));
  check('Purchase órfão sem pedido aprovado não conta', sumHist.json?.funnel?.purchase === 0, JSON.stringify(sumHist.json?.funnel));
}

// Webhook Wiapy de teste não registra
{
  const { res, cap } = makeRes();
  await wiapy({
    method: 'POST', headers: {},
    body: {
      payment: { id: 'pag-teste-novo', status: 'paid', amount: 113.03, method: 'pix' },
      customer: { email: 'teste+wiapy@venda-ativa.com', name: 'Wiapy' },
      products: [{ title: 'Produto de Teste Wiapy' }],
      tracking: {}
    }
  } as any, res);
  const after = await db.select().from(schema.orders);
  check('webhook Wiapy de teste não registra pedido', cap.json?.test === true && after.length === 3, JSON.stringify(cap.json));
}

// Coletor: robô e teste ignorados; dedup por impressão (visitorId novo)
async function collectCall(body: unknown, ua: string, ip = '9.9.9.9') {
  const { res, cap } = makeRes();
  await collect({ method: 'POST', headers: { 'user-agent': ua, 'x-forwarded-for': ip }, body } as any, res);
  return cap;
}
const pixels = await db.select().from(schema.pixels);
const publicId = pixels[0]?.publicId ?? '';
const bot = await collectCall(
  { event: 'InitiateCheckout', pixelId: publicId, visitorId: 'bot1', url: 'https://loja.pt/', utms: { utm_campaign: 'Kit PT' } },
  'facebookexternalhit/1.1'
);
check('coletor ignora robô/preview', bot.json?.ignored === 'robô/preview', JSON.stringify(bot.json));
const tst = await collectCall(
  { event: 'InitiateCheckout', pixelId: publicId, visitorId: 't1', url: 'https://loja.pt/?utm_source=teste', utms: { utm_source: 'teste', utm_campaign: 'x' } },
  'Mozilla/5.0 (iPhone) Safari'
);
check('coletor ignora tráfego de teste', tst.json?.ignored === 'tráfego de teste', JSON.stringify(tst.json));
const uaReal = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Safari';
const ic1 = await collectCall(
  { event: 'InitiateCheckout', pixelId: publicId, visitorId: 'v-novo-1', url: 'https://loja.pt/', utms: { utm_campaign: 'Kit PT', utm_content: 'IMG3' } },
  uaReal
);
const ic2 = await collectCall(
  { event: 'InitiateCheckout', pixelId: publicId, visitorId: 'v-novo-2', url: 'https://loja.pt/', utms: { utm_campaign: 'Kit PT', utm_content: 'IMG3' } },
  uaReal
);
check('coletor IC real entra 1x; visitorId novo no mesmo aparelho deduplica',
  ic1.json?.ok === true && !ic1.json?.deduped && ic2.json?.deduped === true,
  `${JSON.stringify(ic1.json)} ${JSON.stringify(ic2.json)}`);

// Nível Contas com IC/venda sem UTM: linha "sem UTM" fecha a soma
{
  const acct = await call('GET', `/api/platform?platform=meta&level=account&from=${today}&to=${today}`, undefined, cookie);
  const rows = acct.json?.rows ?? [];
  const icSum = rows.reduce((sum: number, r: any) => sum + r.initiateCheckout, 0);
  const salesSum = rows.reduce((sum: number, r: any) => sum + r.salesApproved, 0);
  check('Contas: soma IC = funil e soma vendas = aprovadas (sem UTM incluído)',
    icSum === acct.json?.funnelInitiateCheckout && salesSum === 3,
    `ic=${icSum}/${acct.json?.funnelInitiateCheckout} vendas=${salesSum} linhas=${rows.map((r: any) => r.accountName).join(',')}`);
  check('Pedidos totais do servidor: bruto 7416, líquido 6776, pendentes 0',
    ped.json?.totals?.grossCents === 7416 && ped.json?.totals?.netCents === 6776 && ped.json?.totals?.pendingCents === 0,
    JSON.stringify(ped.json?.totals));
  // Reconciliação da tela (valores reais): bruto 7416 - taxas 640
  // (pagamento 195 + imposto s/ vendas 445) - custo 0 = líquido 6776.
  const sum = await call('GET', `/api/summary?from=${today}&to=${today}`, undefined, cookie);
  check('Taxas fecham: pagamento 195 + imposto 445 = 640; bruto-taxas-custo=líquido',
    sum.json?.methodFeesCents === 195 && sum.json?.salesTaxCents === 445 &&
    sum.json?.feesCents === 640 && sum.json?.gatewayFeesCents === 684 &&
    sum.json?.summary?.grossCents === 7416 && sum.json?.summary?.netCents === 6776 &&
    sum.json.summary.grossCents - sum.json.feesCents - sum.json.productCostsCents === sum.json.summary.netCents,
    JSON.stringify({ fees: sum.json?.feesCents, metodo: sum.json?.methodFeesCents, imposto: sum.json?.salesTaxCents, gateway: sum.json?.gatewayFeesCents, bruto: sum.json?.summary?.grossCents, liquido: sum.json?.summary?.netCents }));
}

console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
process.exit(failures ? 1 : 0);

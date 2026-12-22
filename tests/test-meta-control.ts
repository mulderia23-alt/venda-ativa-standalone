// Teste da Fase 2 — controle real na Meta (pausar/ativar/orçamento),
// sync automático (cron + auto ao abrir) e log de ações.
// Banco em memória (pg-mem) e Graph API mockada via fetch global.
// Uso: npm run test:control
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'senha-teste-local';
process.env.META_APP_ID = 'APP_ID_FAKE_SOMENTE_PARA_TESTE';
process.env.META_APP_SECRET = 'APP_SECRET_FAKE_SOMENTE_PARA_TESTE';
delete process.env.CRON_SECRET;

const { getDb } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { eq } = await import('drizzle-orm');
const metaAds = await import('../server/lib/metaAds.js');
const { handleDashboardApi } = await import('../server/routes.js');

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

const db = await getDb();

// ---------------------------------------------------------- mock da Graph
// Estado "na Meta" dos objetos; o POST altera e o GET relê (confirmação).
const metaObjects: Record<string, any> = {
  '9001': { id: '9001', name: 'conjunto-trauma', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '3000' },
  '9002': { id: '9002', name: 'campanha-cbo', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '5000' },
  // Anúncio NÃO tem daily_budget na Graph (bug 20/12, criativo IMG2).
  '9003': { id: '9003', name: 'IMG2', status: 'ACTIVE', effective_status: 'ACTIVE', _isAd: true },
  '9004': { id: '9004', name: 'campanha-vitalicia', status: 'ACTIVE', effective_status: 'ACTIVE', lifetime_budget: '20000' },
  '9005': { id: '9005', name: 'campanha-abo-sem-orcamento', status: 'ACTIVE', effective_status: 'ACTIVE' },
  '9006': { id: '9006', name: 'conjunto-teimoso', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '3000', _statusNoOp: true },
  '9010': { id: '9010', name: 'campanha-usd', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '1000' }
};
const graphCalls: Array<{ method: string; url: string; body: string }> = [];
// Regressão 20/12: simula a Meta devolvendo effective_status transitório /
// status virado logo após editar orçamento.
let budgetSideEffect: 'none' | 'effective' | 'flip' = 'none';

(globalThis as any).fetch = (async (input: any, init: any = {}) => {
  const url = String(input);
  const method = String(init.method ?? 'GET').toUpperCase();
  const body = String(init.body ?? '');
  graphCalls.push({ method, url, body });
  let payload: unknown;
  let ok = true;
  const objMatch = url.match(/graph\.facebook\.com\/v21\.0\/(\d+)(\?|$)/);
  if (url.includes('olinda.bcb.gov.br')) {
    payload = { value: [{ cotacaoVenda: 5, dataHoraCotacao: '2026-12-20 10:00:00' }] };
  } else if (url.includes('/act_777?')) {
    payload = { name: 'BM2', account_status: 1, currency: 'USD' };
  } else if (url.includes('/act_555?')) {
    payload = { name: 'AD4', account_status: 1, currency: 'BRL' };
  } else if (url.includes('/act_555/campaigns')) {
    // daily_budget já vem em centavos da Graph: "5000" = R$ 50,00
    payload = { data: [{ id: '9002', name: 'campanha-cbo', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '5000' }] };
  } else if (objMatch && metaObjects[objMatch[1]]) {
    const obj = metaObjects[objMatch[1]];
    const fields = new URL(url).searchParams.get('fields') ?? '';
    if (obj._isAd && method === 'GET' && fields.includes('daily_budget')) {
      // Igual à Graph real: campo inexistente em Ad = erro #100.
      ok = false;
      payload = { error: { code: 100, message: '(#100) Tried accessing nonexisting field (daily_budget) on node type (Ad)' } };
    } else if (method === 'POST') {
      const params = new URLSearchParams(body);
      if (params.get('status') && !obj._statusNoOp) {
        obj.status = params.get('status');
        obj.effective_status = params.get('status');
      }
      if (params.get('lifetime_budget')) obj.lifetime_budget = params.get('lifetime_budget');
      if (params.get('daily_budget')) {
        obj.daily_budget = params.get('daily_budget');
        if (budgetSideEffect === 'effective') obj.effective_status = 'IN_PROCESS';
        if (budgetSideEffect === 'flip') { obj.status = 'PAUSED'; obj.effective_status = 'PAUSED'; }
      }
      payload = { success: true };
    } else {
      payload = { ...obj };
    }
  } else {
    ok = false;
    payload = { error: { code: 1, message: `URL não mockada no teste: ${method} ${url}` } };
  }
  return { ok, status: ok ? 200 : 400, json: async () => payload };
}) as typeof fetch;

// ------------------------------------------- unidade: orçamento em centavos
const campaigns = await metaAds.realMetaClient.listCampaigns('TOKEN_FAKE', 'act_555');
check(
  'daily_budget "5000" da Graph = 5000 centavos (não multiplica por 100)',
  campaigns[0]?.dailyBudgetCents === 5000 && campaigns[0]?.effectiveStatus === 'ACTIVE',
  JSON.stringify(campaigns[0])
);

// ---------------------------------------------------------- harness HTTP
interface Captured { status: number; headers: Record<string, string | string[]>; json: any }
function makeRes(): { res: any; cap: Captured } {
  const cap: Captured = { status: 200, headers: {}, json: null };
  const res: any = {
    status(code: number) { cap.status = code; return res; },
    setHeader(name: string, value: string | string[]) { cap.headers[name] = value; },
    json(data: unknown) { cap.json = data; },
    end() { /* noop */ }
  };
  return { res, cap };
}
async function callApi(method: string, url: string, body?: unknown, cookie = '', headers: Record<string, string> = {}): Promise<Captured> {
  const { res, cap } = makeRes();
  const req: any = { method, headers: { host: 'localhost:3000', cookie, ...headers }, url, body };
  await handleDashboardApi(req, res);
  return cap;
}

const loginCap = await callApi('POST', '/api/auth/login', {
  email: 'mulder.ia23@gmail.com',
  password: process.env.DASHBOARD_PASSWORD
});
const session = String(
  (Array.isArray(loginCap.headers['Set-Cookie']) ? loginCap.headers['Set-Cookie'][0] : loginCap.headers['Set-Cookie']) ?? ''
).split(';')[0];
check('login local OK', loginCap.status === 200 && session.startsWith('va_session='));

// ------------------------------------------- conexão + linhas sincronizadas
await db.insert(schema.metaConnections).values({
  platform: 'meta',
  adAccountId: 'act_555',
  accessToken: 'TOKEN_FAKE_SOMENTE_PARA_TESTE',
  accountName: 'Leandro Siqueira',
  status: 'conectada',
  authType: 'oauth',
  profileName: 'Leandro Siqueira',
  lastSyncAt: new Date()
});
const today = new Date();
// Chavinha ligada na AD4 (sem conta ligada, nada aparece — regra 17/12).
await db.insert(schema.adAccounts).values([
  { platform: 'meta', name: 'AD4', accountId: 'act_555', status: 'conectada', source: 'meta', enabled: true, metaStatus: 'Ativa' }
] as any);
const [adsetRow] = await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'adset', accountName: 'AD4', campaignName: 'trauma',
  adsetName: 'conjunto-trauma', date: today, status: 'ativo',
  metaId: '9001', metaAccountId: 'act_555', effectiveStatus: 'ACTIVE',
  spendCents: 1000, budgetCents: 3000, impressions: 100, clicks: 10
}).returning();
const [campaignRow] = await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'campaign', accountName: 'AD4', campaignName: 'campanha-cbo',
  date: today, status: 'ativo',
  metaId: '9002', metaAccountId: 'act_555', effectiveStatus: 'ACTIVE',
  spendCents: 2000, budgetCents: 5000, impressions: 200, clicks: 20
}).returning();

// ---------------------------------------------------------- pausar de verdade
graphCalls.length = 0;
const pauseCap = await callApi('POST', '/api/platform/bulk', { ids: [adsetRow.id], action: 'pausar' }, session);
check('bulk pausar → 200 ok', pauseCap.status === 200 && pauseCap.json?.ok === true, JSON.stringify(pauseCap.json));
check(
  'POST status=PAUSED foi para a Graph (token no corpo, não na URL)',
  graphCalls.some((c) => c.method === 'POST' && c.url.includes('/9001') && c.body.includes('status=PAUSED') && !c.url.includes('access_token')),
  JSON.stringify(graphCalls)
);
check('objeto ficou PAUSED na Meta (mock)', metaObjects['9001'].effective_status === 'PAUSED');
const [adsetAfter] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, adsetRow.id));
check('linha local atualizada: pausado + effective_status', adsetAfter.status === 'pausado' && adsetAfter.effectiveStatus === 'PAUSED');

// ---------------------------------------------------------- dobrar orçamento
const doubleCap = await callApi('POST', '/api/platform/bulk', { ids: [adsetRow.id], action: 'aumentar_orcamento', valueCents: 3000 }, session);
check('bulk aumentar orçamento → ok', doubleCap.status === 200 && doubleCap.json?.results?.[0]?.budgetCents === 6000, JSON.stringify(doubleCap.json));
check('daily_budget=6000 chegou na Meta (centavos)', metaObjects['9001'].daily_budget === '6000');
const [adsetBudget] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, adsetRow.id));
check('orçamento local confirmado = 6000', adsetBudget.budgetCents === 6000);

// definir orçamento na campanha CBO
const setCap = await callApi('POST', '/api/platform/bulk', { ids: [campaignRow.id], action: 'definir_orcamento', valueCents: 10000 }, session);
check('definir orçamento CBO → 10000 na Meta', setCap.json?.ok === true && metaObjects['9002'].daily_budget === '10000');

// ---- regressão 20/12: editar orçamento NUNCA desativa a campanha
// (a) effective_status transitório (IN_PROCESS) com status ACTIVE:
//     o painel não pode marcar pausado nem virar o interruptor.
budgetSideEffect = 'effective';
graphCalls.length = 0;
const downCap = await callApi('POST', '/api/platform/bulk', { ids: [campaignRow.id], action: 'diminuir_orcamento', valueCents: 2000 }, session);
check('baixar orçamento → ok e status do resultado segue ativo',
  downCap.json?.ok === true && downCap.json?.results?.[0]?.status === 'ativo', JSON.stringify(downCap.json));
check('POST de orçamento NÃO leva status no payload',
  graphCalls.some((c) => c.method === 'POST' && c.body.includes('daily_budget=8000') && !c.body.includes('status=')),
  JSON.stringify(graphCalls.filter((c) => c.method === 'POST')));
const [campAfterDown] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, campaignRow.id));
check('baixar orçamento: linha local segue ativo, orçamento 8000',
  campAfterDown.status === 'ativo' && campAfterDown.budgetCents === 8000, JSON.stringify(campAfterDown));
check('status na Meta segue ACTIVE após baixar orçamento', metaObjects['9002'].status === 'ACTIVE');

// (b) se a Meta virar o status junto com o orçamento, o painel restaura.
budgetSideEffect = 'flip';
graphCalls.length = 0;
const upCap = await callApi('POST', '/api/platform/bulk', { ids: [campaignRow.id], action: 'aumentar_orcamento', valueCents: 2000 }, session);
check('aumentar orçamento → ok e status do resultado segue ativo',
  upCap.json?.ok === true && upCap.json?.results?.[0]?.status === 'ativo', JSON.stringify(upCap.json));
check('status virado pela Meta foi restaurado para ACTIVE',
  metaObjects['9002'].status === 'ACTIVE' && metaObjects['9002'].daily_budget === '10000',
  JSON.stringify(metaObjects['9002']));
check('restauração foi um POST status=ACTIVE separado do orçamento',
  graphCalls.some((c) => c.method === 'POST' && c.body.includes('status=ACTIVE')) &&
  graphCalls.some((c) => c.method === 'POST' && c.body.includes('daily_budget=10000') && !c.body.includes('status=')),
  JSON.stringify(graphCalls.filter((c) => c.method === 'POST')));
const [campAfterUp] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, campaignRow.id));
check('aumentar orçamento: linha local segue ativo, orçamento 10000',
  campAfterUp.status === 'ativo' && campAfterUp.budgetCents === 10000, JSON.stringify(campAfterUp));
budgetSideEffect = 'none';
// Volta o effective_status do mock ao normal para os checks seguintes.
metaObjects['9002'].effective_status = 'ACTIVE';

// diminuir até zero é recusado sem tocar na Meta
const zeroCap = await callApi('POST', '/api/platform/bulk', { ids: [adsetRow.id], action: 'diminuir_orcamento', valueCents: 6000 }, session);
check('diminuir até zero → erro e Meta intacta', zeroCap.status === 400 && metaObjects['9001'].daily_budget === '6000', `status=${zeroCap.status}`);

// ---------------------------------------------------------- log visível
const logCap = await callApi('GET', '/api/meta/action-log', undefined, session);
const log = logCap.json?.log ?? [];
check('log tem pausar/aumentar/definir/erro', log.length >= 4 && log.some((l: any) => l.action === 'pausar' && l.status === 'ok') && log.some((l: any) => l.status === 'erro'), JSON.stringify(log.map((l: any) => [l.action, l.status])));
check('log guarda antes/depois do orçamento', log.some((l: any) => l.action === 'aumentar_orcamento' && l.beforeValue === '3000' && l.afterValue === '6000'));

// ------------------------------------------- cron-sync: externo + trava 15 min
// Sem CRON_SECRET, o agendador externo nosso chama sem header: aceita, mas
// a trava de 15 min impede sync repetido (sync acabou de rodar no teste).
const cronExternal = await callApi('GET', '/api/meta/cron-sync');
check('cron-sync externo sem segredo → aceita e pula (trava 15 min)', cronExternal.status === 200 && cronExternal.json?.skipped === true, `status=${cronExternal.status} ${JSON.stringify(cronExternal.json)}`);
// Com CRON_SECRET definido, exige o header Bearer correto.
process.env.CRON_SECRET = 'segredo-de-teste';
const cronWrongSecret = await callApi('GET', '/api/meta/cron-sync');
check('cron-sync com segredo e sem header → 401', cronWrongSecret.status === 401, `status=${cronWrongSecret.status}`);
const cronRightSecret = await callApi('GET', '/api/meta/cron-sync', undefined, '', { authorization: 'Bearer segredo-de-teste' });
check('cron-sync com header correto → aceita e pula (trava 15 min)', cronRightSecret.status === 200 && cronRightSecret.json?.skipped === true, `status=${cronRightSecret.status}`);
delete process.env.CRON_SECRET;

// ------------------------------------------- auto-sync ao abrir: trava 10 min
const autoCap = await callApi('POST', '/api/meta/sync', { auto: true }, session);
check('sync auto com sync recente → pula (trava 10 min)', autoCap.status === 200 && autoCap.json?.skipped === true, JSON.stringify(autoCap.json));

// ------------------------------------------- /platform expõe meta_id/orçamento
const platCap = await callApi('GET', '/api/platform?platform=meta&level=adset', undefined, session);
const prow = (platCap.json?.rows ?? []).find((r: any) => r.metaId === '9001');
check('/platform devolve metaId + budgetCents + effectiveStatus', !!prow && prow.budgetCents === 6000 && prow.effectiveStatus === 'PAUSED', JSON.stringify(prow));

// ------------------------------------------- venda marca no criativo (UTM nome|id)
// Caso real 18/12: venda Wiapy utm_campaign="CBO [1-1-5] / [Airbn] [TST]|1202"
// utm_medium="Conjunto 1" utm_content="IMG2|999" tem que marcar campanha,
// conjunto E criativo IMG2 — antes só casava nome exato da campanha e zerava.
await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'ad', accountName: 'AD4', campaignName: 'campanha-cbo',
  adsetName: 'conjunto-trauma', adName: 'IMG2', date: today, status: 'ativo',
  metaId: '999', metaAccountId: 'act_555', effectiveStatus: 'ACTIVE',
  spendCents: 1257, budgetCents: 0, impressions: 579, clicks: 10
});
await db.insert(schema.orders).values({
  externalId: 'wiapy-real-1', status: 'aprovada', product: 'Kit do Anfitrião 5 Estrelas',
  paymentType: 'pix', amountCents: 2500, gatewayFeeCents: 187, date: today,
  utmSource: 'FB', utmMedium: 'conjunto-trauma', utmCampaign: 'campanha-cbo|9002', utmContent: 'IMG2|999'
});
await db.insert(schema.orders).values({
  externalId: 'wiapy-real-2', status: 'aprovada', product: 'Kit do Anfitrião 5 Estrelas',
  paymentType: 'pix', amountCents: 2500, gatewayFeeCents: 187, date: today,
  utmSource: 'FB', utmMedium: '', utmCampaign: 'campanha-cbo', utmContent: 'IMG2'
});
for (const [level, name] of [['campaign', 'campanha-cbo'], ['adset', 'conjunto-trauma'], ['ad', 'IMG2']] as const) {
  const cap = await callApi('GET', `/api/platform?platform=meta&level=${level}`, undefined, session);
  const row = (cap.json?.rows ?? []).find((r: any) => r.campaignName === name || r.adsetName === name || r.adName === name);
  check(`venda marca no nível ${level} (${name}): 2 vendas`, !!row && row.salesApproved === 2, JSON.stringify(row));
  if (level === 'ad') {
    check('criativo IMG2: CPA = gasto/2 e lucro com gasto convertido', !!row && row.cpaCents === Math.round(1257 / 2) && row.profitCents === row.netCents - 1257, JSON.stringify(row));
  }
}

// ------------------------------------------- IC do funil marca no criativo
// Bug 18/12: funil marcava IC (pixel_events) e criativo marcava 0, porque
// a linha só somava campaign_metrics.initiate_checkout (sync grava 0).
for (const [content, campaign, medium] of [
  ['IMG2|999', 'campanha-cbo|9002', 'conjunto-trauma'],
  ['IMG2', 'campanha-cbo', 'conjunto-trauma'],
  ['IMG3|998', 'campanha-cbo|9002', 'conjunto-trauma'], // só IC, sem gasto/sync
  ['', '', ''] // sem UTM
] as const) {
  await db.insert(schema.pixelEvents).values({
    eventName: 'InitiateCheckout', occurredAt: today, status: 'ok',
    utmSource: 'FB', utmCampaign: campaign, utmMedium: medium, utmContent: content
  });
}
// Criativo só com venda (sem linha do sync): IMG4.
await db.insert(schema.orders).values({
  externalId: 'wiapy-real-3', status: 'aprovada', product: 'Kit do Anfitrião 5 Estrelas',
  paymentType: 'pix', amountCents: 2500, gatewayFeeCents: 187, date: today,
  utmSource: 'FB', utmMedium: 'conjunto-trauma', utmCampaign: 'campanha-cbo|9002', utmContent: 'IMG4|997'
});
const adCap = await callApi('GET', '/api/platform?platform=meta&level=ad', undefined, session);
const adRows = adCap.json?.rows ?? [];
const img2Rows = adRows.filter((r: any) => r.adName === 'IMG2');
check('IMG2: uma linha só (sync+evento sem duplicar), IC 2, vendas 2',
  img2Rows.length === 1 && img2Rows[0].initiateCheckout === 2 && img2Rows[0].salesApproved === 2, JSON.stringify(img2Rows));
const img3 = adRows.find((r: any) => r.adName === 'IMG3');
check('IMG3 só com IC aparece: IC 1, gasto 0, vendas 0',
  !!img3 && img3.initiateCheckout === 1 && img3.spendCents === 0 && img3.salesApproved === 0, JSON.stringify(img3));
const img4 = adRows.find((r: any) => r.adName === 'IMG4');
check('IMG4 só com venda aparece: vendas 1, IC 0',
  !!img4 && img4.salesApproved === 1 && img4.initiateCheckout === 0, JSON.stringify(img4));
const semUtm = adRows.find((r: any) => r.adName === 'sem UTM');
check('IC sem UTM vira linha honesta "sem UTM": IC 1', !!semUtm && semUtm.initiateCheckout === 1, JSON.stringify(semUtm));
check('soma IC dos criativos = IC do funil (4)',
  adCap.json?.funnelInitiateCheckout === 4 && adCap.json?.rowsInitiateCheckout === 4 &&
  adRows.reduce((s: number, r: any) => s + r.initiateCheckout, 0) === 4,
  JSON.stringify({ funnel: adCap.json?.funnelInitiateCheckout, rows: adCap.json?.rowsInitiateCheckout }));
for (const level of ['campaign', 'adset'] as const) {
  const cap = await callApi('GET', `/api/platform?platform=meta&level=${level}`, undefined, session);
  const rowsL = cap.json?.rows ?? [];
  check(`${level}: soma IC das linhas = funil (4) e venda IMG4 incluída`,
    cap.json?.rowsInitiateCheckout === 4 && rowsL.reduce((s: number, r: any) => s + r.salesApproved, 0) >= 3,
    JSON.stringify(rowsL.map((r: any) => [r.campaignName, r.adsetName, r.initiateCheckout, r.salesApproved])));
}

// ---- regressão 20/12: pausar ANÚNCIO (criativo) não pode pedir daily_budget
// Bug real: IMG2 CPC R$ 4,18 não pausava — a releitura de confirmação pedia
// daily_budget num Ad e a Graph devolvia (#100) nonexisting field.
const [img2Row] = await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'ad', accountName: 'AD4', campaignName: 'campanha-cbo',
  adsetName: 'conjunto-trauma', adName: 'IMG2', date: new Date(today.getTime() - 86400000), status: 'ativo',
  metaId: '9003', metaAccountId: 'act_555', effectiveStatus: 'ACTIVE',
  spendCents: 835, budgetCents: 0, impressions: 100, clicks: 2
}).returning();
graphCalls.length = 0;
const pauseAdCap = await callApi('POST', '/api/platform/bulk', { ids: [img2Row.id], action: 'pausar' }, session);
check('pausar anúncio IMG2 → 200 ok (sem erro #100 daily_budget)',
  pauseAdCap.status === 200 && pauseAdCap.json?.ok === true && pauseAdCap.json?.results?.[0]?.status === 'pausado',
  JSON.stringify(pauseAdCap.json));
check('POST de pausa do anúncio leva status=PAUSED e NÃO leva daily_budget',
  graphCalls.some((c) => c.method === 'POST' && c.url.includes('/9003') && c.body.includes('status=PAUSED') && !c.body.includes('daily_budget')),
  JSON.stringify(graphCalls));
check('releitura do anúncio NÃO pede daily_budget nos fields',
  graphCalls.filter((c) => c.method === 'GET' && c.url.includes('/9003')).every((c) => !decodeURIComponent(c.url).includes('daily_budget')) &&
  graphCalls.some((c) => c.method === 'GET' && c.url.includes('/9003')),
  JSON.stringify(graphCalls.filter((c) => c.url.includes('/9003'))));
check('anúncio ficou PAUSED na Meta (mock)', metaObjects['9003'].status === 'PAUSED' && metaObjects['9003'].effective_status === 'PAUSED');
const [img2After] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, img2Row.id));
check('linha local do anúncio: pausado', img2After.status === 'pausado' && img2After.effectiveStatus === 'PAUSED');
// Orçamento em anúncio é recusado sem tocar na Meta.
graphCalls.length = 0;
const adBudgetCap = await callApi('POST', '/api/platform/bulk', { ids: [img2Row.id], action: 'definir_orcamento', valueCents: 5000 }, session);
check('orçamento em anúncio → erro claro, nenhum POST daily_budget',
  adBudgetCap.status === 400 && !graphCalls.some((c) => c.method === 'POST' && c.body.includes('daily_budget')),
  `status=${adBudgetCap.status} ${JSON.stringify(adBudgetCap.json)}`);

// ---- auditoria 20/12 (regra do Marcos): ligar/desligar/orçamento SEMPRE obedece
// Ligar de volta nos 3 níveis (anúncio, conjunto, campanha).
const onAd = await callApi('POST', '/api/platform/bulk', { ids: [img2Row.id], action: 'ativar' }, session);
check('ativar anúncio → ACTIVE confirmado', onAd.json?.ok === true && metaObjects['9003'].status === 'ACTIVE', JSON.stringify(onAd.json));
const onAdset = await callApi('POST', '/api/platform/bulk', { ids: [adsetRow.id], action: 'ativar' }, session);
check('ativar conjunto → ACTIVE confirmado', onAdset.json?.ok === true && metaObjects['9001'].status === 'ACTIVE');
const pauseCamp = await callApi('POST', '/api/platform/bulk', { ids: [campaignRow.id], action: 'pausar' }, session);
check('pausar campanha → PAUSED confirmado', pauseCamp.json?.ok === true && metaObjects['9002'].status === 'PAUSED');
const onCamp = await callApi('POST', '/api/platform/bulk', { ids: [campaignRow.id], action: 'ativar' }, session);
check('ativar campanha → ACTIVE confirmado', onCamp.json?.ok === true && metaObjects['9002'].status === 'ACTIVE');

// Orçamento vitalício edita lifetime_budget, nunca daily_budget.
const [lifeRow] = await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'campaign', accountName: 'AD4', campaignName: 'campanha-vitalicia',
  date: today, status: 'ativo', metaId: '9004', metaAccountId: 'act_555', effectiveStatus: 'ACTIVE',
  spendCents: 0, budgetCents: 20000, impressions: 0, clicks: 0
}).returning();
graphCalls.length = 0;
const lifeCap = await callApi('POST', '/api/platform/bulk', { ids: [lifeRow.id], action: 'definir_orcamento', valueCents: 30000 }, session);
check('orçamento vitalício → lifetime_budget=30000, sem daily_budget',
  lifeCap.json?.ok === true && metaObjects['9004'].lifetime_budget === '30000' &&
  graphCalls.some((c) => c.method === 'POST' && c.body.includes('lifetime_budget=30000') && !c.body.includes('daily_budget')),
  JSON.stringify(graphCalls.filter((c) => c.method === 'POST')));

// Sem orçamento no nível (ABO: campanha sem orçamento) recusa sem POST.
const [aboRow] = await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'campaign', accountName: 'AD4', campaignName: 'campanha-abo-sem-orcamento',
  date: today, status: 'ativo', metaId: '9005', metaAccountId: 'act_555', effectiveStatus: 'ACTIVE',
  spendCents: 0, budgetCents: 0, impressions: 0, clicks: 0
}).returning();
graphCalls.length = 0;
const aboCap = await callApi('POST', '/api/platform/bulk', { ids: [aboRow.id], action: 'definir_orcamento', valueCents: 5000 }, session);
check('campanha sem orçamento no nível → erro claro, nenhum POST de orçamento',
  aboCap.status === 400 && String(aboCap.json?.error ?? '').includes('não tem orçamento neste nível') &&
  !graphCalls.some((c) => c.method === 'POST'),
  `status=${aboCap.status} ${JSON.stringify(aboCap.json)}`);

// Conta em massa não finge pausar; id inexistente falha por item.
const [accountRow] = await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'account', accountName: 'AD4', campaignName: '',
  date: today, status: 'ativo', metaId: '', metaAccountId: 'act_555', effectiveStatus: '',
  spendCents: 0, budgetCents: 0, impressions: 0, clicks: 0
}).returning();
const acctCap = await callApi('POST', '/api/platform/bulk', { ids: [accountRow.id, 999999], action: 'pausar' }, session);
check('pausar conta + id inexistente → 400 com falha por item',
  acctCap.status === 400, `status=${acctCap.status} ${JSON.stringify(acctCap.json)}`);
const [accountAfter] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, accountRow.id));
check('conta não foi marcada pausada localmente', accountAfter.status === 'ativo');

// Massa mista: um obedece, outro a Meta não confirma → resultado por item.
const [stubRow] = await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'adset', accountName: 'AD4', campaignName: 'campanha-cbo',
  adsetName: 'conjunto-teimoso', date: today, status: 'ativo', metaId: '9006', metaAccountId: 'act_555',
  effectiveStatus: 'ACTIVE', spendCents: 0, budgetCents: 3000, impressions: 0, clicks: 0
}).returning();
const mixedCap = await callApi('POST', '/api/platform/bulk', { ids: [adsetRow.id, stubRow.id], action: 'pausar' }, session);
const mixedResults = mixedCap.json?.results ?? [];
check('massa: conjunto normal pausado e teimoso com erro por item',
  mixedCap.status === 200 && mixedResults.find((r: any) => r.metaId === '9001')?.ok === true &&
  mixedResults.find((r: any) => r.metaId === '9006')?.ok === false &&
  String(mixedResults.find((r: any) => r.metaId === '9006')?.error ?? '').includes('não confirmou'),
  JSON.stringify(mixedCap.json));
check('massa: teimoso segue ACTIVE na Meta e ativo no painel (estado real)',
  metaObjects['9006'].status === 'ACTIVE');
const [stubAfter] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, stubRow.id));
check('massa: linha local do teimoso reflete estado real (ativo)', stubAfter.status === 'ativo');
const log2 = (await callApi('GET', '/api/meta/action-log', undefined, session)).json?.log ?? [];
check('log registra erro da não-confirmação', log2.some((l: any) => l.metaId === '9006' && l.status === 'erro'));

// Orçamento em conta USD: digita BRL, Meta recebe USD (cotação 5 no mock).
await db.insert(schema.adAccounts).values({
  platform: 'meta', source: 'meta', accountId: 'act_777', name: 'BM2', enabled: true
}).onConflictDoNothing();
const [usdRow] = await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'campaign', accountName: 'BM2', campaignName: 'campanha-usd',
  date: today, status: 'ativo', metaId: '9010', metaAccountId: 'act_777', effectiveStatus: 'ACTIVE',
  spendCents: 0, budgetCents: 5000, impressions: 0, clicks: 0
}).returning();
graphCalls.length = 0;
const usdCap = await callApi('POST', '/api/platform/bulk', { ids: [usdRow.id], action: 'definir_orcamento', valueCents: 10000 }, session);
check('orçamento R$ 100 em conta USD → daily_budget=2000 (US$ 20, cotação 5), status intacto',
  usdCap.json?.ok === true && metaObjects['9010'].daily_budget === '2000' && metaObjects['9010'].status === 'ACTIVE' &&
  graphCalls.some((c) => c.method === 'POST' && c.body.includes('daily_budget=2000') && !c.body.includes('status=')),
  JSON.stringify(usdCap.json));

// Sync velho não desfaz ação manual recente nem deriva de effective transitório.
await db.update(schema.campaignMetrics).set({ status: 'pausado', budgetCents: 12345 })
  .where(eq(schema.campaignMetrics.id, campaignRow.id));
await db.insert(schema.metaActionLog).values([
  { action: 'pausar', level: 'campaign', metaId: '9002', name: 'campanha-cbo', beforeValue: 'ACTIVE', afterValue: 'PAUSED', status: 'ok', detail: 'teste sync' },
  { action: 'definir_orcamento', level: 'campaign', metaId: '9002', name: 'campanha-cbo', beforeValue: '10000', afterValue: '12345', status: 'ok', detail: 'teste sync' }
]);
const staleClient: any = {
  testConnection: async () => ({ accountName: 'AD4', accountStatus: '1', currency: 'BRL' }),
  fetchProfile: async () => ({ id: '1', name: 'x' }),
  listAdAccounts: async () => [],
  listCampaigns: async () => [
    // sync buscou ANTES da pausa manual: status velho ACTIVE
    { id: '9002', name: 'campanha-cbo', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 10000, lifetimeBudgetCents: 0 },
    // effective transitório com status configurado ACTIVE = ligado
    { id: '9007', name: 'campanha-transitoria', status: 'ACTIVE', effectiveStatus: 'IN_PROCESS', dailyBudgetCents: 5000, lifetimeBudgetCents: 0 }
  ],
  listAdsets: async () => [],
  listAds: async () => [],
  getInsights: async () => [],
  getObjectState: async () => { throw new Error('não usado'); },
  updateStatus: async () => { throw new Error('não usado'); },
  updateDailyBudget: async () => { throw new Error('não usado'); },
  updateLifetimeBudget: async () => { throw new Error('não usado'); }
};
await metaAds.syncMetaAds(db, {}, staleClient);
const [campSync] = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, campaignRow.id));
check('sync velho NÃO desfaz pausa manual recente nem orçamento manual recente',
  campSync.status === 'pausado' && campSync.budgetCents === 12345, JSON.stringify(campSync));
const transRows = await db.select().from(schema.campaignMetrics).where(eq(schema.campaignMetrics.metaId, '9007'));
check('effective IN_PROCESS com status ACTIVE entra como ativo (interruptor ligado)',
  transRows.length > 0 && transRows.every((r: any) => r.status === 'ativo'), JSON.stringify(transRows));


console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} TESTE(S) FALHARAM`);
process.exit(failures === 0 ? 0 : 1);

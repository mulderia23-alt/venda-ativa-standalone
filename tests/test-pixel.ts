// Teste Pixel + UTMs (modelo UTMify, ordem do Marcos 17/12 21:05):
// geração de script, captura/repasse de UTMs, regra IC, dedup 30 min,
// webhook Wiapy atribuindo campanha/conjunto/anúncio (nome|id).
// Uso: npm run test:pixel
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'teste-local-123';
import vm from 'node:vm';
const { getDb } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { handleDashboardApi } = await import('../server/routes.js');
const pixelLib = await import('../server/lib/pixel.js');
const collect = (await import('../api/events/collect.js')).default;
const webhook = (await import('../api/webhooks/wiapy.js')).default;

let failures = 0;
const check = (n: string, c: boolean, e = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${e ? ' — ' + e : ''}`); if (!c) failures++; };
const db = await getDb();

async function call(method: string, url: string, body?: unknown, cookie = '') {
  const cap: any = { status: 200, headers: {}, json: null, text: '' };
  const res: any = {
    status(c: number) { cap.status = c; return res; },
    setHeader(n: string, v: any) { cap.headers[n] = v; },
    json(d: unknown) { cap.json = d; },
    end(d?: string) { cap.text = d ?? ''; }
  };
  await handleDashboardApi({ method, headers: { host: 'venda-ativa-standalone.vercel.app', cookie }, url, body } as any, res);
  return cap;
}
const login = await call('POST', '/api/auth/login', { email: process.env.ADMIN_EMAIL, password: process.env.DASHBOARD_PASSWORD });
const cookie = String(login.headers['Set-Cookie'] ?? '').split(';')[0];
check('login', login.status === 200);
// Conta ligada + campanha sincronizada: é o escopo que faz Pedidos/Eventos
// mostrarem a venda atribuída (chavinha por conta, padrão vazio).
await db.insert(schema.adAccounts).values({
  platform: 'meta', name: 'Conta Kit', accountId: 'act_999', status: 'conectada',
  source: 'meta', enabled: true, metaStatus: 'Ativa'
} as any);
await db.insert(schema.campaignMetrics).values({
  platform: 'meta', level: 'campaign', accountName: 'Conta Kit',
  campaignName: 'Campanha Kit', metaId: '123', metaAccountId: 'act_999',
  date: new Date(), status: 'ativo', spendCents: 0, budgetCents: 0,
  impressions: 0, clicks: 0, initiateCheckout: 0
} as any);

// Correção do Marcos 21:14: nenhum pixel do Trauma é criado/instalado.
const seeded = await db.select().from(schema.pixels);
check('nenhum pixel do Trauma criado', !seeded.some((p: any) => p.publicId === 'trauma-explicado' || p.name === 'Trauma Explicado'));

// Salvar gera Código do Pixel + script de UTMs (loader curto, sem token)
const saved = await call('POST', '/api/pixels', {
  platform: 'meta', name: 'Teste Pixel', pixelId: '', nickname: 'apelido',
  leadEnabled: false, addToCartEnabled: false, initiateCheckoutEnabled: true,
  icRuleType: 'contem', icRuleText: 'pay.wiapy.com/', keywordEnabled: false,
  purchaseTrigger: 'aprovadas', valueMode: 'total', product: 'Qualquer', ipMode: 'ipv6_ipv4',
  checkoutDomains: 'pay.wiapy.com', accessToken: 'segredo-nao-vaza'
}, cookie);
check('salvar pixel', saved.status === 200 && !!saved.json?.pixel?.publicId, JSON.stringify(saved.json?.pixel));
check('código gerado com globals', saved.json.snippet.includes('vaPixelId') && saved.json.snippet.includes('/api/pixel/script.js'));
check('script UTMs gerado', saved.json.utmScript.includes('/api/pixel/utms.js'));
check('token nunca no código/API', !saved.json.snippet.includes('segredo-nao-vaza') && !JSON.stringify(saved.json).includes('segredo-nao-vaza'));
const publicId = saved.json.pixel.publicId;

// Config pública sem token
const cfg = await call('GET', `/api/pixel/config?pixelId=${publicId}`);
check('config pública', cfg.status === 200 && cfg.json.config.icRuleText === 'pay.wiapy.com/' && !JSON.stringify(cfg.json).includes('segredo'));
const scriptRes = await call('GET', '/api/pixel/script.js?v=v1');
check('script remoto servido', scriptRes.status === 200 && scriptRes.text.includes('PageView') && scriptRes.text.includes('/api/events/collect'));

// Templates nome|id
const tpl = await call('GET', '/api/utm-templates', undefined, cookie);
check('template Meta nome|id', tpl.json.templates.meta.template.includes('{{campaign.name}}|{{campaign.id}}') && tpl.json.templates.meta.template.includes('{{adset.name}}'));

// Regra IC (unidade)
check('regra contém link', pixelLib.matchIcRule('contem', 'pay.wiapy.com/', 'https://pay.wiapy.com/abc', 'QUERO'));
check('regra contém texto', pixelLib.matchIcRule('contem_texto', 'COMPRAR AGORA', 'https://x.com', 'Comprar agora!'));
check('regra igual', pixelLib.matchIcRule('igual', 'COMPRAR', '', 'comprar') && !pixelLib.matchIcRule('igual', 'COMPRAR', '', 'comprar agora'));
check('regra regex', pixelLib.matchIcRule('regex', 'pay\\.wiapy\\.com/\\w+', 'https://pay.wiapy.com/abc', ''));

// Script de UTMs em DOM falso: captura e repassa ao checkout
function fakeDom(search: string, hrefs: string[]) {
  const links = hrefs.map((href) => ({ href, innerText: 'QUERO ACESSO AGORA', textContent: 'QUERO ACESSO AGORA', getAttribute: () => href }));
  const store: Record<string, string> = {};
  const listeners: Record<string, Function[]> = {};
  const sandbox: any = {
    console, URL, URLSearchParams, Date, Math, JSON, RegExp, Blob: class {}, fetch: () => Promise.reject(new Error('sem rede')),
    location: { search, href: 'https://produto-teste.exemplo.com/' + search },
    document: {
      cookie: '', referrer: '', readyState: 'complete', head: {}, documentElement: {},
      querySelectorAll: () => links,
      addEventListener: (ev: string, fn: Function) => { (listeners[ev] ??= []).push(fn); },
      createElement: () => ({})
    },
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
    navigator: {}
  };
  sandbox.window = sandbox;
  return { sandbox, links, store, listeners };
}
{
  const { sandbox, links, store } = fakeDom(
    '?utm_source=FB&utm_medium=VD1&utm_campaign=Camp%7C123&utm_content=Anuncio%7C456&utm_term=Instagram_Reels&fbclid=abc123&src=bio&sck=s1&xcod=x1',
    ['https://pay.wiapy.com/6b21b04142982e45c23582c9', 'https://exemplo.com/outro']
  );
  vm.createContext(sandbox);
  vm.runInContext(pixelLib.utmRemoteScript(), sandbox);
  const u = new URL(links[0].href);
  check('UTMs repassadas ao checkout Wiapy',
    u.searchParams.get('utm_source') === 'FB' && u.searchParams.get('utm_medium') === 'VD1' &&
    u.searchParams.get('utm_campaign') === 'Camp|123' && u.searchParams.get('utm_content') === 'Anuncio|456' &&
    u.searchParams.get('fbclid') === 'abc123' && u.searchParams.get('src') === 'bio' &&
    u.searchParams.get('sck') === 's1' && u.searchParams.get('xcod') === 'x1', links[0].href);
  check('link fora do checkout intacto', links[1].href === 'https://exemplo.com/outro');
  check('UTMs persistidas', (store['va_utms'] || '').includes('Camp|123'));
  check('fbc criado do fbclid', sandbox.document.cookie.includes('_fbc=fb.1.'));
}

// Script do pixel em DOM falso: PageView/VC + IC pela regra
{
  const sent: any[] = [];
  const { sandbox, links, listeners } = fakeDom(
    '?utm_source=FB&utm_medium=VD1&utm_campaign=Camp%7C123',
    ['https://pay.wiapy.com/6b21b04142982e45c23582c9']
  );
  sandbox.vaPixelId = 'produto-teste';
  sandbox.vaDashboardId = 1;
  sandbox.fetch = (url: string) => Promise.resolve({
    json: () => Promise.resolve({ ok: true, config: {
      platform: 'meta', enabled: true, metaPixelId: '', leadEnabled: false, addToCartEnabled: false,
      initiateCheckoutEnabled: true, icRuleType: 'contem', icRuleText: 'pay.wiapy.com/',
      keywordEnabled: false, checkoutDomains: 'pay.wiapy.com'
    } })
  });
  sandbox.navigator.sendBeacon = (_url: string, blob: any) => { sent.push(blob); return true; };
  sandbox.Blob = class { constructor(public parts: string[]) {} };
  vm.createContext(sandbox);
  vm.runInContext(pixelLib.pixelRemoteScript('https://venda-ativa-standalone.vercel.app'), sandbox);
  await new Promise((r) => setTimeout(r, 30));
  const events = sent.map((b) => JSON.parse(b.parts[0]));
  check('pixel dispara PageView+ViewContent', events.some((e) => e.event === 'PageView') && events.some((e) => e.event === 'ViewContent'), JSON.stringify(events.map((e) => e.event)));
  check('evento leva UTMs e visitor', events[0]?.utms?.utm_campaign === 'Camp|123' && !!events[0]?.visitorId);
  const click = listeners['click']?.[0];
  click({ target: { closest: () => links[0] } });
  const after = sent.map((b) => JSON.parse(b.parts[0]));
  check('clique no checkout gera InitiateCheckout', after.some((e) => e.event === 'InitiateCheckout'));
  check('clique reescreve href com UTMs', links[0].href.includes('utm_campaign=Camp%7C123'), links[0].href);
}

// Coletor: grava + dedup 30 min
async function collectCall(body: unknown) {
  const cap: any = { status: 200, json: null };
  const res: any = { status(c: number) { cap.status = c; return res; }, setHeader() {}, json(d: unknown) { cap.json = d; }, end() {} };
  await collect({ method: 'POST', headers: { 'x-forwarded-for': '189.1.2.3', 'user-agent': 'Teste' }, body } as any, res);
  return cap;
}
const ev = { event: 'PageView', pixelId: publicId, visitorId: 'visitante-teste', eventId: 'pv-1', url: 'https://produto-teste.exemplo.com/?utm_source=FB', utms: { utm_source: 'FB', utm_medium: 'VD1', utm_campaign: 'Camp|123', utm_content: 'Anuncio|456' }, clickIds: { fbclid: 'abc' } };
const c1 = await collectCall(ev);
const c2 = await collectCall({ ...ev, eventId: 'pv-2' });
check('coletor grava PageView', c1.status === 200 && c1.json.ok === true);
check('dedup 30 min mesmo visitante+evento', c2.json.deduped === true);
const evRows = await db.select().from(schema.pixelEvents);
const pv = evRows.find((r: any) => r.eventName === 'PageView' && r.visitorId === 'visitante-teste');
check('evento com UTMs/URL/IP gravados', pv?.utmCampaign === 'Camp|123' && pv?.utmMedium === 'VD1' && pv?.ip === '189.1.2.3');

// Webhook Wiapy: pedido + UTMs nome|id atribuído, Purchase registrado
async function webhookCall(body: unknown) {
  const cap: any = { status: 200, json: null };
  const res: any = { status(c: number) { cap.status = c; return res; }, setHeader() {}, json(d: unknown) { cap.json = d; }, end() {} };
  await webhook({ method: 'POST', headers: {}, body } as any, res);
  return cap;
}
const payload = {
  checkout: { amount: 2700, id: 'chk-teste', orderbump: [], title: 'Produto Futuro Teste' },
  customer: { email: 'compradora@exemplo.com', mobile_phone: '(11) 98888-7777', name: 'Compradora Teste' },
  payment: { amount: 2700, fee: 200, id: 'pag-teste-1', installments: 0, payment_method: 'pix', status: 'paid', dt_create: new Date().toISOString() },
  products: [{ id: 'prod-teste', title: 'Produto Futuro Teste' }],
  tracking: {
    fbc: 'fb.1.1700000000000.AbCd', fbp: 'fb.1.1700000000000.XyZ', ip: '189.1.2.3', useragent: 'Teste',
    utm_source: 'FB', utm_medium: 'VD1|789', utm_campaign: 'Campanha Teste|123',
    utm_content: 'VD1|456', utm_term: 'Instagram_Reels', src: 'bio', sck: 's1', xcod: 'x1'
  }
};
const w1 = await webhookCall(payload);
check('webhook aceito', w1.status === 200 && w1.json.ok === true, JSON.stringify(w1.json));
const orders = await db.select().from(schema.orders);
const order = orders.find((o: any) => o.externalId === 'pag-teste-1');
check('pedido atribuído campanha/conjunto/anúncio nome|id',
  order?.utmCampaign === 'Campanha Teste|123' && order?.utmMedium === 'VD1|789' && order?.utmContent === 'VD1|456');
check('pedido com src/sck/xcod', order?.src === 'bio' && order?.sck === 's1' && order?.xcod === 'x1');
const purchases = (await db.select().from(schema.pixelEvents)).filter((r: any) => r.eventName === 'Purchase' && r.externalId === 'pag-teste-1');
check('Purchase registrado 1x (sem ID Meta = erro declarado, tracking ativo)',
  purchases.length === 1 && (purchases[0].detail.includes('sem ID da Meta') || purchases[0].detail.includes('sem token')), JSON.stringify(purchases.map((p: any) => p.detail)));
const w2 = await webhookCall(payload);
const purchases2 = (await db.select().from(schema.pixelEvents)).filter((r: any) => r.eventName === 'Purchase' && r.externalId === 'pag-teste-1');
check('reenvio webhook não duplica Purchase', w2.json.ok === true && purchases2.length === 1);

// Regressão 2026-12-17 21:28: teste da Wiapy manda installments null (e
// vizinhos null) — era rejeitado ("Expected number, received null") e nenhum
// pedido entrava. Payload no formato do teste: pendente → aprovada → reenvio.
const wiapyTestPayload = (status: string) => ({
  checkout: { amount: 2700, id: 'chk-kit-teste', orderbump: null, title: 'Kit do Anfitrião 5 Estrelas' },
  customer: { document: null, email: 'teste@exemplo.com', id: null, mobile_phone: null, name: 'Teste Wiapy' },
  payment: {
    amount: 2700, coupon: null, coupon_discount: null, credit_card_interest_fee: null,
    dt_create: new Date().toISOString(), dt_update: null, fee: null,
    id: 'pag-wiapy-teste-null', installment_interest_rate: null, installments: null,
    orderbump_all_discount: null, payment_method: 'pix', payment_method_discount: null,
    pix_boleto: null, status, type: null
  },
  products: [{ id: 'prod-kit-teste', itens: null, title: 'Kit do Anfitrião 5 Estrelas', type: null }],
  subscription: null,
  tracking: {
    fbc: null, fbp: null, ip: null, useragent: null,
    utm_source: 'FB', utm_medium: 'Conjunto Kit|789', utm_campaign: 'Campanha Kit|123',
    utm_content: 'Anúncio Kit|456', utm_term: null, src: null, sck: null, xcod: null
  }
});
const wt1 = await webhookCall(wiapyTestPayload('unpaid'));
check('teste Wiapy pendente installments null aceito', wt1.status === 200 && wt1.json.ok === true, JSON.stringify(wt1.json));
const kitOrders1 = (await db.select().from(schema.orders)).filter((o: any) => o.externalId === 'pag-wiapy-teste-null');
check('pedido pendente gravado em Pedidos com atribuição nome|id',
  kitOrders1.length === 1 && kitOrders1[0].status === 'pendente' &&
  kitOrders1[0].utmCampaign === 'Campanha Kit|123' && kitOrders1[0].utmMedium === 'Conjunto Kit|789' &&
  kitOrders1[0].utmContent === 'Anúncio Kit|456');
const kitPurchases1 = (await db.select().from(schema.pixelEvents)).filter((r: any) => r.eventName === 'Purchase' && r.externalId === 'pag-wiapy-teste-null');
check('sem Purchase em pendente (só aprovadas)', kitPurchases1.length === 0);
const wt2 = await webhookCall(wiapyTestPayload('paid'));
check('teste Wiapy aprovado installments null aceito', wt2.status === 200 && wt2.json.ok === true, JSON.stringify(wt2.json));
const kitOrders2 = (await db.select().from(schema.orders)).filter((o: any) => o.externalId === 'pag-wiapy-teste-null');
check('mesmo pedido vira aprovada sem duplicar', kitOrders2.length === 1 && kitOrders2[0].status === 'aprovada');
const kitPurchases2 = (await db.select().from(schema.pixelEvents)).filter((r: any) => r.eventName === 'Purchase' && r.externalId === 'pag-wiapy-teste-null');
check('Purchase 1x na aprovada', kitPurchases2.length === 1);
const wt3 = await webhookCall(wiapyTestPayload('paid'));
const kitOrders3 = (await db.select().from(schema.orders)).filter((o: any) => o.externalId === 'pag-wiapy-teste-null');
const kitPurchases3 = (await db.select().from(schema.pixelEvents)).filter((r: any) => r.eventName === 'Purchase' && r.externalId === 'pag-wiapy-teste-null');
check('reenvio do teste não duplica pedido nem Purchase',
  wt3.json.ok === true && kitOrders3.length === 1 && kitPurchases3.length === 1);

// Regressão 2026-12-17 21:33: venda aprovada às 21:34 de Brasília (= 00:34
// UTC do dia seguinte) sumia de Pedidos "Hoje"/"Todo o período" e do funil
// Purchase porque endOfDay cortava às 23:59 UTC (20:59 BRT). O evento bruto
// do webhook aparecia porque não tem filtro de data.
{
  const todayBrt = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const late = wiapyTestPayload('paid') as any;
  late.payment.id = 'pag-kit-2134';
  late.payment.dt_create = `${todayBrt}T21:34:00-03:00`;
  const wl = await webhookCall(late);
  check('webhook venda 21:34 BRT aceito', wl.status === 200 && wl.json.ok === true, JSON.stringify(wl.json));
  const pedidosHoje = await call('GET', `/api/orders?from=${todayBrt}&to=${todayBrt}`, undefined, cookie);
  check('venda 21:34 BRT aparece em Pedidos Hoje',
    pedidosHoje.json.orders.some((o: any) => o.externalId === 'pag-kit-2134' && o.status === 'aprovada'),
    JSON.stringify(pedidosHoje.json.orders.map((o: any) => o.externalId)));
  const pedidosTudo = await call('GET', `/api/orders?from=2020-01-01&to=${todayBrt}`, undefined, cookie);
  check('venda 21:34 BRT aparece em Todo o período',
    pedidosTudo.json.orders.some((o: any) => o.externalId === 'pag-kit-2134'));
  const eventosHoje = await call('GET', `/api/events?from=${todayBrt}&to=${todayBrt}`, undefined, cookie);
  check('Purchase da venda 21:34 BRT entra no funil de Eventos',
    eventosHoje.json.funnel.purchase >= 1 &&
    eventosHoje.json.events.some((e: any) => e.eventName === 'Purchase' && e.externalId === 'pag-kit-2134'),
    JSON.stringify(eventosHoje.json.funnel));
  const wl2 = await webhookCall(late);
  const pedidosDepois = await call('GET', `/api/orders?from=${todayBrt}&to=${todayBrt}`, undefined, cookie);
  check('reenvio venda 21:34 não duplica em Pedidos',
    wl2.json.ok === true &&
    pedidosDepois.json.orders.filter((o: any) => o.externalId === 'pag-kit-2134').length === 1);
}

console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
process.exit(failures ? 1 : 0);

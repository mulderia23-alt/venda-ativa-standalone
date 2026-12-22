// Teste integração Encaderna na Hora (ordem do Marcos 22/12): pixel Meta
// 30305695835694582 + webhook Zuptos semeados, script repassa UTMs/xcod/sck
// ao checkout Zuptos com valor por botão (14/27), webhook grava venda
// aprovada/pendente/reembolso com bump discriminado, dedup, teste fora e
// atribuição pelo visitante. Uso: npm run test:zuptos
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'teste-local-123';
import vm from 'node:vm';
const { getDb } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { handleDashboardApi } = await import('../server/routes.js');
const pixelLib = await import('../server/lib/pixel.js');
const { mapZuptosPayload, moneyToCents } = await import('../server/lib/zuptos.js');
const collect = (await import('../api/events/collect.js')).default;
const zuptos = (await import('../api/webhooks/zuptos.js')).default;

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

// Seed: pixel + webhook + custo do Encaderna
const pixels = await db.select().from(schema.pixels);
const enc = pixels.find((p: any) => p.publicId === 'encaderna-na-hora');
check('pixel Encaderna cadastrado', enc?.pixelId === '30305695835694582' && enc?.valueCents === 1400 && enc?.currency === 'BRL' && enc?.checkoutDomains === 'app.zuptos.com.br' && enc?.product === 'Encaderna na Hora', JSON.stringify(enc));
const hooks = await db.select().from(schema.webhooks);
check('webhook Zuptos cadastrado', hooks.some((w: any) => w.platform === 'zuptos' && w.status === 'ativo'));
const cfg = await call('GET', '/api/pixel/config?pixelId=encaderna-na-hora');
check('config pública Encaderna', cfg.json.config.metaPixelId === '30305695835694582' && cfg.json.config.icRuleText === 'app.zuptos.com.br/checkout/');

// Padrão de UTM do Marcos: nome|id em campaign/medium/content
check('template Meta nome|id', pixelLib.UTM_TEMPLATES.meta.template ===
  'utm_source=FB&utm_campaign={{campaign.name}}|{{campaign.id}}&utm_medium={{adset.name}}|{{adset.id}}&utm_content={{ad.name}}|{{ad.id}}&utm_term={{placement}}');

// Dinheiro tolerante
check('money reais', moneyToCents(14) === 1400 && moneyToCents('27,00') === 2700 && moneyToCents('R$ 9,90') === 990);
check('money centavos', moneyToCents(1400) === 1400 && moneyToCents(990, 'amount_cents') === 990);

// Mapper: status da tela Zuptos
const paga = mapZuptosPayload({ id: 'tx1', status: 'Pagas', amount: 14, product: { name: 'Encaderna na Hora' } });
check('mapper Pagas=aprovada', paga.kind === 'order' && paga.order.status === 'aprovada' && paga.order.amountCents === 1400);
const desconhecido = mapZuptosPayload({ id: 'tx2', status: 'XYZ', amount: 14 });
check('mapper status desconhecido=event-only', desconhecido.kind === 'event-only');

// Script do pixel na página: UTMs + xcod/sck no checkout Zuptos, IC Premium 27
{
  const sent: any[] = []; const fbqCalls: any[] = [];
  const premiumBtn: any = {
    href: 'https://app.zuptos.com.br/checkout/9c0d7e866adc2f94',
    innerText: 'Comprar agora', textContent: 'Comprar agora',
    getAttribute: (n: string) => n === 'href' ? premiumBtn.href : n === 'data-va-value' ? '2700' : n === 'data-va-content' ? 'Encaderna na Hora Premium' : null
  };
  const store: Record<string, string> = {}; const listeners: Record<string, Function[]> = {};
  const sandbox: any = {
    console, URL, URLSearchParams, Date, Math, JSON, RegExp, parseInt,
    Blob: class { constructor(public parts: string[]) {} },
    location: { search: '?utm_source=FB&utm_medium=ConjuntoENC|111&utm_campaign=CampENC|222&utm_content=IMG1|333444555&utm_term=instagram_reels&fbclid=abc123', href: 'https://encaderna-nahora-2027.vercel.app/?utm_source=FB', pathname: '/' },
    document: {
      cookie: '',
      querySelectorAll: () => [premiumBtn],
      addEventListener: (ev: string, fn: Function) => { (listeners[ev] ??= []).push(fn); },
      createElement: () => ({}), head: { appendChild() {} }, documentElement: {}
    },
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
    sessionStorage: { getItem: (k: string) => store['s_' + k] ?? null, setItem: (k: string, v: string) => { store['s_' + k] = v; } },
    navigator: { sendBeacon: (_u: string, b: any) => { sent.push(JSON.parse(b.parts[0])); return true; } },
    fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, config: cfg.json.config }) })
  };
  sandbox.window = sandbox;
  sandbox.vaPixelId = 'encaderna-na-hora'; sandbox.vaDashboardId = 1;
  sandbox.fbq = (...args: any[]) => fbqCalls.push(args);
  vm.createContext(sandbox);
  vm.runInContext(pixelLib.pixelRemoteScript('https://venda-ativa-standalone.vercel.app'), sandbox);
  await new Promise((r) => setTimeout(r, 30));
  check('PageView+ViewContent no coletor', sent.some((e) => e.event === 'PageView') && sent.some((e) => e.event === 'ViewContent'));
  const vc = fbqCalls.find((c) => c[1] === 'ViewContent');
  check('fbq ViewContent 14 BRL', vc?.[2]?.value === 14 && vc?.[2]?.currency === 'BRL', JSON.stringify(fbqCalls));
  const u = new URL(premiumBtn.href);
  check('href Zuptos com UTMs + xcod + sck + fbclid',
    u.searchParams.get('utm_campaign') === 'CampENC|222' && !!u.searchParams.get('xcod') &&
    u.searchParams.get('sck') === '333444555' && u.searchParams.get('fbclid') === 'abc123', premiumBtn.href);
  const visitor = u.searchParams.get('xcod')!;
  const click = listeners['click']?.[0];
  click({ target: { closest: () => premiumBtn } });
  const ic = fbqCalls.find((c) => c[1] === 'InitiateCheckout');
  check('fbq IC Premium 27 BRL', ic?.[2]?.value === 27 && ic?.[2]?.content_name === 'Encaderna na Hora Premium', JSON.stringify(fbqCalls));
  check('IC no coletor com valor do botão', sent.some((e) => e.event === 'InitiateCheckout' && e.valueCents === 2700));

  // Evento de página do visitante no banco (para recuperar UTM no webhook)
  const cap: any = { status: 200, headers: {}, json: null };
  await collect({
    method: 'POST', headers: { 'user-agent': 'Mozilla/5.0', 'x-forwarded-for': '1.2.3.4' },
    body: {
      event: 'InitiateCheckout', pixelId: 'encaderna-na-hora', visitorId: visitor,
      eventId: 'ic-teste-enc', url: 'https://encaderna-nahora-2027.vercel.app/',
      utms: { utm_source: 'FB', utm_medium: 'ConjuntoENC|111', utm_campaign: 'CampENC|222', utm_content: 'IMG1|333444555', utm_term: 'instagram_reels' },
      clickIds: { fbclid: 'abc123' }, fbc: 'fb.1.123.abc123', fbp: 'fb.1.123.456'
    }
  }, { status(c: number) { cap.status = c; return this; }, setHeader() {}, json(d: any) { cap.json = d; }, end() {} });
  check('collect IC gravado', cap.status === 200);

  // Webhook: Premium 27 + bump 9,90 discriminados, sem utm_* (recupera xcod)
  async function hook(body: any) {
    const c: any = { status: 200, json: null };
    await zuptos({ method: 'POST', headers: {}, body }, {
      status(s: number) { c.status = s; return this; }, setHeader() {},
      json(d: any) { c.json = d; }
    });
    return c;
  }
  const venda = {
    id: 'zuptos-tx-1', status: 'Pagas', payment_method: 'pix',
    total: 36.90, net_amount: 34.00,
    customer: { name: 'Maria Teste Real', email: 'maria@exemplo.com', phone: '11999998888' },
    product: { id: 'prod-enc', name: 'Encaderna na Hora' },
    items: [
      { name: 'Encaderna na Hora', price: 27.00 },
      { name: 'Precifique sem Medo', price: 9.90, is_order_bump: true }
    ],
    tracking: { xcod: visitor, sck: '333444555' }
  };
  const r1 = await hook(venda);
  check('webhook venda aprovada 200', r1.status === 200 && r1.json.orders?.length === 2, JSON.stringify(r1.json));
  const orders = await db.select().from(schema.orders);
  const main = orders.find((o: any) => o.externalId === 'zuptos:zuptos-tx-1');
  const bump = orders.find((o: any) => o.externalId === 'zuptos:zuptos-tx-1:item-1');
  check('pedido principal 27 aprovada Pix', main?.amountCents === 2700 && main?.status === 'aprovada' && main?.paymentType === 'pix');
  check('bump discriminado 9,90', bump?.amountCents === 990 && bump?.product.includes('order-bump: Precifique sem Medo'));
  check('atribuição recuperada pelo xcod', main?.utmCampaign === 'CampENC|222' && main?.utmContent === 'IMG1|333444555');
  check('taxa rateada do líquido', (main?.gatewayFeeCents ?? 0) + (bump?.gatewayFeeCents ?? 0) >= 288);
  const purchases = (await db.select().from(schema.pixelEvents)).filter((e: any) => e.eventName === 'Purchase');
  check('Purchase único no funil (sem token CAPI, declarado)', purchases.length === 1 && purchases[0].utmContent === 'IMG1|333444555');

  // Dedup: reenvio não duplica
  await hook(venda);
  const orders2 = await db.select().from(schema.orders);
  check('dedup reenvio', orders2.filter((o: any) => String(o.externalId).startsWith('zuptos:zuptos-tx-1')).length === 2);

  // Pendente não regride aprovada; reembolso vira reembolsada
  await hook({ ...venda, status: 'Pendente' });
  const afterPending = (await db.select().from(schema.orders)).find((o: any) => o.externalId === 'zuptos:zuptos-tx-1');
  check('pendente não regride aprovada', afterPending?.status === 'aprovada');
  await hook({ id: 'zuptos-tx-2', status: 'Reembolsadas', amount: 14, product: { name: 'Encaderna na Hora' }, customer: { email: 'a@b.com' } });
  const refund = (await db.select().from(schema.orders)).find((o: any) => o.externalId === 'zuptos:zuptos-tx-2');
  check('reembolso registrado', refund?.status === 'reembolsada' && refund?.amountCents === 1400);

  // Reembolso sem itens sobre venda com split: reembolsa as duas partes,
  // sem sobrescrever o principal com o total (nada de 36,90 + 9,90)
  await hook({ id: 'zuptos-tx-1', status: 'Reembolsadas', total: 36.90, product: { name: 'Encaderna na Hora' } });
  const refundedParts = (await db.select().from(schema.orders)).filter((o: any) => String(o.externalId).startsWith('zuptos:zuptos-tx-1'));
  check('reembolso split sem dupla contagem', refundedParts.length === 2 && refundedParts.every((o: any) => o.status === 'reembolsada') && refundedParts.reduce((s: number, o: any) => s + o.amountCents, 0) === 3690);

  // Injeção: produto/valor fora do Encaderna não vira pedido
  const inj = await hook({ id: 'inj-1', status: 'Pagas', amount: 999.00, product: { name: 'Produto Qualquer' } });
  check('injeção ignorada', !!inj.json.ignored && !(await db.select().from(schema.orders)).some((o: any) => o.externalId === 'zuptos:inj-1'));

  // Teste não vira venda
  const before = (await db.select().from(schema.orders)).length;
  const rt = await hook({ id: 'zuptos-tx-test', status: 'Pagas', amount: 14, is_test: true, product: { name: 'Encaderna na Hora' } });
  const after = (await db.select().from(schema.orders)).length;
  check('venda de teste fora', rt.json.test === true && after === before);
}

console.log(failures === 0 ? '\nTODOS OS TESTES ZUPTOS PASSARAM' : `\n${failures} FALHA(S)`);
process.exit(failures === 0 ? 0 : 1);

// Teste integração Kit Portugal/Itália (ordem do Marcos 20/12):
// pixels por país semeados, script com valor EUR + xcod/sck Hotmart,
// webhook Hotmart 2.0.0 (aprovada PT/IT, order-bump, reembolso, dedup,
// hottok) com conversão EUR->BRL e atribuição pelo visitante (xcod).
// Uso: npm run test:hotmart
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'teste-local-123';
import vm from 'node:vm';
const { getDb } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { handleDashboardApi } = await import('../server/routes.js');
const pixelLib = await import('../server/lib/pixel.js');
const { mapHotmartPayload } = await import('../server/lib/hotmart.js');
const collect = (await import('../api/events/collect.js')).default;
const hotmart = (await import('../api/webhooks/hotmart.js')).default;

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

// Pixels PT/IT semeados com ID Meta, produto exato e valor EUR
const pixels = await db.select().from(schema.pixels);
const pt = pixels.find((p: any) => p.publicId === 'kit-portugal');
const it = pixels.find((p: any) => p.publicId === 'kit-italia');
check('pixel Portugal cadastrado', pt?.pixelId === '2419630425450476' && pt?.valueCents === 1200 && pt?.currency === 'EUR' && pt?.checkoutDomains === 'pay.hotmart.com', JSON.stringify(pt));
check('pixel Itália cadastrado', it?.pixelId === '1857231755322367' && it?.valueCents === 1200 && it?.currency === 'EUR');
const cfgPt = await call('GET', '/api/pixel/config?pixelId=kit-portugal');
check('config pública PT com valor/moeda', cfgPt.json.config.metaPixelId === '2419630425450476' && cfgPt.json.config.valueCents === 1200 && cfgPt.json.config.currency === 'EUR' && cfgPt.json.config.icRuleText === 'pay.hotmart.com/');
const hooks = await db.select().from(schema.webhooks);
check('webhooks Hotmart PT/IT cadastrados', hooks.filter((w: any) => w.platform === 'hotmart').length === 2);

// Script do pixel: fbq com valor EUR e href Hotmart com xcod/sck
{
  const sent: any[] = []; const fbqCalls: any[] = [];
  const links = [{ href: 'https://pay.hotmart.com/D109081657E?checkoutMode=10', innerText: 'Descarregar', textContent: 'Descarregar', getAttribute: () => 'https://pay.hotmart.com/D109081657E?checkoutMode=10' }];
  const store: Record<string, string> = {}; const listeners: Record<string, Function[]> = {};
  const sandbox: any = {
    console, URL, URLSearchParams, Date, Math, JSON, RegExp,
    Blob: class { constructor(public parts: string[]) {} },
    location: { search: '?utm_source=FB&utm_medium=ConjuntoPT|111&utm_campaign=CampPT|222&utm_content=IMG2|333444555&utm_term=instagram_reels&fbclid=abc', href: 'https://kit.example/portugal/?utm_source=FB' },
    document: {
      cookie: '', readyState: 'complete',
      querySelectorAll: () => links,
      addEventListener: (ev: string, fn: Function) => { (listeners[ev] ??= []).push(fn); },
      createElement: () => ({}), head: { appendChild() {} }, documentElement: {}
    },
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
    navigator: { sendBeacon: (_u: string, b: any) => { sent.push(JSON.parse(b.parts[0])); return true; } },
    fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, config: cfgPt.json.config }) })
  };
  sandbox.window = sandbox;
  sandbox.vaPixelId = 'kit-portugal'; sandbox.vaDashboardId = 1;
  sandbox.fbq = (...args: any[]) => fbqCalls.push(args);
  vm.createContext(sandbox);
  vm.runInContext(pixelLib.pixelRemoteScript('https://venda-ativa-standalone.vercel.app'), sandbox);
  await new Promise((r) => setTimeout(r, 30));
  check('PageView+ViewContent no coletor', sent.some((e) => e.event === 'PageView') && sent.some((e) => e.event === 'ViewContent'));
  const vc = fbqCalls.find((c) => c[1] === 'ViewContent');
  check('fbq ViewContent 12 EUR', vc?.[2]?.value === 12 && vc?.[2]?.currency === 'EUR', JSON.stringify(fbqCalls));
  const u = new URL(links[0].href);
  check('href Hotmart com UTMs + xcod visitante + sck id anúncio',
    u.searchParams.get('utm_campaign') === 'CampPT|222' && !!u.searchParams.get('xcod') &&
    u.searchParams.get('sck') === '333444555' && u.searchParams.get('checkoutMode') === '10', links[0].href);
  const click = listeners['click']?.[0];
  click({ target: { closest: () => links[0] } });
  check('clique gera InitiateCheckout coletor+fbq 12 EUR',
    sent.some((e) => e.event === 'InitiateCheckout') &&
    fbqCalls.some((c) => c[1] === 'InitiateCheckout' && c[2]?.value === 12 && c[2]?.currency === 'EUR'));
}

// Coletor grava evento do visitante para atribuição do webhook
async function collectCall(body: unknown) {
  const cap: any = { status: 200, json: null };
  const res: any = { status(c: number) { cap.status = c; return res; }, setHeader() {}, json(d: unknown) { cap.json = d; }, end() {} };
  await collect({ method: 'POST', headers: { 'x-forwarded-for': '85.1.2.3', 'user-agent': 'Teste PT' }, body } as any, res);
  return cap;
}
await collectCall({ event: 'InitiateCheckout', pixelId: 'kit-portugal', visitorId: 'visitante-pt-1', eventId: 'ic-pt-1', url: 'https://kit.example/portugal/', utms: { utm_source: 'FB', utm_medium: 'ConjuntoPT|111', utm_campaign: 'CampPT|222', utm_content: 'IMG2|333444555', utm_term: 'instagram_reels' }, clickIds: { fbclid: 'abc' }, fbc: 'fb.1.1.abc', fbp: 'fb.1.1.xyz' });

// Mapeamento puro
const payloadPt = (event: string, tx = 'HP-PT-1', extra: any = {}) => ({
  id: 'evt-' + tx + '-' + event, creation_date: Date.now(), event, version: '2.0.0',
  data: {
    product: { id: 9344353, name: 'Kit do Anfitrião 5 Estrelas — 500+ Modelos Editáveis no Canva' },
    buyer: { name: 'Compradora PT', email: 'pt@exemplo.pt', checkout_phone: '+351912345678', address: { country_iso: 'PT' } },
    purchase: {
      transaction: tx, status: 'APPROVED', order_date: Date.now(), approved_date: Date.now(),
      price: { value: 12.0, currency_value: 'EUR' },
      full_price: { value: 12.0, currency_value: 'EUR' },
      payment: { type: 'MBWAY' },
      origin: { src: '', sck: '333444555', xcod: 'visitante-pt-1' },
      offer: { code: 'D109081657E' },
      ...extra
    },
    commissions: [
      { value: 2.5, currency_value: 'EUR', source: 'MARKETPLACE' },
      { value: 9.5, currency_value: 'EUR', source: 'PRODUCER' }
    ]
  }
});
const mapped = mapHotmartPayload(payloadPt('PURCHASE_APPROVED'));
check('map Hotmart aprovada EUR', mapped.kind === 'order' && mapped.order.amountCents === 1200 && mapped.order.currency === 'EUR' && mapped.order.paymentType === 'mbway' && mapped.order.producerCommissionCents === 950);
check('map cancelada é event-only', mapHotmartPayload(payloadPt('PURCHASE_CANCELED')).kind === 'event-only');

async function hotmartCall(body: unknown, headers: any = {}) {
  const cap: any = { status: 200, json: null };
  const res: any = { status(c: number) { cap.status = c; return res; }, setHeader() {}, json(d: unknown) { cap.json = d; }, end() {} };
  await hotmart({ method: 'POST', headers, body } as any, res);
  return cap;
}
const w1 = await hotmartCall(payloadPt('PURCHASE_APPROVED'));
check('webhook PT aceito', w1.status === 200 && w1.json.ok === true, JSON.stringify(w1.json));
const orders1 = await db.select().from(schema.orders);
const oPt = orders1.find((o: any) => o.externalId === 'HP-PT-1');
check('venda PT convertida EUR->BRL (12 € > R$ 60)', !!oPt && oPt.amountCents > 6000 && oPt.amountCents < 9000, String(oPt?.amountCents));
check('taxa Hotmart = preço - comissão produtor', !!oPt && oPt.gatewayFeeCents > 0 && oPt.gatewayFeeCents < oPt.amountCents);
check('atribuição recuperada pelo xcod/visitante', oPt?.utmCampaign === 'CampPT|222' && oPt?.utmContent === 'IMG2|333444555' && oPt?.sck === '333444555' && oPt?.xcod === 'visitante-pt-1');
const purchPt = (await db.select().from(schema.pixelEvents)).filter((r: any) => r.eventName === 'Purchase' && r.externalId === 'HP-PT-1');
check('Purchase 1x no pixel de Portugal', purchPt.length === 1 && purchPt[0].pixelRefId === pt.id, JSON.stringify(purchPt.map((p: any) => [p.pixelRefId, p.detail])));
const w1b = await hotmartCall(payloadPt('PURCHASE_APPROVED'));
const orders1b = (await db.select().from(schema.orders)).filter((o: any) => o.externalId === 'HP-PT-1');
check('reenvio não duplica pedido', w1b.json.ok === true && orders1b.length === 1);

// Order-bump herda pai
const bump = payloadPt('PURCHASE_APPROVED', 'HP-PT-BUMP');
bump.data.product = { id: 999001, name: '25 Modelos de Reels Editáveis no Canva' } as any;
bump.data.purchase.price = { value: 4.0, currency_value: 'EUR' };
bump.data.purchase.order_bump = { is_order_bump: true, parent_purchase_transaction: 'HP-PT-1' } as any;
bump.data.purchase.origin = { src: '', sck: '', xcod: '' } as any;
const wb = await hotmartCall(bump);
const oBump = (await db.select().from(schema.orders)).find((o: any) => o.externalId === 'HP-PT-BUMP');
check('order-bump aceito e atribuído ao pai', wb.json.ok === true && oBump?.utmCampaign === 'CampPT|222' && oBump?.product.startsWith('Kit do Anfitrião'), oBump?.product);
const purchBump = (await db.select().from(schema.pixelEvents)).filter((r: any) => r.eventName === 'Purchase' && r.externalId === 'HP-PT-BUMP');
check('Purchase do bump no pixel PT', purchBump.length === 1 && purchBump[0].pixelRefId === pt.id);

// Itália
const payloadIt = payloadPt('PURCHASE_APPROVED', 'HP-IT-1');
payloadIt.data.product = { id: 9344391, name: 'Kit Host 5 Stelle — 500+ Modelli Modificabili su Canva' } as any;
payloadIt.data.buyer = { name: 'Compratore IT', email: 'it@esempio.it', checkout_phone: '+393331234567', address: { country_iso: 'IT' } } as any;
payloadIt.data.purchase.payment = { type: 'CREDIT_CARD' } as any;
payloadIt.data.purchase.origin = { src: '', sck: '777888999', xcod: '' } as any;
const wIt = await hotmartCall(payloadIt);
const oIt = (await db.select().from(schema.orders)).find((o: any) => o.externalId === 'HP-IT-1');
check('venda IT aceita, sck vira utm_content', wIt.json.ok === true && oIt?.utmContent === '777888999' && oIt?.paymentType === 'cartao');
const purchIt = (await db.select().from(schema.pixelEvents)).filter((r: any) => r.eventName === 'Purchase' && r.externalId === 'HP-IT-1');
check('Purchase IT só no pixel Itália', purchIt.length === 1 && purchIt[0].pixelRefId === it.id);

// Reembolso atualiza o mesmo pedido
const wRef = await hotmartCall(payloadPt('PURCHASE_REFUNDED'));
const oRef = (await db.select().from(schema.orders)).filter((o: any) => o.externalId === 'HP-PT-1');
check('reembolso atualiza status sem duplicar', wRef.json.ok === true && oRef.length === 1 && oRef[0].status === 'reembolsada');

// Hottok: com token cadastrado, header errado é recusado
const [hookPt] = hooks.filter((w: any) => w.platform === 'hotmart');
const { eq } = await import('drizzle-orm');
await db.update(schema.webhooks).set({ token: 'hottok-teste' }).where(eq(schema.webhooks.id, hookPt.id));
const wBad = await hotmartCall(payloadPt('PURCHASE_APPROVED', 'HP-PT-2'), { 'x-hotmart-hottok': 'errado' });
check('hottok errado recusado 401', wBad.status === 401);
const wGood = await hotmartCall(payloadPt('PURCHASE_APPROVED', 'HP-PT-2'), { 'x-hotmart-hottok': 'hottok-teste' });
check('hottok certo aceito', wGood.status === 200 && wGood.json.ok === true);

// Trim: token gravado com espaço/quebra (colado no painel) e header limpo,
// e o inverso, têm que aceitar — 401 por espaço derrubaria venda real.
await db.update(schema.webhooks).set({ token: '  hottok-teste\n' }).where(eq(schema.webhooks.id, hookPt.id));
const wTrimDb = await hotmartCall(payloadPt('PURCHASE_APPROVED', 'HP-PT-3'), { 'x-hotmart-hottok': 'hottok-teste' });
check('hottok com espaço no cadastro aceito (trim)', wTrimDb.status === 200 && wTrimDb.json.ok === true);
const wTrimHeader = await hotmartCall(payloadPt('PURCHASE_APPROVED', 'HP-PT-4'), { 'x-hotmart-hottok': ' hottok-teste ' });
check('hottok com espaço no header aceito (trim)', wTrimHeader.status === 200 && wTrimHeader.json.ok === true);
const wPayloadTok = await hotmartCall({ ...payloadPt('PURCHASE_APPROVED', 'HP-PT-5'), hottok: 'hottok-teste' });
check('hottok no payload aceito', wPayloadTok.status === 200 && wPayloadTok.json.ok === true);
await db.update(schema.webhooks).set({ token: 'hottok-teste' }).where(eq(schema.webhooks.id, hookPt.id));

// Venda de teste não é registrada (regra 22/12: só venda real no painel)
const testPayload = payloadPt('PURCHASE_APPROVED', 'TESTE-HOTMART-1');
testPayload.data.buyer.email = 'teste@teste.venda-ativa';
await hotmartCall(testPayload, { 'x-hotmart-hottok': 'hottok-teste' });
const oTest = (await db.select().from(schema.orders)).find((o: any) => o.externalId === 'TESTE-HOTMART-1');
check('payload de teste não registra pedido', oTest === undefined);

console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
process.exit(failures ? 1 : 0);

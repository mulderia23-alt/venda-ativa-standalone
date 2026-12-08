// Teste do endpoint de webhook da Wiapy contra o servidor local.
// Uso: npm run build:client && npm run dev   (em outro terminal)
//      npm run test:webhook
// Com token: WIAPY_WEBHOOK_TOKEN=segredo123 npm run dev  +  TOKEN=segredo123 npm run test:webhook
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const TOKEN = process.env.TOKEN || '';

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '../tests/fixtures', f), 'utf8'));

async function post(path, body, headers = {}) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, setCookie: res.headers.get('set-cookie') };
}

async function get(path, cookie) {
  const res = await fetch(BASE + path, { headers: cookie ? { Cookie: cookie } : {} });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
const ADMIN_PASSWORD = process.env.DASHBOARD_PASSWORD || 'admin123';
const login = await post('/api/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
check('login no painel', login.status === 200, `HTTP ${login.status}`);
const cookie = login.setCookie?.split(';')[0] || '';
check('cookie de sessão recebido', cookie.length > 0);

// 0b. Eventos de webhook antes (para medir o delta — o servidor persiste entre runs)
const eventsBefore = await get('/api/events?from=2026-12-01&to=2026-12-31', cookie);
const webhookCountBefore = eventsBefore.json?.webhookEvents?.length ?? 0;

const authHeaders = TOKEN ? { Authorization: TOKEN } : {};

// 1. Token errado deve ser rejeitado (só quando o servidor tem token configurado)
if (TOKEN) {
  const bad = await post('/api/webhooks/wiapy', load('wiapy-paid.json'), { Authorization: 'token-errado' });
  check('token errado → 401', bad.status === 401, `HTTP ${bad.status}`);
}

// 2. Pagamento aprovado
const paid = await post('/api/webhooks/wiapy', load('wiapy-paid.json'), authHeaders);
check('webhook paid → 200', paid.status === 200 && paid.json?.ok, JSON.stringify(paid.json));
check('paid cria pedido aprovado', paid.json?.status === 'aprovada', JSON.stringify(paid.json));

// 3. Reenvio do mesmo pagamento → deduplicado (não cria segundo pedido)
const paidAgain = await post('/api/webhooks/wiapy', load('wiapy-paid.json'), authHeaders);
check('reenvio do paid → 200', paidAgain.status === 200, JSON.stringify(paidAgain.json));
check('reenvio devolve o mesmo pedido', paidAgain.json?.orderId === paid.json?.orderId, JSON.stringify(paidAgain.json));

// 4. Pagamento pendente
const unpaid = await post('/api/webhooks/wiapy', load('wiapy-unpaid.json'), authHeaders);
check('webhook unpaid → pedido pendente', unpaid.status === 200 && unpaid.json?.status === 'pendente', JSON.stringify(unpaid.json));

// 5. Carrinho abandonado → 200, sem pedido
const abandoned = await post('/api/webhooks/wiapy', load('wiapy-abandoned.json'), authHeaders);
check('carrinho abandonado → 200 sem pedido', abandoned.status === 200 && abandoned.json?.order === null, JSON.stringify(abandoned.json));

// 6. Cartão recusado → 200, sem pedido
const declined = await post('/api/webhooks/wiapy', load('wiapy-declined.json'), authHeaders);
check('cartão recusado → 200 sem pedido', declined.status === 200 && declined.json?.order === null, JSON.stringify(declined.json));

// 7. Pedidos no painel
const orders = await get('/api/orders?from=2026-12-01&to=2026-12-31', cookie);
const list = orders.json?.orders ?? [];
check('GET /api/orders → 200', orders.status === 200, `HTTP ${orders.status}`);
check('2 pedidos no painel (paid + unpaid)', list.length === 2, `encontrados: ${list.length}`);
const paidOrder = list.find((o) => o.externalId === '680bb49dcc58d1620569cb2e');
check('pedido paid com dados certos', !!paidOrder && paidOrder.product.includes('Galinheiro') && paidOrder.amountCents === 2700 && paidOrder.utmCampaign === 'galinheiro' && paidOrder.email === 'joao.silva@exemplo.com', JSON.stringify(paidOrder));

// 8. Resumo: 1 aprovada, 1 pendente, bruto = 2700 − 40 (taxa) = 2660
const summary = await get('/api/summary?from=2026-12-01&to=2026-12-31', cookie);
const s = summary.json?.summary;
check('resumo: 1 aprovada', s?.salesApproved === 1, JSON.stringify(s));
check('resumo: 1 pendente', s?.salesPending === 1, JSON.stringify(s));
check('resumo: bruto 2660 centavos', s?.grossCents === 2660, `bruto: ${s?.grossCents}`);

// 9. Eventos de webhook registrados (delta de +5 nesta execução)
const events = await get('/api/events?from=2026-12-01&to=2026-12-31', cookie);
const wEvents = events.json?.webhookEvents ?? [];
check('5 novos eventos de webhook registrados', wEvents.length === webhookCountBefore + 5, `antes: ${webhookCountBefore}, agora: ${wEvents.length}`);

console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} TESTE(S) FALHARAM`);
process.exit(failures === 0 ? 0 : 1);

// Teste do layout UTMify: filtros reais do Resumo + opções de filtro.
// Uso: npm run test:layout
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'senha-teste-local';
const { getDb } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { handleDashboardApi } = await import('../server/routes.js');
let failures = 0;
const check = (n: string, c: boolean, e = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${e ? ' — ' + e : ''}`); if (!c) failures++; };
const db = await getDb();
async function call(method: string, url: string, body?: unknown, cookie = '') {
  const cap: any = { status: 200, headers: {}, json: null };
  const res: any = { status(c: number) { cap.status = c; return res; }, setHeader(n: string, v: any) { cap.headers[n] = v; }, json(d: unknown) { cap.json = d; }, end() {} };
  await handleDashboardApi({ method, headers: { host: 'localhost', cookie }, url, body } as any, res);
  return cap;
}
const login = await call('POST', '/api/auth/login', { email: process.env.ADMIN_EMAIL, password: process.env.DASHBOARD_PASSWORD });
const cookie = String(login.headers['Set-Cookie'] ?? '').split(';')[0];
check('login', login.status === 200);
const today = new Date();
// Chavinha: AD4 ligada (só ela aparece); G1 é gasto manual Google, fora do
// escopo Meta — conta desligada/inexistente não aparece no filtro.
await db.insert(schema.adAccounts).values([
  { platform: 'meta', name: 'AD4', accountId: 'act_444', status: 'conectada', source: 'meta', enabled: true, metaStatus: 'Ativa' }
] as any);
await db.insert(schema.orders).values([
  { status: 'aprovada', product: 'Trauma', paymentType: 'pix', amountCents: 2700, date: today, utmSource: 'FB', utmCampaign: 'trauma' },
  { status: 'aprovada', product: 'Salmos', paymentType: 'cartao', amountCents: 2700, date: today, utmSource: 'google', utmCampaign: 'salmos' },
  { status: 'pendente', product: 'Trauma', paymentType: 'pix', amountCents: 2700, date: today, utmSource: 'FB', utmCampaign: 'trauma' }
] as any);
await db.insert(schema.campaignMetrics).values([
  { platform: 'meta', level: 'campaign', accountName: 'AD4', campaignName: 'trauma', date: today, spendCents: 1000, clicks: 10, impressions: 100 },
  { platform: 'google', level: 'campaign', accountName: 'G1', campaignName: 'salmos', date: today, spendCents: 500, clicks: 5, impressions: 50 }
] as any);
const base = '/api/summary?from=2020-01-01&to=2030-01-01';
const all = await call('GET', base, undefined, cookie);
check('sem filtro: só a conta ligada (1 aprovada da AD4)', all.json?.summary?.salesApproved === 1, JSON.stringify(all.json?.summary));
check('filterOptions produtos/fontes/contas (só ligadas)', all.json?.filterOptions?.products?.includes('Trauma') && all.json?.filterOptions?.sources?.includes('FB') && JSON.stringify(all.json?.filterOptions?.accounts) === JSON.stringify(['AD4']));
const byProduct = await call('GET', `${base}&product=Trauma`, undefined, cookie);
check('filtro Produto=Trauma: 1 aprovada', byProduct.json?.summary?.salesApproved === 1);
const byPlatform = await call('GET', `${base}&platform=meta`, undefined, cookie);
check('filtro Plataforma=meta: 1 aprovada, gasto 1000', byPlatform.json?.summary?.salesApproved === 1 && byPlatform.json?.summary?.spendCents === 1000, JSON.stringify(byPlatform.json?.summary));
const byType = await call('GET', `${base}&type=pix`, undefined, cookie);
check('filtro Tipo=pix: 1 aprovada', byType.json?.summary?.salesApproved === 1);
const byAccount = await call('GET', `${base}&account=AD4`, undefined, cookie);
check('filtro Conta=AD4 (ligada): gasto 1000', byAccount.json?.summary?.spendCents === 1000);
const byOff = await call('GET', `${base}&account=G1`, undefined, cookie);
check('filtro Conta=G1 (não ligada): nada aparece', byOff.json?.summary?.spendCents === 0 && byOff.json?.summary?.salesApproved === 0);
check('approvalByPayment presente', Array.isArray(all.json?.approvalByPayment) && all.json.approvalByPayment.length === 4);
console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
process.exit(failures ? 1 : 0);

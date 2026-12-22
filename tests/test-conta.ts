// Teste da chavinha por conta (regra do Marcos, 17/12 20:56, modelo UTMify):
// conta desligada some de Resumo/Meta/filtros; padrão nenhuma ligada =
// dashboard vazio; ligar uma mostra só ela; campanha pausada da conta ligada
// continua aparecendo.
// Uso: npm run test:conta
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

// Duas contas conectadas, as duas DESLIGADAS (padrão).
await db.insert(schema.adAccounts).values([
  { platform: 'meta', name: 'AD2', accountId: 'act_222', status: 'conectada', source: 'meta', enabled: false, metaStatus: 'Ativa' },
  { platform: 'meta', name: 'AD4', accountId: 'act_444', status: 'conectada', source: 'meta', enabled: false, metaStatus: 'Ativa' }
] as any);
// Campanhas das duas contas (uma pausada dentro da AD2) + vendas das duas.
await db.insert(schema.campaignMetrics).values([
  { platform: 'meta', level: 'campaign', accountName: 'AD2', metaAccountId: 'act_222', metaId: 'c2a', campaignName: 'camp-ad2', date: today, status: 'ativo', spendCents: 1000, clicks: 16, impressions: 400 },
  { platform: 'meta', level: 'campaign', accountName: 'AD2', metaAccountId: 'act_222', metaId: 'c2b', campaignName: 'camp-ad2-pausada', date: today, status: 'pausado', spendCents: 500, clicks: 4, impressions: 100 },
  { platform: 'meta', level: 'campaign', accountName: 'AD4', metaAccountId: 'act_444', metaId: 'c4a', campaignName: 'camp-ad4', date: today, status: 'ativo', spendCents: 9000, clicks: 90, impressions: 900 }
] as any);
await db.insert(schema.orders).values([
  { status: 'aprovada', product: 'Trauma', paymentType: 'pix', amountCents: 2700, date: today, utmSource: 'FB', utmCampaign: 'camp-ad2' },
  { status: 'aprovada', product: 'Salmos', paymentType: 'pix', amountCents: 2700, date: today, utmSource: 'FB', utmCampaign: 'camp-ad4' },
  { status: 'aprovada', product: 'Trauma', paymentType: 'pix', amountCents: 2700, date: today, utmSource: '', utmCampaign: '' }
] as any);

const range = 'from=2020-01-01&to=2030-01-01';
// 1) Padrão: nenhuma ligada = dashboard vazio honesto.
const s0 = await call('GET', `/api/summary?${range}`, undefined, cookie);
check('padrão vazio: hasEnabledAccount=false', s0.json?.hasEnabledAccount === false);
check('padrão vazio: 0 vendas, gasto 0', s0.json?.summary?.salesApproved === 0 && s0.json?.summary?.spendCents === 0, JSON.stringify(s0.json?.summary));
check('padrão vazio: filtro de contas vazio', (s0.json?.filterOptions?.accounts ?? []).length === 0);
check('padrão vazio: funil zerado', s0.json?.metaFunnel?.clicks === 0 && s0.json?.metaFunnel?.ordersApproved === 0);
const p0 = await call('GET', `/api/platform?platform=meta&level=campaign&${range}`, undefined, cookie);
check('padrão vazio: Meta sem linhas', (p0.json?.rows ?? []).length === 0 && p0.json?.hasEnabledAccount === false);

// 2) Liga só a AD2 (pela API da chavinha, como na tela Integrações).
const t = await call('POST', '/api/meta/accounts/toggle', { accountId: 'act_222', enabled: true }, cookie);
check('ligar AD2', t.status === 200 && t.json?.account?.enabled === true, JSON.stringify(t.json));
const s1 = await call('GET', `/api/summary?${range}`, undefined, cookie);
check('só AD2: venda da AD2 + sem UTM (a da AD4 fora)', s1.json?.summary?.salesApproved === 2 && s1.json?.noUtmSales === 1, JSON.stringify(s1.json?.summary));
const s1f = await call('GET', `/api/summary?${range}&account=AD2`, undefined, cookie);
check('filtro AD2: só a venda da AD2 (sem UTM sai)', s1f.json?.summary?.salesApproved === 1);
check('só AD2: gasto 1500 (1000+500, sem os 9000 da AD4)', s1.json?.summary?.spendCents === 1500);
check('só AD2: filtro lista só AD2', JSON.stringify(s1.json?.filterOptions?.accounts) === JSON.stringify(['AD2']));
check('só AD2: funil cliques 20', s1.json?.metaFunnel?.clicks === 20, JSON.stringify(s1.json?.metaFunnel));
const p1 = await call('GET', `/api/platform?platform=meta&level=campaign&${range}`, undefined, cookie);
const names1 = (p1.json?.rows ?? []).map((r: any) => r.campaignName).sort();
check('só AD2: Meta mostra as 2 campanhas da AD2 (ativa + pausada) + linha sem UTM da venda sem atribuição', JSON.stringify([...names1].sort()) === JSON.stringify(['camp-ad2', 'camp-ad2-pausada', 'sem UTM']), JSON.stringify(names1));
check('só AD2: campanha pausada continua com toggle/status', (p1.json?.rows ?? []).some((r: any) => r.campaignName === 'camp-ad2-pausada' && r.status === 'pausado'));
// Filtro pedindo a conta desligada não traz nada dela.
const sOff = await call('GET', `/api/summary?${range}&account=AD4`, undefined, cookie);
check('filtro conta desligada AD4: nada', sOff.json?.summary?.salesApproved === 0 && sOff.json?.summary?.spendCents === 0);

// 3) Desliga a AD2 de novo: volta ao vazio (persistência da chavinha).
await call('POST', '/api/meta/accounts/toggle', { accountId: 'act_222', enabled: false }, cookie);
const s2 = await call('GET', `/api/summary?${range}`, undefined, cookie);
check('desligou tudo: vazio de novo', s2.json?.hasEnabledAccount === false && s2.json?.summary?.spendCents === 0);

console.log(failures ? `\n${failures} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
process.exit(failures ? 1 : 0);

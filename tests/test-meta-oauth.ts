// Teste do OAuth do Meta Ads (login com o Facebook) + toggles de conta.
// Usa o banco em memória (pg-mem) — sem Meta real, sem Neon.
// O fetch da Graph API é substituído por um mock com fixtures realistas.
// Uso: npm run test:oauth
process.env.USE_PG_MEM = '1';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'mulder.ia23@gmail.com';
process.env.DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || 'admin123';
process.env.META_APP_ID = 'APP_ID_FAKE_SOMENTE_PARA_TESTE';
process.env.META_APP_SECRET = 'SECRET_FAKE_SOMENTE_PARA_TESTE';

const { getDb } = await import('../server/db/client.js');
const schema = await import('../server/db/schema.js');
const { eq, and, sql } = await import('drizzle-orm');
const metaAds = await import('../server/lib/metaAds.js');
const metaOAuth = await import('../server/lib/metaOAuth.js');
const { handleDashboardApi } = await import('../server/routes.js');

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}

const db = await getDb();

// ---------------------------------------------------------- harness HTTP
interface Captured {
  status: number;
  headers: Record<string, string | string[]>;
  json: any;
  ended: string | null;
}
function makeRes(): { res: any; cap: Captured } {
  const cap: Captured = { status: 200, headers: {}, json: null, ended: null };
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
      cap.ended = JSON.stringify(data);
    },
    end(data?: string) {
      cap.ended = data ?? '';
    }
  };
  return { res, cap };
}

async function callApi(
  method: string,
  url: string,
  body?: unknown,
  cookie?: string
): Promise<Captured> {
  const { res, cap } = makeRes();
  const req: any = {
    method,
    headers: { host: 'localhost:3000', cookie: cookie ?? '' },
    url,
    body
  };
  await handleDashboardApi(req, res);
  return cap;
}

function sessionCookieFrom(cap: Captured): string {
  const raw = cap.headers['Set-Cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return String(first ?? '').split(';')[0];
}

// ---------------------------------------------------------- mock da Meta
let adAccountsFixture: Array<{ id: string; name: string; account_status: number }> = [
  { id: '111', name: 'Conta A — Principal', account_status: 1 },
  { id: '222', name: 'Conta B — Testes', account_status: 1 },
  { id: '333', name: 'Conta C — Antiga', account_status: 2 }
];

(globalThis as any).fetch = (async (input: any) => {
  const url = String(input);
  let payload: unknown;
  let ok = true;
  if (url.includes('oauth/access_token') && url.includes('grant_type=fb_exchange_token')) {
    payload = { access_token: 'LONG_LIVED_FAKE_TOKEN', expires_in: 5184000 };
  } else if (url.includes('oauth/access_token') && url.includes('code=')) {
    payload = { access_token: 'SHORT_LIVED_FAKE_TOKEN', expires_in: 3600 };
  } else if (url.includes('/me/adaccounts')) {
    payload = { data: adAccountsFixture };
  } else if (url.includes('/me?')) {
    payload = { id: 'fb-user-1', name: 'Leandro Siqueira' };
  } else {
    ok = false;
    payload = { error: { code: 1, message: `URL não mockada no teste: ${url}` } };
  }
  return { ok, status: ok ? 200 : 400, json: async () => payload };
}) as typeof fetch;

// ---------------------------------------------------------- login
const loginCap = await callApi('POST', '/api/auth/login', {
  email: 'mulder.ia23@gmail.com',
  password: 'admin123'
});
check('login local OK', loginCap.status === 200 && loginCap.json?.ok === true, `status=${loginCap.status}`);
const session = sessionCookieFrom(loginCap);
check('sessão criada (cookie va_session)', session.startsWith('va_session='), session.slice(0, 20));

// ---------------------------------------------------------- unidade: OAuth
const startUrl = metaOAuth.buildOAuthStartUrl('https://venda-ativa-standalone.vercel.app', 'STATE123');
check(
  'URL de login: facebook dialog v21.0, client_id, redirect_uri, scope ads_read+ads_management, state',
  startUrl.startsWith('https://www.facebook.com/v21.0/dialog/oauth') &&
    startUrl.includes('client_id=APP_ID_FAKE_SOMENTE_PARA_TESTE') &&
    startUrl.includes('redirect_uri=https%3A%2F%2Fvenda-ativa-standalone.vercel.app%2Fapi%2Fmeta%2Foauth%2Fcallback') &&
    startUrl.includes('scope=ads_read%2Cads_management') &&
    startUrl.includes('state=STATE123'),
  startUrl
);
const st1 = metaOAuth.makeOAuthState();
const st2 = metaOAuth.makeOAuthState();
check('state aleatório (48 hex, único)', /^[0-9a-f]{48}$/.test(st1) && st1 !== st2);
check('statesMatch: igual ok, diferente/null não', metaOAuth.statesMatch('abc', 'abc') && !metaOAuth.statesMatch('abc', 'abd') && !metaOAuth.statesMatch(null, 'abc'));
check(
  'tokenExpiryInfo: passado=expirado, +3d=expirando, +30d=ok, null=sem aviso',
  metaOAuth.tokenExpiryInfo(new Date(Date.now() - 1000)).tokenExpired === true &&
    metaOAuth.tokenExpiryInfo(new Date(Date.now() + 3 * 86400000)).tokenExpiringSoon === true &&
    metaOAuth.tokenExpiryInfo(new Date(Date.now() + 30 * 86400000)).tokenExpired === false &&
    metaOAuth.tokenExpiryInfo(new Date(Date.now() + 30 * 86400000)).tokenExpiringSoon === false &&
    metaOAuth.tokenExpiryInfo(null).expiresAt === null
);
check(
  'accountStatusLabel: 1=Ativa, 2=Desabilitada, 7=Em revisão',
  metaAds.accountStatusLabel(1) === 'Ativa' &&
    metaAds.accountStatusLabel(2) === 'Desabilitada' &&
    metaAds.accountStatusLabel(7) === 'Em revisão'
);

const fakeFetch = (async (input: any) => {
  const url = String(input);
  const payload = url.includes('grant_type=fb_exchange_token')
    ? { access_token: 'LONG_FAKE', expires_in: 5184000 }
    : { access_token: 'SHORT_FAKE', expires_in: 3600 };
  return { ok: true, status: 200, json: async () => payload };
}) as typeof fetch;
const shortTok = await metaOAuth.exchangeCodeForToken('CODE_FAKE', 'https://x/callback', fakeFetch);
check('exchange code → token curto', shortTok.accessToken === 'SHORT_FAKE' && shortTok.expiresInSeconds === 3600);
const longTok = await metaOAuth.exchangeForLongLivedToken('SHORT_FAKE', fakeFetch);
check('exchange fb_exchange_token → token longo (~60d)', longTok.accessToken === 'LONG_FAKE' && longTok.expiresInSeconds === 5184000);

// ---------------------------------------------------------- rota: sem login
const noAuth = await callApi('GET', '/meta/oauth/start');
check('OAuth start sem login → 401', noAuth.status === 401, `status=${noAuth.status}`);

// ---------------------------------------------------------- rota: start
const startCap = await callApi('GET', '/meta/oauth/start', undefined, session);
check('OAuth start com login → 302 p/ facebook dialog', startCap.status === 302 && String(startCap.headers.Location ?? '').startsWith('https://www.facebook.com/v21.0/dialog/oauth'), `status=${startCap.status}`);
const locationUrl = new URL(String(startCap.headers.Location));
const oauthState = locationUrl.searchParams.get('state') ?? '';
check('start devolve state na URL e no cookie', oauthState.length === 48 && String(startCap.headers['Set-Cookie'] ?? '').includes('va_meta_oauth_state='));
const stateCookie = `va_meta_oauth_state=${encodeURIComponent(oauthState)}`;

// ---------------------------------------------------------- rota: callback state errado
const badState = await callApi(
  'GET',
  '/meta/oauth/callback?code=CODE_FAKE&state=estado_errado',
  undefined,
  stateCookie
);
check(
  'callback com state diferente → 302 p/ ?meta=erro (nada salvo)',
  badState.status === 302 && String(badState.headers.Location ?? '').startsWith('/?meta=erro'),
  `status=${badState.status} loc=${badState.headers.Location}`
);
const connsAfterBad = await db.select().from(schema.metaConnections);
check('state errado não criou conexão', connsAfterBad.length === 0);

// ---------------------------------------------------------- rota: callback OK (3 contas)
const okCb = await callApi(
  'GET',
  `/meta/oauth/callback?code=CODE_FAKE&state=${oauthState}`,
  undefined,
  stateCookie
);
check(
  'callback com state certo → 302 p/ ?meta=conectado (sem token na URL)',
  okCb.status === 302 &&
    String(okCb.headers.Location ?? '') === '/?meta=conectado' &&
    !String(okCb.headers.Location ?? '').includes('FAKE_TOKEN'),
  `status=${okCb.status} loc=${okCb.headers.Location}`
);
const [conn] = await db.select().from(schema.metaConnections);
check(
  'conexão salva: OAuth, perfil, token longo, validade ~60d',
  !!conn &&
    conn.authType === 'oauth' &&
    conn.profileName === 'Leandro Siqueira' &&
    conn.facebookUserId === 'fb-user-1' &&
    conn.accessToken === 'LONG_LIVED_FAKE_TOKEN' &&
    !!conn.tokenExpiresAt &&
    Math.abs(new Date(conn.tokenExpiresAt).getTime() - (Date.now() + 5184000 * 1000)) < 60000,
  JSON.stringify(conn)
);
const metaRows = await db
  .select()
  .from(schema.adAccounts)
  .where(eq(schema.adAccounts.source, 'meta'));
check('3 contas vindas da Meta (source=meta)', metaRows.length === 3, `rows=${metaRows.length}`);
check(
  'várias contas → todas nascem DESLIGADAS (usuário escolhe)',
  metaRows.every((r) => r.enabled === false),
  JSON.stringify(metaRows.map((r) => [r.accountId, r.enabled]))
);
check(
  'status da Meta: Ativa/Ativa/Desabilitada',
  metaRows.find((r) => r.accountId === 'act_111')?.metaStatus === 'Ativa' &&
    metaRows.find((r) => r.accountId === 'act_222')?.metaStatus === 'Ativa' &&
    metaRows.find((r) => r.accountId === 'act_333')?.metaStatus === 'Desabilitada',
  JSON.stringify(metaRows.map((r) => [r.accountId, r.metaStatus]))
);

// ---------------------------------------------------------- rota: connection + accounts
const connCap = await callApi('GET', '/meta/connection', undefined, session);
check(
  'GET /meta/connection: perfil + 3 contas + expiração, SEM o token',
  connCap.status === 200 &&
    connCap.json?.connection?.authType === 'oauth' &&
    connCap.json?.connection?.profileName === 'Leandro Siqueira' &&
    connCap.json?.connection?.accessTokenSet === true &&
    connCap.json?.connection?.tokenExpired === false &&
    connCap.json?.connection?.tokenExpiringSoon === false &&
    Array.isArray(connCap.json?.connection?.accounts) &&
    connCap.json.connection.accounts.length === 3 &&
    !JSON.stringify(connCap.json).includes('LONG_LIVED_FAKE_TOKEN'),
  JSON.stringify(connCap.json)?.slice(0, 300)
);
const accCap = await callApi('GET', '/meta/accounts', undefined, session);
check(
  'GET /meta/accounts: 3 contas com id, nome, status e toggle',
  accCap.status === 200 &&
    accCap.json?.accounts?.length === 3 &&
    accCap.json.accounts.every((a: any) => a.accountId && a.name && a.metaStatus && typeof a.enabled === 'boolean'),
  JSON.stringify(accCap.json)?.slice(0, 300)
);

// ---------------------------------------------------------- rota: toggle + ativar todas
const togCap = await callApi('POST', '/meta/accounts/toggle', { accountId: 'act_111', enabled: true }, session);
check('toggle liga a conta A', togCap.status === 200 && togCap.json?.account?.enabled === true, `status=${togCap.status}`);
const [rowA] = await db
  .select()
  .from(schema.adAccounts)
  .where(eq(schema.adAccounts.accountId, 'act_111'));
check('toggle persistido no banco', rowA.enabled === true);
const tog404 = await callApi('POST', '/meta/accounts/toggle', { accountId: 'act_999', enabled: true }, session);
check('toggle de conta inexistente → 404', tog404.status === 404, `status=${tog404.status}`);
const allCap = await callApi('POST', '/meta/accounts/enable-all', { enabled: true }, session);
check('ativar todas: 3 atualizadas', allCap.status === 200 && allCap.json?.updated === 3, JSON.stringify(allCap.json));
const allRows = await db.select().from(schema.adAccounts).where(eq(schema.adAccounts.source, 'meta'));
check('ativar todas: todas ligadas', allRows.every((r) => r.enabled === true));

// ---------------------------------------------------------- token expirado
const [connRow] = await db.select().from(schema.metaConnections);
await db
  .update(schema.metaConnections)
  .set({ tokenExpiresAt: new Date(Date.now() - 1000) })
  .where(eq(schema.metaConnections.id, connRow.id));
const expCap = await callApi('GET', '/meta/connection', undefined, session);
check('token vencido → tokenExpired true', expCap.json?.connection?.tokenExpired === true);
await db
  .update(schema.metaConnections)
  .set({ tokenExpiresAt: new Date(Date.now() + 3 * 86400000) })
  .where(eq(schema.metaConnections.id, connRow.id));
const soonCap = await callApi('GET', '/meta/connection', undefined, session);
check('token a 3 dias → tokenExpiringSoon true', soonCap.json?.connection?.tokenExpiringSoon === true);
await db
  .update(schema.metaConnections)
  .set({ tokenExpiresAt: new Date(Date.now() + 30 * 86400000) })
  .where(eq(schema.metaConnections.id, connRow.id));

// ---------------------------------------------------------- 1 conta → nasce ligada
await db.delete(schema.metaConnections);
await db.delete(schema.adAccounts);
adAccountsFixture = [{ id: '777', name: 'Conta Única', account_status: 1 }];
const start2 = await callApi('GET', '/meta/oauth/start', undefined, session);
const state2 = new URL(String(start2.headers.Location)).searchParams.get('state') ?? '';
const cb2 = await callApi(
  'GET',
  `/meta/oauth/callback?code=CODE_FAKE&state=${state2}`,
  undefined,
  `va_meta_oauth_state=${encodeURIComponent(state2)}`
);
check('callback 1 conta → conectado', cb2.status === 302 && String(cb2.headers.Location) === '/?meta=conectado');
const singleRows = await db.select().from(schema.adAccounts).where(eq(schema.adAccounts.source, 'meta'));
check(
  'perfil com 1 conta → ela nasce LIGADA',
  singleRows.length === 1 && singleRows[0].enabled === true && singleRows[0].accountId === 'act_777',
  JSON.stringify(singleRows)
);

// ---------------------------------------------------------- registro manual não entra
await db.insert(schema.adAccounts).values({
  platform: 'meta',
  name: 'Galinheiro [AD4]',
  accountId: 'act_1230864318767039',
  status: 'conectada',
  source: 'manual',
  enabled: true, // mesmo ligado à força, não pode entrar no sync nem na lista
  metaStatus: ''
});
const connCap2 = await callApi('GET', '/meta/connection', undefined, session);
check(
  'registro manual NÃO aparece na lista de contas da conexão',
  Array.isArray(connCap2.json?.connection?.accounts) &&
    !connCap2.json.connection.accounts.some((a: any) => a.accountId === 'act_1230864318767039'),
  JSON.stringify(connCap2.json?.connection?.accounts)
);

// ---------------------------------------------------------- sync só com contas ligadas
const mockClient: metaAds.MetaClient = {
  testConnection: async (_token, adAccountId) => ({
    accountName: `Conta-${adAccountId}`,
    accountStatus: '1',
    currency: 'BRL'
  }),
  fetchProfile: async () => ({ id: 'fb-user-1', name: 'Leandro Siqueira' }),
  listAdAccounts: async () => [],
  listCampaigns: async (_token, adAccountId) => [
    { id: `${adAccountId}-c1`, name: `campanha-${adAccountId}`, status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 1000, lifetimeBudgetCents: 0 }
  ],
  listAdsets: async () => [],
  listAds: async () => [],
  getInsights: async (_token, adAccountId, level) => {
    if (level === 'account') return [{ date: '2026-12-07', spendCents: 1000, impressions: 100, clicks: 10 }];
    if (level === 'campaign')
      return [{ date: '2026-12-07', campaignId: `${adAccountId}-c1`, campaignName: `campanha-${adAccountId}`, spendCents: 1000, impressions: 100, clicks: 10 }];
    return [];
  },
  getObjectState: async (_token, metaId) => ({ id: metaId, name: 'obj', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 1000, lifetimeBudgetCents: 0 }),
  updateStatus: async (_token, metaId, status) => ({ id: metaId, name: 'obj', status, effectiveStatus: status, dailyBudgetCents: 1000, lifetimeBudgetCents: 0 }),
  updateDailyBudget: async (_token, metaId, cents) => ({ id: metaId, name: 'obj', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: cents, lifetimeBudgetCents: 0 }),
  updateLifetimeBudget: async (_token, metaId, cents) => ({ id: metaId, name: 'obj', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetCents: 0, lifetimeBudgetCents: cents })
};

// Estado do sync: conexão OAuth + 2 contas ligadas + 1 desligada + manual.
await db.delete(schema.metaConnections);
await db.delete(schema.adAccounts);
await db.insert(schema.metaConnections).values({
  platform: 'meta',
  adAccountId: '',
  accessToken: 'TOKEN_FAKE_SOMENTE_PARA_TESTE',
  accountName: 'Leandro Siqueira',
  status: 'conectada',
  facebookUserId: 'fb-user-1',
  profileName: 'Leandro Siqueira',
  authType: 'oauth'
});
await db.insert(schema.adAccounts).values([
  { platform: 'meta', name: 'Conta A', accountId: 'act_111', status: 'conectada', source: 'meta', enabled: true, metaStatus: 'Ativa' },
  { platform: 'meta', name: 'Conta B', accountId: 'act_222', status: 'conectada', source: 'meta', enabled: true, metaStatus: 'Ativa' },
  { platform: 'meta', name: 'Conta C', accountId: 'act_333', status: 'conectada', source: 'meta', enabled: false, metaStatus: 'Desabilitada' },
  { platform: 'meta', name: 'Galinheiro [AD4]', accountId: 'act_1230864318767039', status: 'conectada', source: 'manual', enabled: true, metaStatus: '' }
]);

const sync1 = await metaAds.syncMetaAds(db, { from: '2026-12-07', to: '2026-12-07' }, mockClient);
check('sync multi-conta: 2 contas sincronizadas', sync1.accounts === 2, JSON.stringify(sync1));
const syncedNames = (
  await db
    .select({ n: schema.campaignMetrics.accountName })
    .from(schema.campaignMetrics)
    .where(eq(schema.campaignMetrics.isDemo, false))
).map((r) => r.n);
const uniqNames = [...new Set(syncedNames)];
check(
  'conta desligada e registro manual NÃO sincronizam',
  uniqNames.length === 2 && uniqNames.includes('Conta-act_111') && uniqNames.includes('Conta-act_222'),
  JSON.stringify(uniqNames)
);

// Liga a conta C → próximo sync inclui ela.
await db
  .update(schema.adAccounts)
  .set({ enabled: true })
  .where(eq(schema.adAccounts.accountId, 'act_333'));
const sync2 = await metaAds.syncMetaAds(db, { from: '2026-12-07', to: '2026-12-07' }, mockClient);
check('após ligar a conta C: 3 contas sincronizadas', sync2.accounts === 3, JSON.stringify(sync2));
const names2 = [
  ...new Set(
    (
      await db
        .select({ n: schema.campaignMetrics.accountName })
        .from(schema.campaignMetrics)
        .where(eq(schema.campaignMetrics.isDemo, false))
    ).map((r) => r.n)
  )
];
check('conta C aparece após o toggle', names2.includes('Conta-act_333'), JSON.stringify(names2));

// ---------------------------------------------------------- OAuth sem config
const savedId = process.env.META_APP_ID;
const savedSecret = process.env.META_APP_SECRET;
delete process.env.META_APP_ID;
delete process.env.META_APP_SECRET;
const noCfg = await callApi('GET', '/meta/oauth/start', undefined, session);
check(
  'OAuth sem META_APP_ID/SECRET → 400 em pt-BR (nada quebrado)',
  noCfg.status === 400 && String(noCfg.json?.error ?? '').includes('não está configurado'),
  `status=${noCfg.status} err=${noCfg.json?.error}`
);
process.env.META_APP_ID = savedId;
process.env.META_APP_SECRET = savedSecret;

console.log(failures === 0 ? '\nTODOS OS TESTES PASSARAM' : `\n${failures} TESTE(S) FALHARAM`);
process.exit(failures === 0 ? 0 : 1);

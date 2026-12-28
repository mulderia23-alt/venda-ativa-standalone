// Conexão com o banco.
// Produção (Vercel): Postgres via DATABASE_URL (Neon free tier), com migração
// automática na primeira requisição (drizzle migrate).
// Desenvolvimento/teste local: USE_PG_MEM=1 usa um Postgres em memória (pg-mem)
// e aplica os SQLs de ./drizzle na mão — sem precisar de banco real.
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { newDb } from 'pg-mem';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.js';
import { eq, or, sql } from 'drizzle-orm';
import { hashPassword, adminEmail, dashboardPassword } from '../lib/auth.js';
import { isTestEvent, isTestOrder } from '../lib/realData.js';

export type DB = NodePgDatabase<typeof schema>;

let dbInstance: DB | null = null;
let dbInitPromise: Promise<DB> | null = null;
let migrated = false;

// Causa real de um erro de banco, sem vazar credencial: o Drizzle embrulha
// tudo em "Failed query: ..." e esconde o erro do Postgres em `cause`
// (ex.: SQLSTATE 53000 = cota do Neon free estourada, compute suspenso).
// Sem isto, login/webhook/cron só mostravam a query e ninguém sabia o motivo.
export function dbErrorDetail(e: unknown): string {
  const err = e as Error & { cause?: unknown; code?: string };
  const cause = err?.cause as (Error & { code?: string }) | undefined;
  const parts: string[] = [];
  if (cause?.code) parts.push(`[${cause.code}]`);
  else if (err?.code) parts.push(`[${err.code}]`);
  const causeMsg = cause?.message?.trim();
  if (causeMsg) parts.push(causeMsg);
  else if (err?.message) parts.push(err.message.split('\n')[0]);
  return parts.join(' ').replace(/postgres(ql)?:\/\/[^\s'"]+/gi, 'postgres://***') || 'erro de banco desconhecido';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Retry curto com backoff para falha transitória (compute do Neon acordando
// do scale-to-zero, conexão derrubada). Erro de cota/credencial não melhora
// com retry — mas 2 tentativas extras custam pouco e cobrem o cold start.
async function withRetry<T>(label: string, fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      console.error(`[venda-ativa] ${label} tentativa ${i + 1}/${tries} falhou:`, dbErrorDetail(e));
      if (i < tries - 1) await sleep(600 * 2 ** i);
    }
  }
  throw last;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../../drizzle');

export async function getDb(): Promise<DB> {
  if (dbInstance) return dbInstance;
  // Requisições simultâneas no cold start compartilham a mesma inicialização
  // (antes cada uma abria pool próprio e disputava conexão/migração).
  if (!dbInitPromise) {
    dbInitPromise = initDb().catch((e) => {
      // Falha de inicialização NÃO envenena a instância: a próxima requisição
      // tenta de novo (antes dbInstance ficava setado mesmo com o banco fora,
      // e seed/migração nunca rodavam de novo naquela instância).
      dbInitPromise = null;
      migrated = false;
      throw new Error(`Banco indisponível: ${dbErrorDetail(e)}`);
    });
  }
  return dbInitPromise;
}

async function initDb(): Promise<DB> {
  if (process.env.USE_PG_MEM === '1') {
    dbInstance = await initPgMem();
    return dbInstance;
  }

  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    throw new Error(
      'DATABASE_URL não configurada. Crie o banco Postgres gratuito e cadastre a variável (veja README.md).'
    );
  }
  // Remove sslmode da URL: o pool abaixo já define SSL explicitamente e o
  // pg-connection-string novo trata sslmode=require como verify-full, o que
  // derruba a conexão em bancos com certificado fora da cadeia pública
  // (ex.: Prisma Postgres). Sem o parâmetro, vale o ssl do Pool.
  const url = rawUrl.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '');
  // Pool enxuto para serverless + Neon free: poucas conexões por instância,
  // timeout de conexão folgado para o compute acordar do scale-to-zero,
  // idle curto para soltar conexão (e deixar o compute dormir, poupando a
  // cota mensal de CU-hours) e handler de erro para cliente ocioso derrubado
  // não matar o processo.
  const pool = new Pool({
    connectionString: url,
    ssl: { rejectUnauthorized: false },
    max: 3,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000,
    keepAlive: true,
    query_timeout: 20000
  });
  pool.on('error', (e) => console.error('[venda-ativa] erro em conexão ociosa do pool:', dbErrorDetail(e)));
  const db = drizzle(pool, { schema });

  if (!migrated) {
    // Ping com retry antes de tudo: se o banco está fora (cota/suspensão),
    // falha rápido com a causa real em vez de meia dúzia de queries mortas.
    await withRetry('ping do banco', () => pool.query('select 1'));
    migrated = true;
    try {
      // Antes da migração: mescla duplicatas de campaign_metrics (mesma
      // plataforma/nível/nomes/data), para o índice único da 0002 não falhar
      // em bancos que já tenham duplicatas de gasto manual. Em banco novo a
      // tabela ainda não existe — o erro é esperado e ignorado.
      await dedupeCampaignMetrics(db);
    } catch (e) {
      console.error('[venda-ativa] dedupe ignorado:', dbErrorDetail(e));
    }
    try {
      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    } catch (e) {
      // Se a pasta de migrações não existir (ex.: deploy manual), segue — o erro
      // real aparecerá nas queries e o README orienta rodar `npm run db:migrate`.
      console.error('[venda-ativa] migrate falhou:', dbErrorDetail(e));
    }
    await withRetry('seed inicial', () => seedIfEmpty(db));
    await cleanupTestData(db).catch((e) =>
      console.error('[venda-ativa] limpeza de testes falhou:', dbErrorDetail(e))
    );
  }
  dbInstance = db;
  return db;
}

// Mescla linhas duplicadas de campaign_metrics (mesma plataforma/nível/
// nomes/data — ex.: dois gastos manuais da mesma campanha no mesmo dia):
// soma os valores na linha sobrevivente e apaga as demais, para o índice
// único da migração 0002 não falhar. Feito em TypeScript (e não em SQL)
// porque o banco de dev (pg-mem) não resolve subconsultas correlacionadas
// em UPDATE/DELETE. A sobrevivente é a linha real mais antiga (ou a demo
// mais antiga, se o grupo só tiver demos) — um gasto real nunca é absorvido
// por uma demo. Retorna quantas linhas foram removidas.
export async function dedupeCampaignMetrics(db: DB): Promise<number> {
  const rows = await db.select().from(schema.campaignMetrics);
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = [
      r.platform,
      r.level,
      r.accountName,
      r.campaignName,
      r.adsetName,
      r.adName,
      new Date(r.date).getTime()
    ].join('|');
    const g = groups.get(key) ?? [];
    g.push(r);
    groups.set(key, g);
  }
  let removed = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => a.id - b.id);
    const survivor = sorted.find((r) => !r.isDemo) ?? sorted[0];
    const others = sorted.filter((r) => r.id !== survivor.id);
    const sum = (f: 'spendCents' | 'impressions' | 'clicks' | 'initiateCheckout') =>
      group.reduce((acc, r) => acc + (r[f] ?? 0), 0);
    await db
      .update(schema.campaignMetrics)
      .set({
        spendCents: sum('spendCents'),
        impressions: sum('impressions'),
        clicks: sum('clicks'),
        initiateCheckout: sum('initiateCheckout')
      })
      .where(eq(schema.campaignMetrics.id, survivor.id));
    for (const r of others) {
      await db.delete(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, r.id));
    }
    removed += others.length;
  }
  return removed;
}

async function initPgMem(): Promise<DB> {
  const mem = newDb();
  const pg = mem.adapters.createPg();
  // Compatibilidade Drizzle ↔ pg-mem (só para teste local):
  // o Drizzle sempre envia `rowMode: 'array'` + um objeto `types` (getTypeParser)
  // em toda query, e o pg-mem não suporta nenhum dos dois. O wrapper remove
  // esses campos e converte as linhas-objeto do pg-mem em arrays na ordem das
  // colunas (Object.values preserva a ordem do SELECT), que é o que o Drizzle
  // espera no modo array. Em produção (Neon) isso não existe — o pg real
  // suporta tudo nativamente.
  function stripConfig(textOrConfig: any): { config: any; arrayMode: boolean } {
    if (textOrConfig && typeof textOrConfig === 'object') {
      const { types: _types, rowMode, ...rest } = textOrConfig;
      return { config: rest, arrayMode: rowMode === 'array' };
    }
    return { config: textOrConfig, arrayMode: false };
  }
  function toArrayRows(result: any, arrayMode: boolean): any {
    if (!arrayMode || !result || !Array.isArray(result.rows)) return result;
    return { ...result, rows: result.rows.map((row: any) => Object.values(row)) };
  }
  class PgMemPool extends pg.Pool {
    async query(textOrConfig: any, values?: any): Promise<any> {
      const { config, arrayMode } = stripConfig(textOrConfig);
      const result = await super.query(config, values);
      return toArrayRows(result, arrayMode);
    }
    async connect(): Promise<any> {
      const client = await super.connect();
      const origQuery = client.query.bind(client);
      client.query = ((textOrConfig: any, values?: any) => {
        const { config, arrayMode } = stripConfig(textOrConfig);
        const p = origQuery(config, values);
        return p instanceof Promise ? p.then((r: any) => toArrayRows(r, arrayMode)) : p;
      }) as typeof client.query;
      return client;
    }
  }
  const pool = new PgMemPool() as any;
  const db = drizzle(pool, { schema });

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  if (files.length === 0) {
    throw new Error('Nenhuma migração SQL encontrada em ./drizzle — rode `npm run db:generate`.');
  }
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8');
    for (const stmt of sql.split('--> statement-breakpoint')) {
      const s = stmt.trim();
      if (s) await pool.query(s);
    }
  }
  await seedIfEmpty(db);
  await cleanupTestData(db).catch(() => undefined);
  return db;
}


// Limpeza idempotente de teste/demonstração (regra do Marcos, 22/12/2026:
// só venda real registrada/contando). Roda na inicialização (cold start) e
// apaga apenas marcadores explícitos de teste/demo — pedidos, eventos do
// pixel (incl. Purchase do pedido de teste), métricas/despesas demo e a
// conta act_demo. Venda real nunca casa com o critério estreito de
// server/lib/realData.ts. Retorna as contagens removidas.
export async function cleanupTestData(db: DB): Promise<{
  orders: number;
  pixelEvents: number;
  campaignMetrics: number;
  expenses: number;
  adAccounts: number;
}> {
  // Só as linhas candidatas (marcadores explícitos), nunca a tabela inteira:
  // varrer orders/pixel_events a cada cold start queimava a cota mensal do
  // Neon free (compute + transferência) e ajudou a derrubar o painel em
  // 27/12. O filtro fino continua sendo isTestOrder/isTestEvent em memória.
  const candidateOrders = await db
    .select()
    .from(schema.orders)
    .where(
      or(
        eq(schema.orders.isDemo, true),
        sql`lower(${schema.orders.email}) like '%@exemplo.com'`,
        sql`lower(${schema.orders.email}) like '%@teste.venda-ativa'`,
        sql`lower(${schema.orders.email}) in ('teste+wiapy@venda-ativa.com', 'teste@teste.venda-ativa')`,
        sql`${schema.orders.externalId} like 'TESTE-%'`,
        sql`${schema.orders.externalId} in ('8f7eaf7c-5d31-4d63-91c0-efb3e4f9d1a2', '7c2e9a14-9b8f-4e6d-a1c2-3d4e5f6a7b8c', 'TESTE-INTEGRACAO-PT')`,
        sql`lower(${schema.orders.product}) = 'produto de teste wiapy'`,
        sql`lower(${schema.orders.customerName}) in ('cliente demonstração', 'cliente demonstracao')`,
        sql`lower(${schema.orders.utmSource}) in ('teste', 'test', 'demo', 'demonstracao', 'demonstração')`
      )
    );
  const testOrders = candidateOrders.filter((o) => isTestOrder(o));
  const testExternalIds = new Set(
    testOrders.map((o) => String(o.externalId ?? '').trim()).filter(Boolean)
  );
  const candidateEvents = await db
    .select()
    .from(schema.pixelEvents)
    .where(
      or(
        eq(schema.pixelEvents.isDemo, true),
        sql`lower(${schema.pixelEvents.utmSource}) in ('teste', 'test', 'demo', 'demonstracao', 'demonstração')`,
        sql`${schema.pixelEvents.url} ~* '[?&]utm_source=(teste|test|demo)(&|#|$)'`,
        sql`lower(${schema.pixelEvents.detail}) in ('demonstração', 'demonstracao')`,
        sql`lower(${schema.pixelEvents.detail}) like '%evento de demonstração%'`,
        sql`${schema.pixelEvents.externalId} like 'TESTE-%'`,
        sql`${schema.pixelEvents.externalId} in ('8f7eaf7c-5d31-4d63-91c0-efb3e4f9d1a2', '7c2e9a14-9b8f-4e6d-a1c2-3d4e5f6a7b8c', 'TESTE-INTEGRACAO-PT')`
      )
    );
  const testEvents = candidateEvents.filter(
    (e) =>
      isTestEvent(e) ||
      (e.eventName === 'Purchase' &&
        !!e.externalId &&
        testExternalIds.has(String(e.externalId).trim()))
  );
  for (const e of testEvents) {
    await db.delete(schema.pixelEvents).where(eq(schema.pixelEvents.id, e.id));
  }
  for (const o of testOrders) {
    await db.delete(schema.orders).where(eq(schema.orders.id, o.id));
  }
  const demoMetrics = await db
    .select({ id: schema.campaignMetrics.id })
    .from(schema.campaignMetrics)
    .where(eq(schema.campaignMetrics.isDemo, true));
  for (const r of demoMetrics) {
    await db.delete(schema.campaignMetrics).where(eq(schema.campaignMetrics.id, r.id));
  }
  const demoExpenses = await db
    .select({ id: schema.expenses.id })
    .from(schema.expenses)
    .where(eq(schema.expenses.isDemo, true));
  for (const r of demoExpenses) {
    await db.delete(schema.expenses).where(eq(schema.expenses.id, r.id));
  }
  const demoAccounts = await db
    .select({ id: schema.adAccounts.id })
    .from(schema.adAccounts)
    .where(eq(schema.adAccounts.accountId, 'act_demo'));
  for (const r of demoAccounts) {
    await db.delete(schema.adAccounts).where(eq(schema.adAccounts.id, r.id));
  }
  const removed = {
    orders: testOrders.length,
    pixelEvents: testEvents.length,
    campaignMetrics: demoMetrics.length,
    expenses: demoExpenses.length,
    adAccounts: demoAccounts.length
  };
  if (Object.values(removed).some((n) => n > 0)) {
    console.log('[venda-ativa] testes/demonstração removidos:', removed);
  }
  return removed;
}

// Semeia os registros base (uma única vez): dashboard Principal, taxas,
// tarifas por pagamento, custos de produto, perfil e o pixel do galinheiro.
// Não cria dados de demonstração — o painel só registra dado real.
export async function seedIfEmpty(db: DB): Promise<void> {
  const [dash] = await db.select().from(schema.dashboards).limit(1);
  if (!dash) {
    await db.insert(schema.dashboards).values({
      name: 'Principal',
      revenueType: 'liquido',
      timezone: 'America/Sao_Paulo',
      currency: 'BRL',
      countInterest: false,
      countShipping: false,
      position: 0
    });
  }
  const [tax] = await db.select().from(schema.taxSettings).limit(1);
  if (!tax) {
    await db.insert(schema.taxSettings).values({ salesTaxPct: 0, adSpendTaxPct: 0, extraTaxPct: 0 });
  }
  const fees = await db.select().from(schema.paymentFees);
  if (fees.length === 0) {
    await db.insert(schema.paymentFees).values([
      { paymentType: 'pix', pct: 1.49, basis: 'faturamento' },
      { paymentType: 'cartao', pct: 4.99, basis: 'faturamento' },
      { paymentType: 'boleto', pct: 2.99, basis: 'faturamento' }
    ]);
  }
  const costs = await db.select().from(schema.productCosts);
  if (costs.length === 0) {
    await db.insert(schema.productCosts).values([
      { product: '60 Projetos Galinheiro e Viveiro', costCents: 300 },
      { product: 'Mapa Visual dos Salmos', costCents: 250 },
      { product: 'Efeito Seda — 65 Receitas Coreanas', costCents: 500 }
    ]);
  }
  const [prof] = await db.select().from(schema.profile).limit(1);
  if (!prof) {
    await db.insert(schema.profile).values({ name: 'Marcos', email: '', plan: 'Profissional' });
  }
  const [notif] = await db.select().from(schema.notificationSettings).limit(1);
  if (!notif) {
    await db.insert(schema.notificationSettings).values({
      salesApproved: true,
      salesPending: true,
      reportTimes: '08:00,12:00,18:00,23:00'
    });
  }
  const pixels = await db.select().from(schema.pixels);
  if (pixels.length === 0) {
    await db.insert(schema.pixels).values({
      platform: 'meta',
      name: 'Pixel Meta — Galinheiro',
      publicId: 'galinheiro',
      pixelId: '1701449081574909',
      purchaseTrigger: 'aprovadas',
      valueMode: 'total',
      checkoutEvent: 'botao_pagina',
      accessToken: ''
    });
  }
  const webhooks = await db.select().from(schema.webhooks);
  if (webhooks.length === 0) {
    await db.insert(schema.webhooks).values({
      platform: 'wiapy',
      name: 'Wiapy — Galinheiro',
      status: 'ativo',
      token: ''
    });
  }
  // Kit do Anfitrião Portugal/Itália (ordem do Marcos 20/12): pixels Meta
  // próprios por país ligados às páginas /portugal/ e /italia/ e webhooks
  // Hotmart dos dois produtos. Idempotente por publicId/nome — roda em todo
  // cold start sem duplicar e sem tocar no pixel BR (airbn-2) nem no Wiapy.
  // O produto de cada pixel é o nome exato na Hotmart: é por ele que a venda
  // casa com o pixel certo no maybeSendPurchase.
  const kitPixels = [
    {
      publicId: 'kit-portugal',
      name: 'Kit Anfitriao Portugal',
      pixelId: '2419630425450476',
      product: 'Kit do Anfitrião 5 Estrelas — 500+ Modelos Editáveis no Canva',
      contentName: 'Kit do Anfitrião 5 Estrelas — Portugal'
    },
    {
      publicId: 'kit-italia',
      name: 'Kit Host Italia',
      pixelId: '1857231755322367',
      product: 'Kit Host 5 Stelle — 500+ Modelli Modificabili su Canva',
      contentName: 'Kit Host 5 Stelle — Italia'
    }
  ];
  const existingPixels = await db.select().from(schema.pixels);
  for (const kp of kitPixels) {
    if (existingPixels.some((p) => p.publicId === kp.publicId)) continue;
    await db.insert(schema.pixels).values({
      platform: 'meta',
      name: kp.name,
      publicId: kp.publicId,
      enabled: true,
      pixelId: kp.pixelId,
      initiateCheckoutEnabled: true,
      icRuleType: 'contem',
      icRuleText: 'pay.hotmart.com/',
      purchaseTrigger: 'aprovadas',
      valueMode: 'total',
      product: kp.product,
      checkoutDomains: 'pay.hotmart.com',
      valueCents: 1200,
      currency: 'EUR',
      contentName: kp.contentName,
      accessToken: ''
    });
  }
  const existingWebhooks = await db.select().from(schema.webhooks);
  for (const name of ['Hotmart — Kit Portugal', 'Hotmart — Kit Itália']) {
    if (existingWebhooks.some((w) => w.platform === 'hotmart' && w.name === name)) continue;
    await db.insert(schema.webhooks).values({
      platform: 'hotmart',
      name,
      status: 'ativo',
      token: ''
    });
  }
  // Encaderna na Hora (ordem do Marcos 22/12): pixel Meta próprio
  // (30305695835694582, conta BM2[AD1]) ligado à página
  // encaderna-nahora-2027.vercel.app e webhook Zuptos dos checkouts
  // Básico R$ 14 / Premium R$ 27 + bumps R$ 9,90. Idempotente por
  // publicId/nome; token CAPI fica vazio até o Marcos gerar no Events
  // Manager e colar no pixel (nunca inventado). O produto do pixel é o
  // nome exato na Zuptos: é por ele que a venda casa no maybeSendPurchase
  // (bump chega como "Encaderna na Hora (order-bump: …)" e casa pelo prefixo).
  const pixelsNow = await db.select().from(schema.pixels);
  if (!pixelsNow.some((p) => p.publicId === 'encaderna-na-hora')) {
    await db.insert(schema.pixels).values({
      platform: 'meta',
      name: 'Encaderna na Hora',
      publicId: 'encaderna-na-hora',
      enabled: true,
      pixelId: '30305695835694582',
      initiateCheckoutEnabled: true,
      icRuleType: 'contem',
      icRuleText: 'app.zuptos.com.br/checkout/',
      purchaseTrigger: 'aprovadas',
      valueMode: 'total',
      product: 'Encaderna na Hora',
      checkoutDomains: 'app.zuptos.com.br',
      valueCents: 1400,
      currency: 'BRL',
      contentName: 'Encaderna na Hora',
      accessToken: ''
    });
  }
  const webhooksNow = await db.select().from(schema.webhooks);
  if (!webhooksNow.some((w) => w.platform === 'zuptos')) {
    await db.insert(schema.webhooks).values({
      platform: 'zuptos',
      name: 'Zuptos — Encaderna na Hora',
      status: 'ativo',
      token: ''
    });
  }
  const costsNow = await db.select().from(schema.productCosts);
  if (!costsNow.some((c) => c.product === 'Encaderna na Hora')) {
    await db.insert(schema.productCosts).values({ product: 'Encaderna na Hora', costCents: 0 });
  }
  // Conta do pixel Encaderna (BM2[AD1], ativa): nasce visível e ligada na
  // chavinha para a venda da oferta não ficar fora do escopo do painel.
  // Se já existir, o interruptor fica como o Marcos deixou.
  const accountsNow = await db.select().from(schema.adAccounts);
  if (!accountsNow.some((a) => a.platform === 'meta' && a.accountId === '2572490406530165')) {
    await db.insert(schema.adAccounts).values({
      platform: 'meta',
      name: 'BM2[AD1]',
      accountId: '2572490406530165',
      status: 'conectada',
      source: 'meta',
      enabled: true,
      metaStatus: 'Ativa'
    });
  }
  // Conta de acesso ao painel (uma única vez, só se não existir nenhum usuário).
  // A senha inicial vem SEMPRE da env DASHBOARD_PASSWORD em runtime — nunca há
  // senha fixa no código. Sem a env, o seed falha de forma visível nos logs e
  // nenhuma conta é criada (o login passa a responder que a conta não existe).
  const existingUsers = await db.select({ id: schema.users.id }).from(schema.users).limit(1);
  if (existingUsers.length === 0) {
    try {
      const initialPassword = dashboardPassword();
      if (!initialPassword) {
        console.error(
          '[venda-ativa] SEED ADMIN FALHOU: DASHBOARD_PASSWORD não configurada — nenhum usuário criado. Cadastre a variável no Vercel e faça novo deploy.'
        );
        return;
      }
      await db.insert(schema.users).values({
        email: adminEmail(),
        passwordHash: await hashPassword(initialPassword),
        name: 'Marcos Leandro De Siqueira'
      });
      console.log(`[venda-ativa] conta inicial criada para ${adminEmail()}`);
    } catch (e) {
      console.error('[venda-ativa] SEED ADMIN FALHOU:', (e as Error).message);
    }
  }
}

export async function getPixelById(db: DB, id: number) {
  const [row] = await db.select().from(schema.pixels).where(eq(schema.pixels.id, id)).limit(1);
  return row ?? null;
}

// Venda Ativa — esquema do banco (Postgres / Neon, via Drizzle).
// Valores em centavos (inteiros). Datas em timestamptz, fuso America/Sao_Paulo na UI.
import {
  pgTable,
  serial,
  integer,
  text,
  boolean,
  timestamp,
  jsonb,
  real,
  uniqueIndex,
  index
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------- pedidos
export const orders = pgTable(
  'orders',
  {
    id: serial('id').primaryKey(),
    // id do pagamento na Wiapy (payment.id) — chave de deduplicação do webhook
    externalId: text('external_id'),
    status: text('status').notNull().default('pendente'), // aprovada | pendente | reembolsada | chargeback
    product: text('product').notNull(),
    paymentType: text('payment_type').notNull(), // pix | cartao | boleto
    amountCents: integer('amount_cents').notNull(),
    gatewayFeeCents: integer('gateway_fee_cents').notNull().default(0),
    partnerFeeCents: integer('partner_fee_cents').notNull().default(0),
    email: text('email').notNull().default(''),
    customerName: text('customer_name').notNull().default(''),
    customerPhone: text('customer_phone').notNull().default(''),
    customerDocument: text('customer_document').notNull().default(''),
    checkoutId: text('checkout_id').notNull().default(''),
    date: timestamp('date', { withTimezone: true }).notNull(),
    utmSource: text('utm_source').notNull().default(''),
    utmMedium: text('utm_medium').notNull().default(''),
    utmCampaign: text('utm_campaign').notNull().default(''),
    utmContent: text('utm_content').notNull().default(''),
    utmTerm: text('utm_term').notNull().default(''),
    src: text('src').notNull().default(''),
    sck: text('sck').notNull().default(''),
    fbc: text('fbc').notNull().default(''),
    fbp: text('fbp').notNull().default(''),
    ip: text('ip').notNull().default(''),
    userAgent: text('user_agent').notNull().default(''),
    // JSON bruto do webhook, para inspeção/auditoria
    rawPayload: jsonb('raw_payload'),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    uniqueIndex('orders_external_id_unique').on(t.externalId),
    index('orders_date_idx').on(t.date),
    index('orders_status_idx').on(t.status)
  ]
);

// ------------------------------------------------------- métricas de tráfego
// Uma linha = um dia de um nível (conta/campanha/conjunto/anúncio) de uma plataforma.
export const campaignMetrics = pgTable(
  'campaign_metrics',
  {
    id: serial('id').primaryKey(),
    platform: text('platform').notNull(), // meta | tiktok | kwai
    level: text('level').notNull(), // account | campaign | adset | ad
    accountName: text('account_name').notNull().default(''),
    campaignName: text('campaign_name').notNull().default(''),
    adsetName: text('adset_name').notNull().default(''),
    adName: text('ad_name').notNull().default(''),
    date: timestamp('date', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('ativo'), // ativo | pausado
    spendCents: integer('spend_cents').notNull().default(0),
    budgetCents: integer('budget_cents').notNull().default(0),
    impressions: integer('impressions').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
    initiateCheckout: integer('initiate_checkout').notNull().default(0),
    // UTMs opcionais, para cruzar gasto com vendas no relatório de UTMs
    utmCampaign: text('utm_campaign').notNull().default(''),
    utmMedium: text('utm_medium').notNull().default(''),
    utmSource: text('utm_source').notNull().default(''),
    utmContent: text('utm_content').notNull().default(''),
    utmTerm: text('utm_term').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    index('campaign_metrics_platform_date_idx').on(t.platform, t.date),
    // Chave do upsert da sincronização (Meta Ads e gasto manual): uma linha por
    // plataforma/nível/nomes/dia. Linhas de demonstração (is_demo) não entram
    // no upsert — ver server/lib/metaAds.ts.
    uniqueIndex('campaign_metrics_upsert_unique').on(
      t.platform,
      t.level,
      t.accountName,
      t.campaignName,
      t.adsetName,
      t.adName,
      t.date
    )
  ]
);

// ------------------------------------------- conexão Meta Ads (Graph API)
// Token de acesso ao Gerenciador de Anúncios, guardado só no banco do usuário.
// Nunca é devolvido pela API — só um flag "accessTokenSet" (ver publicMetaConnection).
// O OAuth (login com Facebook) pode substituir este token no futuro; a tabela
// já separa a credencial por conta de anúncio para isso.
export const metaConnections = pgTable(
  'meta_connections',
  {
    id: serial('id').primaryKey(),
    platform: text('platform').notNull().default('meta'),
    adAccountId: text('ad_account_id').notNull(), // ex.: act_6931458613765
    accessToken: text('access_token').notNull().default(''),
    accountName: text('account_name').notNull().default(''),
    status: text('status').notNull().default('conectada'), // conectada | desconectada
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [uniqueIndex('meta_connections_account_unique').on(t.platform, t.adAccountId)]
);

// ----------------------------------------------------------- contas de anúncio
export const adAccounts = pgTable('ad_accounts', {
  id: serial('id').primaryKey(),
  platform: text('platform').notNull(), // meta | tiktok | kwai
  name: text('name').notNull(),
  accountId: text('account_id').notNull().default(''),
  status: text('status').notNull().default('conectada') // conectada | desconectada
});

// ------------------------------------------------------------------- pixels
export const pixels = pgTable('pixels', {
  id: serial('id').primaryKey(),
  platform: text('platform').notNull(), // meta | tiktok | kwai
  name: text('name').notNull(),
  pixelId: text('pixel_id').notNull().default(''),
  purchaseTrigger: text('purchase_trigger').notNull().default('aprovadas'), // aprovadas | pendentes_aprovadas
  valueMode: text('value_mode').notNull().default('total'), // total | comissao
  checkoutEvent: text('checkout_event').notNull().default('botao_pagina'), // botao_pagina | pagina_checkout | desativado
  // Token da Conversions API (opcional, por pixel). Guardado só no banco do usuário.
  // Nunca é devolvido pela API — só um flag "configurado". Prefira META_CAPI_TOKEN (env).
  accessToken: text('access_token').notNull().default('')
});

// ----------------------------------------------------------------- webhooks
export const webhooks = pgTable('webhooks', {
  id: serial('id').primaryKey(),
  platform: text('platform').notNull(), // wiapy | hotmart | kiwify | ...
  name: text('name').notNull(),
  status: text('status').notNull().default('ativo'), // ativo | inativo
  // Token de autenticação do webhook (campo "Token para autenticação" da Wiapy).
  // Nunca é devolvido pela API. Se vazio, o endpoint aceita sem validar o header.
  token: text('token').notNull().default(''),
  lastEventAt: timestamp('last_event_at', { withTimezone: true }),
  lastEventLabel: text('last_event_label').notNull().default(''),
  lastEventStatus: text('last_event_status').notNull().default('')
});

// ------------------------------------------------------- eventos de webhook
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: serial('id').primaryKey(),
    webhookId: integer('webhook_id'),
    platform: text('platform').notNull().default('wiapy'),
    eventLabel: text('event_label').notNull().default(''),
    status: text('status').notNull().default('ok'), // ok | erro
    rawPayload: jsonb('raw_payload'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [index('webhook_events_received_idx').on(t.receivedAt)]
);

// ------------------------------------------------------------------- regras
export const rules = pgTable('rules', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  product: text('product').notNull().default(''),
  platform: text('platform').notNull().default('meta'),
  targetType: text('target_type').notNull().default('campaign'), // campaign | adset | ad
  nameFilter: text('name_filter').notNull().default(''),
  action: text('action').notNull(), // ativar | pausar | aumentar_orcamento | diminuir_orcamento | definir_orcamento
  actionValueCents: integer('action_value_cents').notNull().default(0),
  metric: text('metric').notNull().default('cpa'), // cpa | roas | lucro | vendas | gasto
  operator: text('operator').notNull().default('>'), // > | < | >= | <= | =
  threshold: real('threshold').notNull().default(0),
  periodDays: integer('period_days').notNull().default(7),
  frequencyMinutes: integer('frequency_minutes').notNull().default(15),
  dailyLimit: integer('daily_limit').notNull().default(10),
  active: boolean('active').notNull().default(true)
});

// ------------------------------------------------------------------- taxas
export const taxSettings = pgTable('tax_settings', {
  id: serial('id').primaryKey(),
  salesTaxPct: real('sales_tax_pct').notNull().default(6), // imposto sobre vendas (%)
  adSpendTaxPct: real('ad_spend_tax_pct').notNull().default(0),
  extraTaxPct: real('extra_tax_pct').notNull().default(0)
});

export const paymentFees = pgTable('payment_fees', {
  id: serial('id').primaryKey(),
  paymentType: text('payment_type').notNull(), // pix | cartao | boleto
  pct: real('pct').notNull().default(0),
  basis: text('basis').notNull().default('faturamento')
});

export const productCosts = pgTable('product_costs', {
  id: serial('id').primaryKey(),
  product: text('product').notNull(),
  costCents: integer('cost_cents').notNull().default(0)
});

// ----------------------------------------------------------------- despesas
export const expenses = pgTable(
  'expenses',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    amountCents: integer('amount_cents').notNull(),
    date: timestamp('date', { withTimezone: true }).notNull(),
    isDemo: boolean('is_demo').notNull().default(false)
  },
  (t) => [index('expenses_date_idx').on(t.date)]
);

// -------------------------------------------------------------------- metas
export const goals = pgTable(
  'goals',
  {
    id: serial('id').primaryKey(),
    date: timestamp('date', { withTimezone: true }).notNull(),
    type: text('type').notNull().default('liquido'), // liquido | lucro
    targetCents: integer('target_cents').notNull()
  },
  (t) => [index('goals_date_idx').on(t.date)]
);

// --------------------------------------------------------------- dashboards
export const dashboards = pgTable('dashboards', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  revenueType: text('revenue_type').notNull().default('liquido'), // liquido | bruto
  timezone: text('timezone').notNull().default('America/Sao_Paulo'),
  currency: text('currency').notNull().default('BRL'),
  countInterest: boolean('count_interest').notNull().default(false),
  countShipping: boolean('count_shipping').notNull().default(false),
  position: integer('position').notNull().default(0)
});

// ------------------------------------------------------------- notificações
export const notificationSettings = pgTable('notification_settings', {
  id: serial('id').primaryKey(),
  salesApproved: boolean('sales_approved').notNull().default(true),
  salesPending: boolean('sales_pending').notNull().default(true),
  reportTimes: text('report_times').notNull().default('08:00,12:00,18:00,23:00')
});

// ------------------------------------------------------------------- perfil
export const profile = pgTable('profile', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().default(''),
  email: text('email').notNull().default(''),
  plan: text('plan').notNull().default('Profissional')
});

// ------------------------------------------------------------ usuários (login)
// Acesso ao painel por e-mail + senha. A senha NUNCA fica em texto claro:
// só o hash scrypt (formato "scrypt:<salt-hex>:<hash-hex>").
// A conta inicial é criada no seed a partir de ADMIN_EMAIL + DASHBOARD_PASSWORD.
export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    name: text('name').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [uniqueIndex('users_email_unique').on(t.email)]
);

// ------------------------------------------------------------ eventos de pixel
// Eventos do funil (PageView, ViewContent, AddToCart, InitiateCheckout, Purchase)
// e contadores de ok/erro. O funil é calculado por contagem no período.
export const pixelEvents = pgTable(
  'pixel_events',
  {
    id: serial('id').primaryKey(),
    eventName: text('event_name').notNull(), // PageView | ViewContent | AddToCart | InitiateCheckout | Purchase
    // Id do pagamento (orders.external_id) — só para Purchase. Com o índice
    // único abaixo, um mesmo pagamento nunca gera 2 Purchases no funil,
    // mesmo com reenvios do webhook (insert com onConflictDoNothing).
    externalId: text('external_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('ok'), // ok | erro
    detail: text('detail').notNull().default(''),
    isDemo: boolean('is_demo').notNull().default(false)
  },
  (t) => [
    index('pixel_events_occurred_idx').on(t.occurredAt),
    uniqueIndex('pixel_events_name_external_unique').on(t.eventName, t.externalId)
  ]
);

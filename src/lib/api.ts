// Cliente da API do Venda Ativa (mesma origem; sessão via cookie httpOnly).
export interface Summary {
  salesApproved: number;
  salesPending: number;
  salesRefunded: number;
  salesChargeback: number;
  salesTotal: number;
  approvalRatePct: number | null;
  grossCents: number;
  netCents: number;
  spendCents: number;
  expensesCents: number;
  profitCents: number;
  roas: number | null;
  roiPct: number | null;
  marginPct: number | null;
  cpaCents: number | null;
}

export interface Funnel {
  pageView: number;
  viewContent: number;
  addToCart: number;
  initiateCheckout: number;
  purchase: number;
}

export interface Order {
  id: number;
  externalId: string | null;
  status: string;
  product: string;
  paymentType: string;
  amountCents: number;
  gatewayFeeCents: number;
  partnerFeeCents: number;
  email: string;
  customerName: string;
  date: string;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  utmTerm: string;
  src: string;
  fbc: string;
  fbp: string;
  grossCents: number;
  netCents: number;
  isDemo: boolean;
  platform?: string;
}

export interface PlatformRow {
  id: number;
  level?: string;
  metaId?: string;
  metaAccountId?: string;
  effectiveStatus?: string;
  budgetCents?: number;
  updatedAt?: string;
  accountName: string;
  campaignName: string;
  adsetName: string;
  adName: string;
  name: string;
  status: string;
  spendCents: number;
  impressions: number;
  clicks: number;
  initiateCheckout: number;
  salesApproved: number;
  grossCents: number;
  netCents: number;
  profitCents: number;
  cpcCents: number | null;
  cpmCents: number | null;
  ctrPct: number | null;
  cpiCents: number | null;
  cpaCents: number | null;
  roas: number | null;
  roiPct: number | null;
  marginPct: number | null;
}

export interface Pixel {
  id: number;
  platform: string;
  name: string;
  publicId: string;
  enabled: boolean;
  pixelId: string;
  nickname: string;
  testEventCode: string;
  googleIcConversion: string;
  googlePurchaseConversion: string;
  tiktokDomain: string;
  tiktokWebEvents: boolean;
  leadEnabled: boolean;
  addToCartEnabled: boolean;
  initiateCheckoutEnabled: boolean;
  icRuleType: string;
  icRuleText: string;
  keywordEnabled: boolean;
  purchaseTrigger: string;
  valueMode: string;
  checkoutEvent: string;
  product: string;
  ipMode: string;
  checkoutDomains: string;
  accessTokenSet: boolean;
}

export interface MetaAdAccount {
  id: number;
  accountId: string;
  name: string;
  metaStatus: string; // "Ativa", "Desabilitada", ... (status na Meta)
  enabled: boolean; // interruptor: só as ligadas entram no sync
  status: string; // status no painel (conectada/desconectada)
}

export interface MetaConnection {
  id: number;
  platform: string;
  adAccountId: string;
  accountName: string;
  status: string;
  lastSyncAt: string | null;
  createdAt: string;
  accessTokenSet: boolean;
  // Perfil do Facebook (OAuth) — vazio no fluxo manual.
  authType: string; // oauth | manual
  profileName: string;
  facebookUserId: string;
  // Validade do token (null = sem expiração conhecida, ex.: token manual).
  expiresAt: string | null;
  tokenExpired: boolean;
  tokenExpiringSoon: boolean;
  accounts: MetaAdAccount[];
}

export interface MetaSyncResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  account: string;
  accounts: number;
  campaigns: number;
  adsets: number;
  ads: number;
  days: number;
  inserted: number;
  updated: number;
  skippedDemo: number;
  errors: string[];
}

export interface MetaFunnel {
  clicks: number;
  pageView: number;
  initiateCheckout: number;
  ordersCreated: number;
  ordersApproved: number;
  pctPageView: number | null;
  pctInitiateCheckout: number | null;
  pctOrdersCreated: number | null;
  pctOrdersApproved: number | null;
}

export interface Webhook {
  id: number;
  platform: string;
  name: string;
  status: string;
  tokenSet: boolean;
  receiveUrl: string;
  lastEventAt: string | null;
  lastEventLabel: string;
  lastEventStatus: string;
}

async function req<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error((json && json.error) || `HTTP ${res.status}`);
  }
  return json as T;
}

const get = <T,>(path: string) => req<T>(path);
const post = <T,>(path: string, body: unknown = {}) =>
  req<T>(path, { method: 'POST', body: JSON.stringify(body) });
const del = <T,>(path: string, body?: unknown) =>
  req<T>(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined });

export const api = {
  login: (email: string, password: string) => post<{ ok: boolean }>('/api/auth/login', { email, password }),
  logout: () => post('/api/auth/logout'),
  me: () =>
    get<{ ok: boolean; authenticated: boolean; user: { email: string; name: string } | null }>('/api/auth/me'),
  changePassword: (body: { currentPassword: string; newPassword: string; confirmPassword: string }) =>
    post<{ ok: boolean }>('/api/auth/change-password', body),
  health: () => get<{ ok: boolean }>('/api/health'),
  summary: (from: string, to: string, f: Record<string,string> = {}) =>
    get<{
      ok: boolean;
      summary: Summary;
      funnel: Funnel;
      byProduct: Array<{ name: string; sales: number; grossCents: number }>;
      bySource: Array<{ name: string; sales: number; grossCents: number }>;
      byPayment: Array<{ name: string; sales: number; grossCents: number }>;
      noUtmSales: number;
      goals: Array<{ id: number; date: string; type: string; targetCents: number }>;
      pendingCents: number;
      feesCents: number;
      methodFeesCents: number;
      salesTaxCents: number;
      gatewayFeesCents: number;
      metaAdsTaxCents: number;
      refundPct: number | null;
      chargebackPct: number | null;
      salesByHour: number[];
      metaFunnel: MetaFunnel;
      productCostsCents: number; refundedCents: number; chargebackCents: number;
      approvalByPayment: Array<{name:string;total:number;approved:number;pct:number|null}>;
      filterOptions: {products:string[];sources:string[];accounts:string[]};
      hasEnabledAccount: boolean;
      connectedAccounts: number;
      enabledAccounts: Array<{name:string;accountId:string}>;
    }>(`/api/summary?from=${from}&to=${to}${Object.entries(f).filter(([,v])=>v).map(([k,v])=>`&${k}=${encodeURIComponent(v)}`).join('')}`),
  orders: (from: string, to: string, extra = '') =>
    get<{ ok: boolean; orders: Order[]; total: number; limit: number; offset: number; hasEnabledAccount: boolean; totals: { approvedCount: number; grossCents: number; netCents: number; pendingCount: number; pendingCents: number } }>(`/api/orders?from=${from}&to=${to}${extra}`),
  addOrder: (body: Record<string, unknown>) => post('/api/orders', body),
  deleteOrder: (id: number) => del(`/api/orders/${id}`),
  importOrders: (csv: string) => post<{ ok: boolean; imported: number; skipped: number }>('/api/orders/import', { csv }),
  platform: (platform: string, level: string, from: string, to: string) =>
    get<{
      ok: boolean;
      rows: PlatformRow[];
      untrackedSales: number;
      pageViews: number;
      campaignProducts: Record<string, string>;
      funnelInitiateCheckout: number;
      rowsInitiateCheckout: number;
      metricsUpdatedAt: string | null;
      eventsUpdatedAt: string | null;
      hasEnabledAccount: boolean;
      connectedAccounts: number;
      enabledAccounts: Array<{name:string;accountId:string}>;
    }>(`/api/platform?platform=${platform}&level=${level}&from=${from}&to=${to}`),
  addSpend: (body: Record<string, unknown>) => post('/api/platform/spend', body),
  bulkPlatform: (ids: number[], action: string, valueCents?: number) =>
    post<{
      ok: boolean;
      updated: number;
      results: Array<{
        id: number;
        metaId: string;
        name: string;
        ok: boolean;
        error?: string;
        status?: string;
        effectiveStatus?: string;
        budgetCents?: number;
  updatedAt?: string;
      }>;
    }>('/api/platform/bulk', { ids, action, valueCents }),
  metaActionLog: () =>
    get<{
      ok: boolean;
      log: Array<{
        id: number;
        action: string;
        level: string;
        metaId: string;
        name: string;
        beforeValue: string;
        afterValue: string;
        status: string;
        detail: string;
        createdAt: string;
      }>;
    }>('/api/meta/action-log'),
  deletePlatformRows: (ids: number[]) => del('/api/platform/rows', { ids }),
  utms: (groupBy: string, from: string, to: string) =>
    get<{
      ok: boolean;
      groupBy: string;
      rows: Array<{ name: string; sales: number; grossCents: number; netCents: number; spendCents: number; clicks: number; initiateCheckout: number; pageViews: number; roas: number | null; cpaCents: number | null; profitCents: number }>;
    }>(`/api/utms?groupBy=${groupBy}&from=${from}&to=${to}`),
  integrations: () =>
    get<{
      ok: boolean;
      accounts: Array<{ id: number; platform: string; name: string; accountId: string; status: string; source: string; enabled: boolean; metaStatus: string }>;
      webhooks: Webhook[];
      pixels: Pixel[];
      lastPurchase: { occurredAt: number; status: string; detail: string } | null;
      lastWebhook: { receivedAt: number; label: string; status: string } | null;
    }>('/api/integrations'),
  saveAdAccount: (body: Record<string, unknown>) => post('/api/ad-accounts', body),
  deleteAdAccount: (id: number) => del(`/api/ad-accounts/${id}`),
  saveWebhook: (body: Record<string, unknown>) => post('/api/webhooks', body),
  deleteWebhook: (id: number) => del(`/api/webhooks/${id}`),
  pixels: () => get<{ ok: boolean; pixels: Pixel[] }>('/api/pixels'),
  savePixel: (body: Record<string, unknown>) => post<{ ok: boolean; pixel: Pixel; snippet: string; utmScript: string }>('/api/pixels', body),
  togglePixel: (id: number, enabled: boolean) => post(`/api/pixels/${id}/toggle`, { enabled }),
  utmTemplates: () => get<{ ok: boolean; templates: Record<string, { label: string; template: string }>; utmScript: string }>('/api/utm-templates'),
  deletePixel: (id: number) => del(`/api/pixels/${id}`),
  pixelSnippet: (id: number) => get<{ ok: boolean; snippet: string; utmScript: string }>(`/api/pixels/${id}/snippet`),
  metaConnection: () =>
    get<{ ok: boolean; connection: MetaConnection | null }>('/api/meta/connection'),
  metaAccounts: () =>
    get<{ ok: boolean; accounts: MetaAdAccount[] }>('/api/meta/accounts'),
  toggleMetaAccount: (accountId: string, enabled: boolean) =>
    post<{ ok: boolean; account: MetaAdAccount }>('/api/meta/accounts/toggle', { accountId, enabled }),
  enableAllMetaAccounts: (enabled: boolean) =>
    post<{ ok: boolean; updated: number; enabled: boolean }>('/api/meta/accounts/enable-all', { enabled }),
  saveMetaConnection: (body: { accessToken: string; adAccountId: string }) =>
    post<{ ok: boolean; connection: MetaConnection }>('/api/meta/connection', body),
  testMetaConnection: () =>
    post<{ ok: boolean; accountName: string; accountStatus: string }>('/api/meta/connection/test'),
  syncMeta: (body: { from?: string; to?: string; auto?: boolean } = {}) =>
    post<MetaSyncResult>('/api/meta/sync', body),
  deleteMetaConnection: () => del('/api/meta/connection'),
  rules: () => get<{ ok: boolean; rules: Array<Record<string, unknown>> }>('/api/rules'),
  saveRule: (body: Record<string, unknown>) => post('/api/rules', body),
  deleteRule: (id: number) => del(`/api/rules/${id}`),
  taxes: () =>
    get<{
      ok: boolean;
      tax: { salesTaxPct: number; adSpendTaxPct: number; extraTaxPct: number };
      paymentFees: Array<{ id: number; paymentType: string; pct: number }>;
      productCosts: Array<{ id: number; product: string; costCents: number }>;
    }>('/api/taxes'),
  saveTaxes: (body: Record<string, unknown>) => post('/api/taxes', body),
  expenses: (from: string, to: string) =>
    get<{ ok: boolean; expenses: Array<{ id: number; name: string; amountCents: number; date: string; isDemo: boolean }> }>(`/api/expenses?from=${from}&to=${to}`),
  addExpense: (body: Record<string, unknown>) => post('/api/expenses', body),
  deleteExpense: (id: number) => del(`/api/expenses/${id}`),
  goals: (from: string, to: string) =>
    get<{ ok: boolean; goals: Array<{ id: number; date: string; type: string; targetCents: number }> }>(`/api/goals?from=${from}&to=${to}`),
  addGoal: (body: Record<string, unknown>) => post('/api/goals', body),
  deleteGoal: (id: number) => del(`/api/goals/${id}`),
  report: (from: string, to: string) =>
    get<{
      ok: boolean;
      hourly: boolean;
      rows: Array<{ label: string; sales: number; grossCents: number; netCents: number; spendCents: number; expensesCents: number; profitCents: number; roas: number | null }>;
    }>(`/api/report?from=${from}&to=${to}`),
  events: (from: string, to: string, extra = '') =>
    get<{
      ok: boolean;
      funnel: Funnel;
      total: number;
      okCount: number;
      erroCount: number;
      events: Array<{ id: number; eventName: string; occurredAt: string; status: string; detail: string; url?: string; utmSource?: string; utmMedium?: string; utmCampaign?: string; utmContent?: string; utmTerm?: string; visitorId?: string }>;
      filteredTotal: number;
      limit: number;
      offset: number;
      webhookEvents: Array<{ id: number; platform: string; eventLabel: string; status: string; receivedAt: string }>;
      webhookTotal: number;
      hasEnabledAccount: boolean;
    }>(`/api/events?from=${from}&to=${to}${extra}`),
  notifications: () =>
    get<{ ok: boolean; notifications: { salesApproved: boolean; salesPending: boolean; reportTimes: string } | null }>('/api/notifications'),
  saveNotifications: (body: Record<string, unknown>) => post('/api/notifications', body),
  profile: () => get<{ ok: boolean; profile: { name: string; email: string; plan: string } | null }>('/api/profile'),
  saveProfile: (body: Record<string, unknown>) => post('/api/profile', body),
  dashboards: () =>
    get<{ ok: boolean; dashboards: Array<{ id: number; name: string; revenueType: string; timezone: string; currency: string; countInterest: boolean; countShipping: boolean; position: number }> }>('/api/dashboards'),
  saveDashboard: (body: Record<string, unknown>) => post('/api/dashboards', body),
  deleteDashboard: (id: number) => del(`/api/dashboards/${id}`),
  moveDashboard: (id: number, direction: 'up' | 'down') => post(`/api/dashboards/${id}/move`, { direction }),
};

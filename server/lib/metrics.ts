// Fórmulas do Venda Ativa — idênticas às da UTMify.
// Todos os valores em centavos (inteiros). Retornos em centavos ou null ("—").
export interface OrderLike {
  status: string;
  amountCents: number;
  gatewayFeeCents: number;
  partnerFeeCents: number;
  paymentType: string;
  product: string;
}

export interface TaxConfig {
  salesTaxPct: number; // legado: sempre 0 (Marcos: sem imposto no painel, conta em dólar)
  adSpendTaxPct: number;
  extraTaxPct: number;
}

export interface EnrichedOrder extends OrderLike {
  grossCents: number; // Fat Bruto
  methodFeeCents: number; // taxa da forma de pagamento
  taxCents: number; // legado: sempre 0, sem imposto no painel
  productCostCents: number; // custo do produto
  netCents: number; // Fat Líq
}

// Fat Bruto = Venda − taxa gateway − coprodutor/afiliado
// (+ Frete + Juros quando habilitado no dashboard — aqui entram como 0,
//  pois o checkout da Wiapy não separa esses campos; o flag fica no dashboard)
export function enrichOrder(
  o: OrderLike,
  fees: Map<string, number>,
  costs: Map<string, number>,
  tax: TaxConfig
): EnrichedOrder {
  const grossCents = o.amountCents - o.gatewayFeeCents - o.partnerFeeCents;
  const methodFeeCents = Math.round((grossCents * (fees.get(o.paymentType) ?? 0)) / 100);
  const taxCents = 0; // sem imposto (ordem do Marcos 22/12): taxas = só forma de pagamento
  const productCostCents = costs.get(o.product) ?? 0;
  // Fat Líq = Fat Bruto − Taxas (pagamento) − Custo de Produto
  const netCents = grossCents - methodFeeCents - taxCents - productCostCents;
  return { ...o, grossCents, methodFeeCents, taxCents, productCostCents, netCents };
}

export interface SummaryInput {
  orders: EnrichedOrder[];
  spendCents: number; // gasto total com anúncios no período
  expensesCents: number; // despesas adicionais no período
}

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
  profitCents: number; // Lucro = Fat Líq − Gastos − Despesas
  roas: number | null; // ROAS = Fat Bruto / Gastos
  roiPct: number | null; // ROI = Fat Líq / Gastos Totais (em %)
  marginPct: number | null; // Margem = Lucro / Fat Líq (em %)
  cpaCents: number | null; // CPA = Gastos / Vendas aprovadas
}

export function summarize(input: SummaryInput): Summary {
  const approved = input.orders.filter((o) => o.status === 'aprovada');
  const pending = input.orders.filter((o) => o.status === 'pendente');
  const refunded = input.orders.filter((o) => o.status === 'reembolsada');
  const chargeback = input.orders.filter((o) => o.status === 'chargeback');

  const grossCents = approved.reduce((s, o) => s + o.grossCents, 0);
  const netCents = approved.reduce((s, o) => s + o.netCents, 0);
  const profitCents = netCents - input.spendCents - input.expensesCents;

  const total = input.orders.length;
  return {
    salesApproved: approved.length,
    salesPending: pending.length,
    salesRefunded: refunded.length,
    salesChargeback: chargeback.length,
    salesTotal: total,
    approvalRatePct: total > 0 ? (approved.length / total) * 100 : null,
    grossCents,
    netCents,
    spendCents: input.spendCents,
    expensesCents: input.expensesCents,
    profitCents,
    // Com gasto zero, ROAS/ROI/CPA não têm sentido — retornam null ("—"), nunca número.
    roas: input.spendCents > 0 ? grossCents / input.spendCents : null,
    roiPct: input.spendCents > 0 ? (netCents / input.spendCents) * 100 : null,
    marginPct: netCents !== 0 ? (profitCents / netCents) * 100 : null,
    cpaCents: approved.length > 0 ? Math.round(input.spendCents / approved.length) : null
  };
}

// Funil de eventos do pixel.
// LEGADO — a API não usa mais: travar cada etapa pela anterior zerava o
// InitiateCheckout e o Purchase em lojas sem carrinho (AddToCart = 0 por
// desenho, como a do galinheiro). Os funis do Resumo e de Eventos mostram
// as contagens brutas; o funil de Conversão (Meta Ads) aceita Vendas Inic.
// maior que os ICs. Mantida só para referência/testes.
export interface FunnelInput {
  pageView: number;
  viewContent: number;
  addToCart: number;
  initiateCheckout: number;
  purchase: number;
}

export function clampFunnel(f: FunnelInput): FunnelInput {
  const pageView = f.pageView;
  const viewContent = Math.min(f.viewContent, pageView);
  const addToCart = Math.min(f.addToCart, viewContent);
  const initiateCheckout = Math.min(f.initiateCheckout, addToCart);
  const purchase = Math.min(f.purchase, initiateCheckout);
  return { pageView, viewContent, addToCart, initiateCheckout, purchase };
}

// Métricas de uma linha de campanha (conta/campanha/conjunto/anúncio).
export interface CampaignRowLike {
  spendCents: number;
  impressions: number;
  clicks: number;
  initiateCheckout: number;
  salesApproved: number;
  grossCents: number;
  netCents: number;
}

export interface CampaignMetrics {
  cpcCents: number | null;
  cpmCents: number | null;
  ctrPct: number | null;
  cpiCents: number | null; // custo por iniciação de checkout
  cpaCents: number | null;
  roas: number | null;
  roiPct: number | null;
  marginPct: number | null;
  profitCents: number;
}

// Custo por visualização de página: gasto / PageViews. Null sem PageViews.
export function cpvCents(spendCents: number, pageViews: number): number | null {
  return pageViews > 0 ? Math.round(spendCents / pageViews) : null;
}

export function campaignMetrics(r: CampaignRowLike): CampaignMetrics {
  const profitCents = r.netCents - r.spendCents;
  return {
    cpcCents: r.clicks > 0 ? Math.round(r.spendCents / r.clicks) : null,
    cpmCents: r.impressions > 0 ? Math.round((r.spendCents / r.impressions) * 1000) : null,
    ctrPct: r.impressions > 0 ? (r.clicks / r.impressions) * 100 : null,
    cpiCents: r.initiateCheckout > 0 ? Math.round(r.spendCents / r.initiateCheckout) : null,
    cpaCents: r.salesApproved > 0 ? Math.round(r.spendCents / r.salesApproved) : null,
    roas: r.spendCents > 0 ? r.grossCents / r.spendCents : null,
    roiPct: r.spendCents > 0 ? (r.netCents / r.spendCents) * 100 : null,
    marginPct: r.netCents !== 0 ? (profitCents / r.netCents) * 100 : null,
    profitCents
  };
}

// ----------------------------------------------------------------- funil Meta
// Funil de Conversão (Meta Ads) do Resumo — modelo UTMify:
// Cliques (Meta) → Vis. Página (PageView) → ICs (InitiateCheckout) →
// Vendas Inic. (pedidos criados, qualquer status) → Vendas Apr. (aprovados).
// Os percentuais são relativos aos Cliques (100%). NÃO é um funil
// decrescente forçado: Vendas Inic. pode ser maior que os ICs — o checkout
// pode começar no gateway sem o evento do pixel — e isso é esperado, não
// é erro. Por isso este funil NÃO usa clampFunnel.
export interface MetaFunnelInput {
  clicks: number;
  pageView: number;
  initiateCheckout: number;
  ordersCreated: number;
  ordersApproved: number;
}

export interface MetaFunnel extends MetaFunnelInput {
  // Percentual de cada etapa sobre os Cliques (null sem cliques).
  pctPageView: number | null;
  pctInitiateCheckout: number | null;
  pctOrdersCreated: number | null;
  pctOrdersApproved: number | null;
}

export function metaFunnel(input: MetaFunnelInput): MetaFunnel {
  const pct = (n: number) => (input.clicks > 0 ? (n / input.clicks) * 100 : null);
  return {
    ...input,
    pctPageView: pct(input.pageView),
    pctInitiateCheckout: pct(input.initiateCheckout),
    pctOrdersCreated: pct(input.ordersCreated),
    pctOrdersApproved: pct(input.ordersApproved)
  };
}

// --------------------------------------------------------- vendas por horário
// Contagem de vendas por hora do dia (00h–23h, fuso America/Sao_Paulo),
// a partir das datas de criação dos pedidos. Retorna 24 posições.
export function hourDistribution(dates: Array<Date | string>): number[] {
  const out = new Array<number>(24).fill(0);
  for (const d of dates) {
    const dt = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(dt.getTime())) continue;
    const h = Number(
      dt.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hour12: false })
    );
    if (h >= 0 && h < 24) out[h]++;
  }
  return out;
}

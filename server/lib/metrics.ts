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
  salesTaxPct: number; // imposto sobre vendas (% sobre o bruto)
  adSpendTaxPct: number;
  extraTaxPct: number;
}

export interface EnrichedOrder extends OrderLike {
  grossCents: number; // Fat Bruto
  methodFeeCents: number; // taxa da forma de pagamento
  taxCents: number; // impostos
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
  const taxCents = Math.round((grossCents * tax.salesTaxPct) / 100);
  const productCostCents = costs.get(o.product) ?? 0;
  // Fat Líq = Fat Bruto − Taxas − Impostos − Custo de Produto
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

// Funil de eventos do pixel. Nunca invertido: cada etapa é no máximo a anterior.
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

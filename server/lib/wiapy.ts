// Mapeamento do webhook da Wiapy.
// Fonte: documentação oficial — https://help.wiapy.com/pt-br/article/webhook-jtggmu/
// (lida em 2026-12-08). O payload é POST application/json com:
//   payment { id, status, amount (centavos), payment_method, type, fee,
//             dt_create, dt_update, ... }
//   subscription { ... } — {} vazio em compra avulsa
//   customer { id, name, email, mobile_phone, document }
//   checkout { id, title, amount, orderbump }
//   products [ { id, title, type, itens } ]
//   tracking { ip, useragent, fbc, fbp, utm_source, utm_medium, utm_campaign,
//              utm_content, utm_term }
// Status: paid (aprovado), unpaid (pendente), credit_card_declined (recusado),
//         refunded (estornado), chargedback (chargeback).
// Carrinho abandonado: payment/products/tracking = null.
// Autenticação: header `Authorization` com o token cru (sem "Bearer").
// O parser é defensivo: nenhum campo opcional é assumido como presente e o
// JSON bruto é sempre guardado para inspeção.
import { z } from 'zod';

// A Wiapy manda null (não ausência) nos campos opcionais que não se aplicam
// — ex.: installments null em Pix/teste (rejeitado em 2026-12-17 21:28).
// null = ausente nesses campos; id/status/amount seguem obrigatórios.
const nullishNumber = (fallback: number) =>
  z
    .number()
    .nullish()
    .transform((v) => v ?? fallback);

export const wiapyPaymentSchema = z
  .object({
    id: z.string(),
    status: z.enum(['paid', 'unpaid', 'credit_card_declined', 'refunded', 'chargedback']),
    amount: z.number(),
    payment_method: z
      .enum(['pix', 'credit_card', 'boleto'])
      .nullish()
      .transform((v) => v ?? 'pix'),
    type: z.string().nullish(),
    installments: nullishNumber(0),
    fee: nullishNumber(0),
    coupon_discount: nullishNumber(0),
    payment_method_discount: nullishNumber(0),
    orderbump_all_discount: nullishNumber(0),
    dt_create: z.string().nullish(),
    dt_update: z.string().nullish()
  })
  .passthrough();

export const wiapyPayloadSchema = z
  .object({
    payment: wiapyPaymentSchema.nullable(),
    subscription: z.record(z.unknown()).nullable().optional(),
    customer: z
      .object({
        id: z.string().nullable().optional(),
        name: z.string().nullable().optional(),
        email: z.string().nullable().optional(),
        mobile_phone: z.string().nullable().optional(),
        document: z.string().nullable().optional()
      })
      .passthrough()
      .nullable()
      .optional(),
    checkout: z
      .object({
        id: z.string().nullable().optional(),
        title: z.string().nullable().optional(),
        amount: z.number().nullable().optional(),
        orderbump: z.array(z.record(z.unknown())).nullable().optional()
      })
      .passthrough()
      .nullable()
      .optional(),
    products: z
      .array(
        z
          .object({
            id: z.string().nullable().optional(),
            title: z.string().nullable().optional(),
            type: z.string().nullable().optional()
          })
          .passthrough()
      )
      .nullable()
      .optional(),
    tracking: z
      .object({
        ip: z.string().nullable().optional(),
        useragent: z.string().nullable().optional(),
        fbc: z.string().nullable().optional(),
        fbp: z.string().nullable().optional(),
        utm_source: z.string().nullable().optional(),
        utm_medium: z.string().nullable().optional(),
        utm_campaign: z.string().nullable().optional(),
        utm_content: z.string().nullable().optional(),
        utm_term: z.string().nullable().optional(),
        src: z.string().nullable().optional(),
        sck: z.string().nullable().optional(),
        xcod: z.string().nullable().optional()
      })
      .passthrough()
      .nullable()
      .optional()
  })
  .passthrough();

export type WiapyPayload = z.infer<typeof wiapyPayloadSchema>;

export type InternalStatus = 'aprovada' | 'pendente' | 'reembolsada' | 'chargeback';

export const STATUS_MAP: Record<string, InternalStatus> = {
  paid: 'aprovada',
  unpaid: 'pendente',
  refunded: 'reembolsada',
  chargedback: 'chargeback'
};

export const PAYMENT_METHOD_MAP: Record<string, 'pix' | 'cartao' | 'boleto'> = {
  pix: 'pix',
  credit_card: 'cartao',
  boleto: 'boleto'
};

export interface MappedOrder {
  externalId: string;
  status: InternalStatus;
  product: string;
  paymentType: 'pix' | 'cartao' | 'boleto';
  amountCents: number;
  gatewayFeeCents: number;
  partnerFeeCents: number;
  email: string;
  customerName: string;
  customerPhone: string;
  customerDocument: string;
  checkoutId: string;
  date: Date;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  utmTerm: string;
  src: string;
  sck: string;
  xcod: string;
  fbc: string;
  fbp: string;
  ip: string;
  userAgent: string;
}

export type MapResult =
  | { kind: 'order'; order: MappedOrder; eventLabel: string }
  | { kind: 'event-only'; eventLabel: string; reason: string };

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

// Converte o payload da Wiapy para o formato interno.
// Retorna 'event-only' para eventos que não são pedidos
// (carrinho abandonado e cartão recusado), que são só registrados.
export function mapWiapyPayload(payload: unknown): MapResult {
  const parsed = wiapyPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error('payload inválido: ' + parsed.error.message);
  }
  const p = parsed.data;

  if (!p.payment) {
    return {
      kind: 'event-only',
      eventLabel: 'Carrinho abandonado',
      reason: 'payment null — sem pedido, só registro do evento'
    };
  }
  if (p.payment.status === 'credit_card_declined') {
    return {
      kind: 'event-only',
      eventLabel: 'Cartão de crédito recusado',
      reason: 'pagamento recusado — sem pedido, só registro do evento'
    };
  }

  const status = STATUS_MAP[p.payment.status];
  const product =
    p.checkout?.title || p.products?.[0]?.title || 'Produto sem nome';
  const tracking = p.tracking ?? {};
  const dateRaw = p.payment.dt_create ? new Date(p.payment.dt_create) : new Date();
  const date = Number.isNaN(dateRaw.getTime()) ? new Date() : dateRaw;

  return {
    kind: 'order',
    eventLabel:
      p.payment.status === 'paid'
        ? 'Pagamento aprovado'
        : p.payment.status === 'unpaid'
          ? 'Pagamento pendente'
          : p.payment.status === 'refunded'
            ? 'Pagamento estornado'
            : 'Chargeback',
    order: {
      externalId: p.payment.id,
      status,
      product,
      paymentType: PAYMENT_METHOD_MAP[p.payment.payment_method] ?? 'pix',
      amountCents: Math.round(p.payment.amount),
      gatewayFeeCents: Math.round(p.payment.fee ?? 0),
      partnerFeeCents: 0,
      email: str(p.customer?.email),
      customerName: str(p.customer?.name),
      customerPhone: str(p.customer?.mobile_phone),
      customerDocument: str(p.customer?.document),
      checkoutId: str(p.checkout?.id),
      date,
      utmSource: str(tracking.utm_source),
      utmMedium: str(tracking.utm_medium),
      utmCampaign: str(tracking.utm_campaign),
      utmContent: str(tracking.utm_content),
      utmTerm: str(tracking.utm_term),
      src: str(tracking.src),
      sck: str(tracking.sck),
      xcod: str(tracking.xcod),
      fbc: str(tracking.fbc),
      fbp: str(tracking.fbp),
      ip: str(tracking.ip),
      userAgent: str(tracking.useragent)
    }
  };
}

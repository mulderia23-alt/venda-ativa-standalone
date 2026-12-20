// Mapeamento do webhook da Hotmart (versão 2.0.0).
// Envelope: { id, creation_date, event, version, data: { product, buyer,
// purchase, commissions, producer, affiliates } }.
// Autenticação: header X-HOTMART-HOTTOK (token único da conta), validado no
// endpoint contra o token do webhook "hotmart" cadastrado no painel ou
// HOTMART_HOTTOK (env). Sem token configurado, aceita sem validar (mesmo
// modelo do webhook Wiapy) — cadastrar o hottok no painel assim que a
// Hotmart mostrar o valor na tela de configuração do webhook.
//
// Atribuição: a Hotmart NÃO devolve utm_* no webhook. O que volta é
// purchase.origin { src, sck, xcod }. O script do pixel na página grava
// xcod = visitorId do Venda Ativa e sck = id do anúncio (parte após "|" do
// utm_content, até 30 caracteres); o endpoint recupera as UTMs completas do
// evento de página daquele visitante. src/sck/xcod crus ficam no pedido.
//
// Dinheiro: purchase.price { value, currency_value } é o faturamento bruto
// da transação (12 € no Kit PT/IT; order-bump chega como transação própria
// com purchase.order_bump.is_order_bump=true e parent_purchase_transaction).
// A conversão para BRL acontece no endpoint (PTAX), aqui só extraímos os
// centavos na moeda original e a comissão do produtor (source=PRODUCER),
// cuja diferença para o preço é a taxa da Hotmart.
import { z } from 'zod';

const money = z
  .object({
    value: z.number().nullish(),
    currency_value: z.string().nullish()
  })
  .passthrough()
  .nullish();

export const hotmartPayloadSchema = z
  .object({
    id: z.string().nullish(),
    creation_date: z.number().nullish(),
    event: z.string().nullish(),
    version: z.string().nullish(),
    data: z
      .object({
        product: z
          .object({
            id: z.union([z.number(), z.string()]).nullish(),
            name: z.string().nullish(),
            ucode: z.string().nullish()
          })
          .passthrough()
          .nullish(),
        buyer: z
          .object({
            name: z.string().nullish(),
            email: z.string().nullish(),
            checkout_phone: z.string().nullish(),
            document: z.string().nullish(),
            address: z
              .object({ country_iso: z.string().nullish(), country: z.string().nullish() })
              .passthrough()
              .nullish()
          })
          .passthrough()
          .nullish(),
        purchase: z
          .object({
            transaction: z.string().nullish(),
            status: z.string().nullish(),
            order_date: z.number().nullish(),
            approved_date: z.number().nullish(),
            price: money,
            full_price: money,
            payment: z
              .object({ type: z.string().nullish(), installments_number: z.number().nullish() })
              .passthrough()
              .nullish(),
            origin: z
              .object({
                src: z.string().nullish(),
                sck: z.string().nullish(),
                xcod: z.string().nullish()
              })
              .passthrough()
              .nullish(),
            order_bump: z
              .object({
                is_order_bump: z.boolean().nullish(),
                parent_purchase_transaction: z.string().nullish()
              })
              .passthrough()
              .nullish(),
            offer: z
              .object({ code: z.string().nullish() })
              .passthrough()
              .nullish()
          })
          .passthrough()
          .nullish(),
        commissions: z
          .array(
            z
              .object({
                value: z.number().nullish(),
                currency_value: z.string().nullish(),
                source: z.string().nullish()
              })
              .passthrough()
          )
          .nullish()
      })
      .passthrough()
      .nullish()
  })
  .passthrough();

export type HotmartPayload = z.infer<typeof hotmartPayloadSchema>;
export type InternalStatus = 'aprovada' | 'pendente' | 'reembolsada' | 'chargeback';

// Eventos de compra da Hotmart 2.0.0 -> status interno. PURCHASE_COMPLETE é
// o fim do prazo de garantia (a venda já estava aprovada): mantém aprovada,
// deduplicado pela transação, sem contar Purchase de novo.
export const HOTMART_EVENT_STATUS: Record<string, InternalStatus> = {
  PURCHASE_APPROVED: 'aprovada',
  PURCHASE_COMPLETE: 'aprovada',
  PURCHASE_BILLET_PRINTED: 'pendente',
  PURCHASE_DELAYED: 'pendente',
  PURCHASE_REFUNDED: 'reembolsada',
  PURCHASE_CHARGEBACK: 'chargeback',
  PURCHASE_PROTEST: 'chargeback'
};

export const HOTMART_EVENT_LABEL: Record<string, string> = {
  PURCHASE_APPROVED: 'Compra aprovada (Hotmart)',
  PURCHASE_COMPLETE: 'Compra concluída (Hotmart)',
  PURCHASE_BILLET_PRINTED: 'Boleto gerado (Hotmart)',
  PURCHASE_DELAYED: 'Pagamento atrasado (Hotmart)',
  PURCHASE_REFUNDED: 'Reembolso (Hotmart)',
  PURCHASE_CHARGEBACK: 'Chargeback (Hotmart)',
  PURCHASE_PROTEST: 'Protesto/chargeback (Hotmart)',
  PURCHASE_CANCELED: 'Compra cancelada (Hotmart)',
  PURCHASE_EXPIRED: 'Compra expirada (Hotmart)',
  PURCHASE_OUT_OF_SHOPPING_CART: 'Carrinho abandonado (Hotmart)'
};

const PAYMENT_MAP: Record<string, string> = {
  CREDIT_CARD: 'cartao',
  DEBIT_CARD: 'cartao',
  BILLET: 'boleto',
  BOLETO: 'boleto',
  PIX: 'pix',
  PAYPAL: 'paypal',
  MBWAY: 'mbway',
  MULTIBANCO: 'multibanco'
};

export interface MappedHotmartOrder {
  externalId: string; // purchase.transaction — chave de deduplicação
  status: InternalStatus;
  product: string;
  productId: string;
  paymentType: string;
  amountCents: number; // na moeda original (ex.: 1200 = 12,00 €)
  currency: string; // EUR | BRL | USD...
  producerCommissionCents: number | null; // na moeda original
  email: string;
  customerName: string;
  customerPhone: string;
  customerDocument: string;
  checkoutId: string; // código da oferta (offer.code)
  date: Date;
  src: string;
  sck: string;
  xcod: string;
  isOrderBump: boolean;
  parentTransaction: string;
  countryIso: string;
}

export type HotmartMapResult =
  | { kind: 'order'; order: MappedHotmartOrder; eventLabel: string; event: string }
  | { kind: 'event-only'; eventLabel: string; event: string; reason: string };

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

export function mapHotmartPayload(payload: unknown): HotmartMapResult {
  const parsed = hotmartPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error('payload Hotmart inválido: ' + parsed.error.message);
  }
  const p = parsed.data;
  const event = str(p.event).toUpperCase();
  const eventLabel = HOTMART_EVENT_LABEL[event] || `Evento Hotmart ${event || 'sem nome'}`;
  const status = HOTMART_EVENT_STATUS[event];
  const purchase = p.data?.purchase;

  if (!status) {
    // Cancelada/expirada/carrinho abandonado e eventos de assinatura/área de
    // membros: só registro bruto, sem pedido (cancelada de um pedido
    // pendente não vira venda nem some do histórico).
    return { kind: 'event-only', eventLabel, event, reason: `evento ${event} sem pedido` };
  }
  if (!purchase?.transaction) {
    return { kind: 'event-only', eventLabel, event, reason: 'sem purchase.transaction' };
  }

  const price = purchase.price ?? purchase.full_price;
  const amountCents = Math.round((price?.value ?? 0) * 100);
  const currency = str(price?.currency_value || 'BRL').toUpperCase();
  const producer = (p.data?.commissions ?? []).find(
    (c) => str(c.source).toUpperCase() === 'PRODUCER'
  );
  const dateMs = purchase.approved_date || purchase.order_date || p.creation_date || Date.now();
  const date = new Date(dateMs);

  return {
    kind: 'order',
    eventLabel,
    event,
    order: {
      externalId: purchase.transaction,
      status,
      product: str(p.data?.product?.name) || 'Produto Hotmart sem nome',
      productId: str(p.data?.product?.id),
      paymentType: PAYMENT_MAP[str(purchase.payment?.type).toUpperCase()] ?? 'cartao',
      amountCents,
      currency,
      producerCommissionCents:
        producer?.value != null ? Math.round(producer.value * 100) : null,
      email: str(p.data?.buyer?.email),
      customerName: str(p.data?.buyer?.name),
      customerPhone: str(p.data?.buyer?.checkout_phone),
      customerDocument: str(p.data?.buyer?.document),
      checkoutId: str(purchase.offer?.code),
      date: Number.isNaN(date.getTime()) ? new Date() : date,
      src: str(purchase.origin?.src),
      sck: str(purchase.origin?.sck),
      xcod: str(purchase.origin?.xcod),
      isOrderBump: purchase.order_bump?.is_order_bump === true,
      parentTransaction: str(purchase.order_bump?.parent_purchase_transaction),
      countryIso: str(p.data?.buyer?.address?.country_iso)
    }
  };
}

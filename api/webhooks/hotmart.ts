// Webhook público da Hotmart: POST /api/webhooks/hotmart
// Uma URL só para os dois produtos (Kit Portugal 9344353 e Kit Itália
// 9344391): o produto é identificado por data.product.id/nome no payload.
// Autenticação: header X-HOTMART-HOTTOK validado contra o token do webhook
// "hotmart" cadastrado no painel ou HOTMART_HOTTOK (env). Se nenhum token
// estiver configurado, aceita sem validar — cadastrar o hottok no painel
// (Integrações > Webhooks) assim que configurar na Hotmart.
// Grava o pedido deduplicado por purchase.transaction, converte EUR->BRL
// pela PTAX (mesma conversão do gasto Meta), registra o evento bruto e, em
// venda aprovada, dispara o Purchase (maybeSendPurchase casa o pixel pelo
// nome exato do produto: PT só no pixel PT, IT só no pixel IT).
// Atribuição: utm_* não volta da Hotmart; volta origin {src,sck,xcod} com
// xcod = visitorId do pixel da página — as UTMs completas são recuperadas
// do evento de página (InitiateCheckout/PageView) daquele visitante.
import { and, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '../../server/db/client.js';
import * as schema from '../../server/db/schema.js';
import { mapHotmartPayload } from '../../server/lib/hotmart.js';
import { getFxRateToBrl, convertCentsToBrl } from '../../server/lib/fx.js';
import { maybeSendPurchase } from '../../server/routes.js';
import { isTestOrder } from '../../server/lib/realData.js';

function send(res: any, status: number, body: Record<string, unknown>): void {
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.json(body);
}

export default async function handler(req: any, res: any): Promise<void> {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    send(res, 405, { ok: false, error: 'Método não permitido. Use POST.' });
    return;
  }
  try {
    const db = await getDb();

    const hotmartWebhooks = await db
      .select()
      .from(schema.webhooks)
      .where(and(eq(schema.webhooks.platform, 'hotmart'), eq(schema.webhooks.status, 'ativo')));
    // Aceita qualquer token cadastrado nos webhooks Hotmart ativos (PT e IT
    // usam o mesmo hottok da conta) ou HOTMART_HOTTOK (env). Comparação com
    // trim dos dois lados: valor colado no painel pode vir com espaço/quebra
    // nas pontas e isso não pode derrubar venda real com 401.
    const expectedTokens = new Set(
      [...hotmartWebhooks.map((w) => w.token), process.env.HOTMART_HOTTOK || '']
        .map((t) => String(t || '').trim())
        .filter(Boolean)
    );

    let payload = req.body ?? {};
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { payload = {}; }
    }
    // Hottok vem no header X-HOTMART-HOTTOK; algumas entregas/testes também
    // trazem payload.hottok — aceitar os dois, sempre com trim.
    const hottok = String(
      req.headers['x-hotmart-hottok'] ||
        req.headers['X-HOTMART-HOTTOK'] ||
        (payload as Record<string, unknown>)?.hottok ||
        ''
    ).trim();
    if (expectedTokens.size > 0 && !expectedTokens.has(hottok)) {
      send(res, 401, { ok: false, error: 'Hottok inválido.' });
      return;
    }
    const mapped = mapHotmartPayload(payload);

    // Webhook do produto certo (pelo nome) só para o "último evento" da tela.
    const productName = mapped.kind === 'order' ? mapped.order.product : '';
    const webhook =
      hotmartWebhooks.find((w) =>
        productName.toLowerCase().includes('italia') || productName.toLowerCase().includes('stelle')
          ? w.name.toLowerCase().includes('itália') || w.name.toLowerCase().includes('italia')
          : w.name.toLowerCase().includes('portugal')
      ) ?? hotmartWebhooks[0];

    await db.insert(schema.webhookEvents).values({
      webhookId: webhook?.id ?? null,
      platform: 'hotmart',
      eventLabel: mapped.eventLabel,
      status: 'ok',
      rawPayload: payload as Record<string, unknown>
    });
    if (webhook) {
      await db
        .update(schema.webhooks)
        .set({ lastEventAt: new Date(), lastEventLabel: mapped.eventLabel, lastEventStatus: 'ok' })
        .where(eq(schema.webhooks.id, webhook.id));
    }

    if (mapped.kind === 'event-only') {
      send(res, 200, { ok: true, received: mapped.eventLabel, order: null });
      return;
    }

    const o = mapped.order;

    // EUR/USD -> BRL pela PTAX (AwesomeAPI reserva). Sem cotação, erro
    // declarado e 500 para a Hotmart reenviar — nunca grava euro como real.
    const fx = await getFxRateToBrl(o.currency);
    const amountBrlCents = convertCentsToBrl(o.amountCents, fx.rate);
    const producerBrlCents =
      o.producerCommissionCents != null
        ? convertCentsToBrl(o.producerCommissionCents, fx.rate)
        : null;
    const gatewayFeeCents =
      producerBrlCents != null ? Math.max(amountBrlCents - producerBrlCents, 0) : 0;

    // Atribuição pelo visitante (xcod): UTMs/fbc/fbp do evento de página.
    let utm = { utmSource: '', utmMedium: '', utmCampaign: '', utmContent: '', utmTerm: '', fbc: '', fbp: '', ip: '', userAgent: '' };
    if (o.xcod) {
      const events = await db
        .select()
        .from(schema.pixelEvents)
        .where(eq(schema.pixelEvents.visitorId, o.xcod))
        .orderBy(desc(schema.pixelEvents.occurredAt))
        .limit(10);
      const withUtm = events.find((e) => e.utmCampaign || e.utmContent) ?? events[0];
      if (withUtm) {
        utm = {
          utmSource: withUtm.utmSource, utmMedium: withUtm.utmMedium,
          utmCampaign: withUtm.utmCampaign, utmContent: withUtm.utmContent,
          utmTerm: withUtm.utmTerm, fbc: withUtm.fbc, fbp: withUtm.fbp,
          ip: withUtm.ip, userAgent: withUtm.userAgent
        };
      }
    }
    // Sem visitante casado, o sck (id do anúncio) ainda atribui ao criativo.
    if (!utm.utmContent && o.sck) utm.utmContent = o.sck;

    const isTest = isTestOrder(o);
    // Venda de teste não registra como venda real nem dispara Purchase
    // (regra do Marcos, 22/12). O evento bruto já ficou no histórico.
    if (isTest) {
      send(res, 200, { ok: true, received: mapped.eventLabel, order: null, test: true });
      return;
    }
    // Order-bump: herda atribuição do pedido pai e leva o nome dele como
    // prefixo, para casar com o pixel do país certo (PT/IT) no Purchase.
    let productLabel = o.product;
    if (o.isOrderBump && o.parentTransaction) {
      const [parent] = await db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.externalId, o.parentTransaction))
        .limit(1);
      if (parent) {
        productLabel = `${parent.product} (order-bump: ${o.product})`;
        if (!utm.utmCampaign && parent.utmCampaign) {
          utm = {
            utmSource: parent.utmSource, utmMedium: parent.utmMedium,
            utmCampaign: parent.utmCampaign, utmContent: parent.utmContent,
            utmTerm: parent.utmTerm, fbc: parent.fbc, fbp: parent.fbp,
            ip: parent.ip, userAgent: parent.userAgent
          };
        }
      }
    }

    const [row] = await db
      .insert(schema.orders)
      .values({
        externalId: o.externalId,
        status: o.status,
        product: productLabel,
        paymentType: o.paymentType,
        amountCents: amountBrlCents,
        gatewayFeeCents,
        partnerFeeCents: 0,
        email: o.email,
        customerName: o.customerName,
        customerPhone: o.customerPhone,
        customerDocument: o.customerDocument,
        checkoutId: o.checkoutId,
        date: o.date,
        utmSource: utm.utmSource,
        utmMedium: utm.utmMedium,
        utmCampaign: utm.utmCampaign,
        utmContent: utm.utmContent,
        utmTerm: utm.utmTerm,
        src: o.src,
        sck: o.sck,
        xcod: o.xcod,
        fbc: utm.fbc,
        fbp: utm.fbp,
        ip: utm.ip,
        userAgent: utm.userAgent,
        rawPayload: {
          ...(payload as Record<string, unknown>),
          _vendaAtiva: {
            currency: o.currency,
            amountOriginalCents: o.amountCents,
            fxRate: fx.rate,
            fxSource: fx.source,
            productId: o.productId,
            countryIso: o.countryIso,
            isOrderBump: o.isOrderBump,
            parentTransaction: o.parentTransaction,
            test: isTest
          }
        },
        isDemo: false,
        updatedAt: new Date()
      })
      .onConflictDoUpdate({
        target: schema.orders.externalId,
        set: {
          // Trava de transição: reenvio atrasado não regride o status
          // (pendente < aprovada < reembolsada/chargeback).
          status: sql`case
            when ${schema.orders.status} in ('reembolsada','chargeback') then ${schema.orders.status}
            when ${schema.orders.status} = 'aprovada' and ${o.status} = 'pendente' then 'aprovada'
            else ${o.status} end`,
          amountCents: amountBrlCents,
          gatewayFeeCents,
          email: o.email,
          customerName: o.customerName,
          ...(utm.utmCampaign
            ? { utmSource: utm.utmSource, utmMedium: utm.utmMedium, utmCampaign: utm.utmCampaign, utmContent: utm.utmContent, utmTerm: utm.utmTerm, src: o.src, sck: o.sck, xcod: o.xcod }
            : {}),
          updatedAt: new Date()
        }
      })
      .returning();

    if (row.status === 'aprovada' || row.status === 'pendente') {
      await maybeSendPurchase(db, row);
    }

    send(res, 200, {
      ok: true,
      received: mapped.eventLabel,
      orderId: row.id,
      status: row.status,
      amountBrlCents: row.amountCents,
      currency: o.currency,
      fxRate: fx.rate
    });
  } catch (e) {
    console.error('[venda-ativa] webhook hotmart falhou:', e);
    try {
      const db = await getDb();
      await db.insert(schema.webhookEvents).values({
        webhookId: null,
        platform: 'hotmart',
        eventLabel: 'Erro ao processar webhook Hotmart',
        status: 'erro',
        rawPayload: (req.body ?? {}) as Record<string, unknown>
      });
    } catch {
      // sem banco, não há onde registrar
    }
    // 500: a Hotmart reenvia eventos falhos; venda nunca some em silêncio.
    send(res, 500, { ok: false, error: (e as Error).message || 'Erro interno.' });
  }
}

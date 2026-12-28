// Webhook público da Wiapy: POST /api/webhooks/wiapy
// Formato do payload (doc oficial: https://help.wiapy.com/pt-br/article/webhook-jtggmu/):
//   { payment, subscription, customer, checkout, products, tracking }
// Autenticação: header `Authorization` com o token cru (sem "Bearer"),
// validado contra o token do webhook "wiapy" cadastrado no painel ou contra
// WIAPY_WEBHOOK_TOKEN (env). Se nenhum token estiver configurado, aceita sem validar.
// Responde 200 rápido; grava o pedido (deduplicado por payment.id), registra o
// evento bruto e, em venda aprovada, envia o Purchase à Meta Conversions API.
import { and, eq, sql } from 'drizzle-orm';
import { getDb, dbErrorDetail } from '../../server/db/client.js';
import * as schema from '../../server/db/schema.js';
import { mapWiapyPayload } from '../../server/lib/wiapy.js';
import { maybeSendPurchase } from '../../server/routes.js';
import { isTestOrder } from '../../server/lib/realData.js';

export default async function handler(req: any, res: any): Promise<void> {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    res.status(405);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json({ ok: false, error: 'Método não permitido. Use POST.' });
    return;
  }
  try {
    const db = await getDb();

    // --- autenticação do webhook (token opcional)
    const [webhook] = await db
      .select()
      .from(schema.webhooks)
      .where(and(eq(schema.webhooks.platform, 'wiapy'), eq(schema.webhooks.status, 'ativo')))
      .limit(1);
    const expectedToken = webhook?.token || process.env.WIAPY_WEBHOOK_TOKEN || '';
    const authHeader = String(req.headers.authorization || req.headers.Authorization || '');
    if (expectedToken && authHeader !== expectedToken) {
      res.status(401);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.json({ ok: false, error: 'Token de autenticação inválido.' });
      return;
    }

    const payload = req.body ?? {};
    const mapped = mapWiapyPayload(payload);

    // Registra o evento bruto (sempre), para inspeção na aba Testes/Eventos
    await db.insert(schema.webhookEvents).values({
      webhookId: webhook?.id ?? null,
      platform: 'wiapy',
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
      res.status(200);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.json({ ok: true, received: mapped.eventLabel, order: null });
      return;
    }

    const o = mapped.order;
    // Venda de teste não registra como venda real nem dispara Purchase
    // (regra do Marcos, 22/12). O evento bruto já ficou no histórico acima.
    if (isTestOrder(o)) {
      res.status(200);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.json({ ok: true, received: mapped.eventLabel, order: null, test: true });
      return;
    }
    // Upsert por payment.id — a Wiapy pode reenviar o mesmo evento
    const [row] = await db
      .insert(schema.orders)
      .values({
        externalId: o.externalId,
        status: o.status,
        product: o.product,
        paymentType: o.paymentType,
        amountCents: o.amountCents,
        gatewayFeeCents: o.gatewayFeeCents,
        partnerFeeCents: o.partnerFeeCents,
        email: o.email,
        customerName: o.customerName,
        customerPhone: o.customerPhone,
        customerDocument: o.customerDocument,
        checkoutId: o.checkoutId,
        date: o.date,
        utmSource: o.utmSource,
        utmMedium: o.utmMedium,
        utmCampaign: o.utmCampaign,
        utmContent: o.utmContent,
        utmTerm: o.utmTerm,
        src: o.src,
        sck: o.sck,
        xcod: o.xcod,
        fbc: o.fbc,
        fbp: o.fbp,
        ip: o.ip,
        userAgent: o.userAgent,
        rawPayload: payload as Record<string, unknown>,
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
          amountCents: o.amountCents,
          gatewayFeeCents: o.gatewayFeeCents,
          email: o.email,
          customerName: o.customerName,
          // UTMs do reenvio atualizam a atribuição (campanha/conjunto/anúncio)
          ...(o.utmCampaign ? { utmSource: o.utmSource, utmMedium: o.utmMedium, utmCampaign: o.utmCampaign, utmContent: o.utmContent, utmTerm: o.utmTerm, src: o.src, sck: o.sck, xcod: o.xcod } : {}),
          updatedAt: new Date()
        }
      })
      .returning();

    // Purchase conforme a configuração do pixel (só aprovadas / geradas e
    // aprovadas / só geradas) — maybeSendPurchase decide e deduplica.
    if (row.status === 'aprovada' || row.status === 'pendente') {
      await maybeSendPurchase(db, row);
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json({ ok: true, received: mapped.eventLabel, orderId: row.id, status: row.status });
  } catch (e) {
    console.error('[venda-ativa] webhook wiapy falhou:', e);
    try {
      const db = await getDb();
      await db.insert(schema.webhookEvents).values({
        webhookId: null,
        platform: 'wiapy',
        eventLabel: 'Erro ao processar webhook',
        status: 'erro',
        rawPayload: (req.body ?? {}) as Record<string, unknown>
      });
    } catch {
      // sem banco, não há onde registrar
    }
    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json({ ok: false, error: dbErrorDetail(e) || 'Erro interno.' });
  }
}

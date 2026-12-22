// Webhook público da Zuptos: POST /api/webhooks/zuptos
// Colar na Zuptos em Integrações > Webhooks > Adicionar Webhook: Nome
// "Venda Ativa", URL Postback = esta URL, Produtos = Encaderna na Hora +
// os 4 order bumps, Status = Pagas, Pendentes/Recusadas (se houver),
// Reembolsadas e Chargeback. A Zuptos não pede token; se um token for
// cadastrado no webhook do painel, o endpoint valida Authorization ou
// X-Zuptos-Token contra ele (e ZUPTOS_WEBHOOK_TOKEN, env).
// Grava pedido deduplicado por id da transação (prefixo zuptos:), em BRL,
// com bump discriminado quando o payload traz itens, recupera UTMs pelo
// visitante (xcod) quando a Zuptos não devolve utm_*, e em venda aprovada
// dispara o Purchase (maybeSendPurchase casa o pixel "Encaderna na Hora").
// Venda de teste nunca vira venda real nem Purchase (regra do Marcos).
import { and, desc, eq, like, sql } from 'drizzle-orm';
import { getDb } from '../../server/db/client.js';
import * as schema from '../../server/db/schema.js';
import { mapZuptosPayload } from '../../server/lib/zuptos.js';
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
    const zuptosWebhooks = await db
      .select()
      .from(schema.webhooks)
      .where(and(eq(schema.webhooks.platform, 'zuptos'), eq(schema.webhooks.status, 'ativo')));
    const expectedTokens = new Set(
      [...zuptosWebhooks.map((w) => w.token), process.env.ZUPTOS_WEBHOOK_TOKEN || '']
        .map((t) => String(t || '').trim())
        .filter(Boolean)
    );
    let payload = req.body ?? {};
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { payload = {}; }
    }
    const givenToken = String(
      req.headers['authorization'] || req.headers['x-zuptos-token'] || ''
    ).trim().replace(/^Bearer\s+/i, '');
    if (expectedTokens.size > 0 && !expectedTokens.has(givenToken)) {
      send(res, 401, { ok: false, error: 'Token inválido.' });
      return;
    }

    const mapped = mapZuptosPayload(payload);
    const webhook = zuptosWebhooks[0];
    await db.insert(schema.webhookEvents).values({
      webhookId: webhook?.id ?? null,
      platform: 'zuptos',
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
      send(res, 200, { ok: true, received: mapped.eventLabel, order: null, reason: mapped.reason });
      return;
    }

    const o = mapped.order;
    if (o.isTest || isTestOrder(o)) {
      send(res, 200, { ok: true, received: mapped.eventLabel, order: null, test: true });
      return;
    }

    // Validação anti-injeção (webhook sem token): só entra venda dos
    // checkouts/produtos/valores conhecidos do Encaderna na Hora.
    const KNOWN_CHECKOUTS = ['19f8738b186d33b4', '9c0d7e866adc2f94'];
    const KNOWN_PRODUCTS = ['encaderna na hora', 'precifique sem medo', 'encante na entrega', 'catalogo fofo que vende', 'kit de natal e datas'];
    const normTxt = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const checkoutKnown = !o.checkoutId || KNOWN_CHECKOUTS.some((c) => o.checkoutId.includes(c));
    const productKnown = KNOWN_PRODUCTS.some((n) => normTxt(o.product).includes(n));
    const KNOWN_AMOUNTS = new Set([990, 1400, 2390, 2700, 3380, 3690, 4370, 4680, 5360, 5670, 6650]);
    if (!checkoutKnown || !productKnown || !KNOWN_AMOUNTS.has(o.amountCents)) {
      send(res, 200, { ok: true, received: mapped.eventLabel, order: null, ignored: 'produto/checkout/valor fora do Encaderna na Hora' });
      return;
    }

    // Atribuição: UTMs do payload vencem; sem elas, recupera do evento de
    // página do visitante (xcod = visitorId que o script repassa ao
    // checkout); sem visitante, sck (id do anúncio) atribui ao criativo.
    let utm = {
      utmSource: o.utmSource, utmMedium: o.utmMedium, utmCampaign: o.utmCampaign,
      utmContent: o.utmContent, utmTerm: o.utmTerm,
      fbc: o.fbc, fbp: o.fbp, ip: '', userAgent: ''
    };
    if (!utm.utmCampaign && o.xcod) {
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
          utmTerm: withUtm.utmTerm,
          fbc: utm.fbc || withUtm.fbc, fbp: utm.fbp || withUtm.fbp,
          ip: withUtm.ip, userAgent: withUtm.userAgent
        };
      }
    }
    if (!utm.utmContent && o.sck) utm.utmContent = o.sck;
    if (!utm.fbc && o.fbclid) utm.fbc = `fb.1.${Date.now()}.${o.fbclid}`;

    const gatewayFeeCents =
      o.netCents !== null ? Math.max(o.amountCents - o.netCents, 0) : 0;

    // Itens discriminados que somam o total: pedido principal + um pedido
    // por bump (nome com prefixo do produto, para casar o pixel certo e o
    // bump aparecer em Pedidos). Sem itens somando o total, um pedido só.
    const existingParts = await db
      .select()
      .from(schema.orders)
      .where(like(schema.orders.externalId, `${o.externalId}%`));
    const splitExisting = existingParts.filter(
      (r) => r.externalId === o.externalId || String(r.externalId).startsWith(`${o.externalId}:item-`)
    );
    if (splitExisting.length > 1 && o.items.length <= 1) {
      const savedParts = [];
      for (const part of splitExisting) {
        const [row] = await db
          .update(schema.orders)
          .set({
            status: sql`case
              when ${schema.orders.status} in ('reembolsada','chargeback') and ${o.status} = 'pendente' then ${schema.orders.status}
              when ${schema.orders.status} = 'aprovada' and ${o.status} = 'pendente' then 'aprovada'
              else ${o.status} end`,
            updatedAt: new Date()
          })
          .where(eq(schema.orders.id, part.id))
          .returning();
        savedParts.push({ id: row.id, status: row.status, product: row.product, amountCents: row.amountCents });
      }
      send(res, 200, { ok: true, received: mapped.eventLabel, orders: savedParts, amountCents: o.amountCents });
      return;
    }

    const itemsSum = o.items.reduce((s, i) => s + i.amountCents, 0);
    const split = o.items.length > 1 && itemsSum === o.amountCents;
    const parts = split
      ? o.items.map((item, idx) => ({
          externalId: idx === 0 ? o.externalId : `${o.externalId}:item-${idx}`,
          product: item.isBump || idx > 0 ? `${o.product} (order-bump: ${item.name})` : item.name,
          amountCents: item.amountCents,
          gatewayFeeCents:
            o.amountCents > 0 ? Math.round((gatewayFeeCents * item.amountCents) / o.amountCents) : 0
        }))
      : [{
          externalId: o.externalId,
          product:
            o.items.length > 1
              ? `${o.product} (+ ${o.items.filter((i) => i.isBump).map((i) => i.name).join(', ') || 'order-bump'})`
              : o.product,
          amountCents: o.amountCents,
          gatewayFeeCents
        }];

    const saved: { id: number; status: string; product: string; amountCents: number }[] = [];
    for (const part of parts) {
      const [row] = await db
        .insert(schema.orders)
        .values({
          externalId: part.externalId,
          status: o.status,
          product: part.product,
          paymentType: o.paymentType,
          amountCents: part.amountCents,
          gatewayFeeCents: part.gatewayFeeCents,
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
              platform: 'zuptos',
              productId: o.productId,
              items: o.items,
              netCents: o.netCents,
              countryIso: 'BR'
            }
          },
          isDemo: false,
          updatedAt: new Date()
        })
        .onConflictDoUpdate({
          target: schema.orders.externalId,
          set: {
            status: sql`case
              when ${schema.orders.status} in ('reembolsada','chargeback') then ${schema.orders.status}
              when ${schema.orders.status} = 'aprovada' and ${o.status} = 'pendente' then 'aprovada'
              else ${o.status} end`,
            amountCents: part.amountCents,
            gatewayFeeCents: part.gatewayFeeCents,
            email: o.email,
            customerName: o.customerName,
            ...(utm.utmCampaign
              ? { utmSource: utm.utmSource, utmMedium: utm.utmMedium, utmCampaign: utm.utmCampaign, utmContent: utm.utmContent, utmTerm: utm.utmTerm, src: o.src, sck: o.sck, xcod: o.xcod }
              : {}),
            updatedAt: new Date()
          }
        })
        .returning();
      saved.push({ id: row.id, status: row.status, product: row.product, amountCents: row.amountCents });
      // Um Purchase por compra, com o valor total (principal + bumps):
      // bump não vira segunda conversão na Meta.
      if (part.externalId === o.externalId && (row.status === 'aprovada' || row.status === 'pendente')) {
        await maybeSendPurchase(db, { ...row, amountCents: o.amountCents, gatewayFeeCents });
      }
    }

    send(res, 200, {
      ok: true,
      received: mapped.eventLabel,
      orders: saved,
      amountCents: o.amountCents
    });
  } catch (e) {
    console.error('[venda-ativa] webhook zuptos falhou:', e);
    try {
      const db = await getDb();
      await db.insert(schema.webhookEvents).values({
        webhookId: null,
        platform: 'zuptos',
        eventLabel: 'Erro ao processar webhook Zuptos',
        status: 'erro',
        rawPayload: (req.body ?? {}) as Record<string, unknown>
      });
    } catch {
      // sem banco, não há onde registrar
    }
    send(res, 500, { ok: false, error: (e as Error).message || 'Erro interno.' });
  }
}

// Coletor público de eventos da página de vendas: POST /api/events/collect
// O script remoto do pixel (server/lib/pixel.ts) envia PageView, ViewContent,
// InitiateCheckout, AddToCart e Lead para cá, com UTMs, click IDs, fbc/fbp e
// visitorId. Grava em pixel_events (tela Eventos + funil do Resumo), com
// dedup mesmo visitante+evento em 30 min (modelo UTMify). Havendo pixel da
// Meta cadastrado com ID+token, espelha o evento na Conversions API com o
// MESMO event_id do navegador (dedup navegador+servidor na Meta).
// Público e sem login (beacon de visitante); nunca devolve nada sensível e
// o token nunca sai do servidor. Purchase NÃO entra por aqui: vem do
// webhook da Wiapy (maybeSendPurchase).
import { and, eq, gte } from 'drizzle-orm';
import { getDb } from '../../server/db/client.js';
import * as schema from '../../server/db/schema.js';
import { sendPurchaseToMeta } from '../../server/lib/capi.js';
import { isBotUserAgent, isTestEvent } from '../../server/lib/realData.js';

const ALLOWED = new Set(['PageView', 'ViewContent', 'InitiateCheckout', 'AddToCart', 'Lead']);
const DEDUP_MINUTES = 30;

function sendJson(res: any, status: number, body: Record<string, unknown>): void {
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json(body);
}

const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');

export default async function handler(req: any, res: any): Promise<void> {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if ((req.method || 'GET').toUpperCase() === 'OPTIONS') {
    res.status(204);
    res.end();
    return;
  }
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Método não permitido. Use POST.' });
    return;
  }
  try {
    let body = (req.body ?? {}) as Record<string, any>;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body) as Record<string, any>;
      } catch {
        body = {};
      }
    }
    const event = str(body.event, 40);
    if (!ALLOWED.has(event)) {
      sendJson(res, 400, { ok: false, error: 'Evento inválido.' });
      return;
    }
    const db = await getDb();
    const publicId = str(body.pixelId, 120);
    const pixels = await db.select().from(schema.pixels);
    const pixel = pixels.find((p) => p.publicId === publicId || String(p.id) === publicId) ?? null;
    // Sem pixel identificado não grava: coletor público aceitando evento
    // órfão era caminho para IC sem clique humano nenhum (22/12).
    if (!publicId || !pixel) {
      sendJson(res, 404, { ok: false, error: 'Pixel não encontrado.' });
      return;
    }
    if (pixel && !pixel.enabled) {
      sendJson(res, 200, { ok: true, ignored: 'pixel desativado' });
      return;
    }
    const visitorId = str(body.visitorId, 80);
    const now = new Date();
    const utmsEarly = (body.utms ?? {}) as Record<string, unknown>;
    const urlEarly = str(body.url, 500);
    const userAgentEarly = str(req.headers['user-agent'], 300);
    // Robô/preview e tráfego de teste não são visita nem IC de comprador:
    // não gravam evento real (era parte do IC inflado vs cliques).
    if (isBotUserAgent(userAgentEarly)) {
      sendJson(res, 200, { ok: true, ignored: 'robô/preview' });
      return;
    }
    if (isTestEvent({ utmSource: str(utmsEarly.utm_source, 200), url: urlEarly })) {
      sendJson(res, 200, { ok: true, ignored: 'tráfego de teste' });
      return;
    }
    if (visitorId) {
      const since = new Date(now.getTime() - DEDUP_MINUTES * 60 * 1000);
      const recent = await db
        .select()
        .from(schema.pixelEvents)
        .where(
          and(
            eq(schema.pixelEvents.visitorId, visitorId),
            eq(schema.pixelEvents.eventName, event),
            gte(schema.pixelEvents.occurredAt, since)
          )
        );
      if (recent.some((r) => (pixel ? r.pixelRefId === pixel.id : true))) {
        sendJson(res, 200, { ok: true, deduped: true });
        return;
      }
    }
    const utms = (body.utms ?? {}) as Record<string, unknown>;
    const clickIds = (body.clickIds ?? {}) as Record<string, unknown>;
    const ipHeader = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || '';
    const ip = str(Array.isArray(ipHeader) ? ipHeader[0] : ipHeader, 80).split(',')[0].trim();
    const userAgent = str(req.headers['user-agent'], 300);
    const url = str(body.url, 500);
    if (
      (event === 'InitiateCheckout' || event === 'AddToCart' || event === 'Lead') &&
      ip &&
      userAgent
    ) {
      const since = new Date(now.getTime() - DEDUP_MINUTES * 60 * 1000);
      const recent = await db
        .select()
        .from(schema.pixelEvents)
        .where(
          and(
            eq(schema.pixelEvents.ip, ip),
            eq(schema.pixelEvents.userAgent, userAgent),
            eq(schema.pixelEvents.eventName, event),
            gte(schema.pixelEvents.occurredAt, since)
          )
        );
      const samePage = (u: string) => (u || '').split('#')[0] === url.split('#')[0];
      if (
        recent.some(
          (r) =>
            (pixel ? r.pixelRefId === pixel.id : true) &&
            samePage(r.url) &&
            (r.utmContent || '') === str(utms.utm_content, 300) &&
            (r.utmCampaign || '') === str(utms.utm_campaign, 300)
        )
      ) {
        sendJson(res, 200, { ok: true, deduped: true });
        return;
      }
    }
    const eventId = str(body.eventId, 120) || `${event.toLowerCase()}-${visitorId}-${now.getTime()}`;

    let detail = url ? `página de vendas · ${url}` : 'página de vendas';
    let status: 'ok' | 'erro' = 'ok';
    if (pixel && pixel.platform === 'meta' && pixel.pixelId) {
      const envTokenOk = !process.env.META_CAPI_PIXEL_ID || process.env.META_CAPI_PIXEL_ID === pixel.pixelId;
      const token = pixel.accessToken || (envTokenOk ? process.env.META_CAPI_TOKEN || '' : '');
      if (token) {
        const result = await sendPurchaseToMeta({
          eventName: event,
          pixelId: pixel.pixelId,
          accessToken: token,
          eventId,
          testEventCode: pixel.testEventCode || undefined,
          fbc: str(body.fbc, 200) || undefined,
          fbp: str(body.fbp, 200) || undefined,
          ip: pixel.ipMode === 'nao_enviar' ? undefined : ip || undefined,
          userAgent: userAgent || undefined,
          eventSourceUrl: url || undefined,
          valueBrl: (() => {
            // Valor por botão (data-va-value) vence o valor padrão do pixel:
            // InitiateCheckout do Premium vale 27, não os 14 do Básico.
            const cents =
              typeof body.valueCents === 'number' && body.valueCents > 0
                ? body.valueCents
                : pixel.valueCents;
            return cents > 0 &&
              (event === 'ViewContent' || event === 'InitiateCheckout' || event === 'AddToCart')
              ? cents / 100
              : undefined;
          })(),
          currency: pixel.currency || 'BRL',
          contentName: str(body.contentName, 120) || pixel.contentName || undefined,
          numItems: event === 'InitiateCheckout' ? 1 : undefined
        });
        detail = result.sent ? `Conversions API · ${url}` : `CAPI: ${result.reason} · ${url}`;
        if (!result.sent) status = 'erro';
      }
    }

    await db.insert(schema.pixelEvents).values({
      eventName: event,
      occurredAt: now,
      status,
      detail: detail.slice(0, 500),
      pixelRefId: pixel?.id ?? null,
      visitorId,
      eventId,
      url,
      utmSource: str(utms.utm_source, 200),
      utmMedium: str(utms.utm_medium, 200),
      utmCampaign: str(utms.utm_campaign, 300),
      utmContent: str(utms.utm_content, 300),
      utmTerm: str(utms.utm_term, 200),
      src: str(utms.src, 200),
      sck: str(utms.sck, 200),
      clickIds: {
        fbclid: str(clickIds.fbclid, 300),
        gclid: str(clickIds.gclid, 300),
        kclid: str(clickIds.kclid, 300),
        ttclid: str(clickIds.ttclid, 300)
      },
      fbc: str(body.fbc, 200),
      fbp: str(body.fbp, 200),
      ip,
      userAgent
    });
    sendJson(res, 200, { ok: true });
  } catch (e) {
    console.error('[venda-ativa] collect falhou:', (e as Error).message);
    sendJson(res, 500, { ok: false, error: 'Erro interno.' });
  }
}

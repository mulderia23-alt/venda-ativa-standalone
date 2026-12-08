// Coletor público de eventos da página de vendas: POST /api/events/collect
// A página envia PageView, ViewContent e InitiateCheckout para cá (além do
// pixel da Meta, que continua falando só com a Meta). O funil do Resumo conta
// estas linhas — sem este endpoint ele fica zerado para sempre.
// Público e sem login (é um beacon chamado por visitantes); aceita só os
// eventos da lista e nunca devolve nada sensível. Não use para Purchase:
// o Purchase é registrado pelo webhook da Wiapy / maybeSendPurchase.
import { getDb } from '../../server/db/client.js';
import * as schema from '../../server/db/schema.js';

const ALLOWED = new Set(['PageView', 'ViewContent', 'InitiateCheckout']);

function sendJson(res: any, status: number, body: Record<string, unknown>): void {
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json(body);
}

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
    // O beacon envia o JSON como text/plain (sem preflight); o Vercel pode
    // entregar o corpo como string — faça o parse manual nesse caso.
    let body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body) as Record<string, unknown>;
      } catch {
        body = {};
      }
    }
    const event = typeof body.event === 'string' ? body.event : '';
    if (!ALLOWED.has(event)) {
      sendJson(res, 400, { ok: false, error: 'Evento inválido.' });
      return;
    }
    const url = typeof body.url === 'string' ? body.url.slice(0, 200) : '';
    const db = await getDb();
    await db.insert(schema.pixelEvents).values({
      eventName: event,
      occurredAt: new Date(),
      status: 'ok',
      detail: url ? `pagina de vendas · ${url}` : 'pagina de vendas'
    });
    sendJson(res, 200, { ok: true });
  } catch (e) {
    console.error('[venda-ativa] collect falhou:', (e as Error).message);
    sendJson(res, 500, { ok: false, error: 'Erro interno.' });
  }
}

// Fonte única de classificação "dado real" do Venda Ativa.
//
// Regra do Marcos (22/12/2026): só venda real fica registrada e conta no
// painel. Venda de teste/demonstração não entra em Pedidos, Resumo, Meta,
// Eventos nem lucro. O evento bruto do webhook continua no histórico
// (webhook_events), para inspeção, mas nunca vira pedido/métrica.
//
// Critério estreito de propósito: só marcadores explícitos de teste/demo
// ou os registros de teste já conhecidos. Uma venda real nunca é apagada
// por semelhança vaga (nome comum, valor baixo etc.).

export interface TestOrderLike {
  isDemo?: boolean | null;
  email?: string | null;
  externalId?: string | null;
  product?: string | null;
  customerName?: string | null;
  utmSource?: string | null;
}

export interface TestEventLike {
  isDemo?: boolean | null;
  utmSource?: string | null;
  url?: string | null;
  detail?: string | null;
  externalId?: string | null;
  userAgent?: string | null;
}

// E-mails/externalIds dos testes que já sujaram o painel (22/12: Wiapy
// aprovada+pendente de R$ 113,03, DEMO Hotmart e o pedido nº 1 João Silva).
const TEST_EMAILS = new Set([
  'teste+wiapy@venda-ativa.com',
  'teste@teste.venda-ativa',
  'demo@exemplo.com',
  'joao.silva@exemplo.com'
]);
const TEST_EXTERNAL_IDS = new Set([
  '8f7eaf7c-5d31-4d63-91c0-efb3e4f9d1a2',
  '7c2e9a14-9b8f-4e6d-a1c2-3d4e5f6a7b8c',
  'TESTE-INTEGRACAO-PT'
]);

const norm = (v?: string | null) => String(v ?? '').trim().toLowerCase();

export function isTestSource(value?: string | null): boolean {
  const v = norm(value);
  return v === 'teste' || v === 'test' || v === 'demo' || v === 'demonstracao' || v === 'demonstração';
}

export function isTestOrder(order: TestOrderLike): boolean {
  if (order.isDemo) return true;
  const email = norm(order.email);
  if (TEST_EMAILS.has(email) || email.endsWith('@teste.venda-ativa') || email === 'cliente@exemplo.com') return true;
  const externalId = String(order.externalId ?? '').trim();
  if (TEST_EXTERNAL_IDS.has(externalId) || /^TESTE-/i.test(externalId)) return true;
  if (norm(order.product) === 'produto de teste wiapy') return true;
  if (norm(order.customerName) === 'cliente demonstração' || norm(order.customerName) === 'cliente demonstracao') return true;
  if (isTestSource(order.utmSource)) return true;
  return false;
}

export function isRealOrder(order: TestOrderLike): boolean {
  return !isTestOrder(order);
}

export function isTestEvent(event: TestEventLike): boolean {
  if (event.isDemo) return true;
  if (isTestSource(event.utmSource)) return true;
  const url = norm(event.url);
  if (/[?&]utm_source=(teste|test|demo)(&|#|$)/.test(url)) return true;
  const detail = norm(event.detail);
  if (detail === 'demonstração' || detail === 'demonstracao' || detail.includes('evento de demonstração')) return true;
  const externalId = String(event.externalId ?? '').trim();
  if (TEST_EXTERNAL_IDS.has(externalId) || /^TESTE-/i.test(externalId)) return true;
  return false;
}

export function isRealEvent(event: TestEventLike): boolean {
  if (isTestEvent(event)) return false;
  // Robô/preview gravado antes do filtro na coleta (22/12) também não é
  // visita nem IC de comprador — a leitura aplica a mesma regra.
  if (isBotUserAgent(event.userAgent)) return false;
  return true;
}

export interface DedupeEventLike {
  eventName: string;
  occurredAt: Date | string;
  visitorId?: string | null;
  eventId?: string | null;
  pixelRefId?: number | null;
  ip?: string | null;
  userAgent?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  url?: string | null;
}

// Mesma regra da coleta (api/events/collect.ts): mesmo visitante + mesmo
// evento + mesmo pixel dentro de 30 min conta UMA vez. Aplicada também na
// leitura para o histórico gravado antes do dedup não inflar IC/visitas.
// Sem identidade (visitorId e IP+UA vazios) não dá para provar duplicata:
// o evento fica, exceto eventId idêntico repetido.
export function dedupeEvents<T extends DedupeEventLike>(events: T[]): T[] {
  const sorted = [...events].sort(
    (a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime()
  );
  const lastKept = new Map<string, number>();
  const seenEventIds = new Set<string>();
  const out: T[] = [];
  for (const e of sorted) {
    const eventId = String(e.eventId ?? '').trim();
    if (eventId && e.eventName !== 'Purchase') {
      if (seenEventIds.has(eventId)) continue;
      seenEventIds.add(eventId);
    }
    const visitor = String(e.visitorId ?? '').trim();
    const ipUa =
      e.ip && e.userAgent ? `${e.ip}|${e.userAgent}` : '';
    const identity = visitor || ipUa;
    if (identity && e.eventName !== 'Purchase') {
      const key = `${identity}|${e.eventName}|${e.pixelRefId ?? ''}`;
      const t = new Date(e.occurredAt).getTime();
      const last = lastKept.get(key);
      if (last != null && t - last < 30 * 60 * 1000) continue;
      lastKept.set(key, t);
    }
    out.push(e);
  }
  // Volta para a ordem de exibição (mais recente primeiro).
  return out.sort(
    (a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime()
  );
}

// Bots/crawlers/previews conhecidos não são visita nem IC de comprador.
// UA vazio não entra aqui (navegador in-app pode omitir) — só assinatura
// explícita de robô.
// WhatsApp só é robô no preview de link (UA começa com "WhatsApp/");
// navegador dentro do WhatsApp de visitante real NÃO pode cair aqui.
// "preview/monitor" soltos também derrubavam UA real: só assinaturas
// explícitas de robô/preview.
const BOT_UA =
  /(\bbot\b|bot\/|crawler|spider|crawling|headless|phantomjs|puppeteer|playwright|lighthouse|pagespeed|facebookexternalhit|facebot|meta-externalagent|telegrambot|slackbot|discordbot|twitterbot|linkedinbot|googlebot|bingbot|yandex|baiduspider|duckduckbot|applebot|semrush|ahrefs|mj12bot|dotbot|petalbot|linkpreview|urlpreview|uptime|pingdom|statuscake|curl\/|wget\/|python-requests|go-http-client)/i;
const BOT_UA_START = /^whatsapp\//i;

export function isBotUserAgent(userAgent?: string | null): boolean {
  const ua = String(userAgent ?? '');
  return BOT_UA_START.test(ua.trim()) || BOT_UA.test(ua);
}

// Trava de transição de status do pedido: evento atrasado/reenvio nunca
// regride venda aprovada para pendente, nem desfaz reembolso/chargeback.
// pendente < aprovada < reembolsada/chargeback (terminais).
const STATUS_RANK: Record<string, number> = {
  pendente: 0,
  aprovada: 1,
  reembolsada: 2,
  chargeback: 2
};
export function nextOrderStatus(current: string, incoming: string): string {
  const cur = STATUS_RANK[current] ?? 0;
  const inc = STATUS_RANK[incoming] ?? 0;
  return inc >= cur ? incoming : current;
}

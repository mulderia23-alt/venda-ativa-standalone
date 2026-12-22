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
  return !isTestEvent(event);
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

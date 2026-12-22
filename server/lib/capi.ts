// Meta Conversions API (server-side): envia o evento Purchase quando uma venda
// é aprovada. O token vem de META_CAPI_TOKEN (env) ou do token guardado no pixel
// (campo mascarado na UI — nunca devolvido pela API). Sem token, nada é enviado.
export interface PurchaseEventInput {
  eventName?: string; // PageView | ViewContent | InitiateCheckout | AddToCart | Lead | Purchase
  pixelId: string;
  accessToken: string; // já resolvido (pixel ou env); vazio = não envia
  eventId: string; // id do pagamento — deduplicação na Meta
  valueBrl?: number; // valor em reais (opcional: 'não enviar')
  currency?: string; // moeda do valor (padrão BRL)
  contentName?: string;
  contentType?: string;
  numItems?: number;
  testEventCode?: string;
  email?: string;
  phone?: string;
  countryIso?: string;
  fbc?: string;
  fbp?: string;
  ip?: string;
  userAgent?: string;
  eventSourceUrl?: string;
}

export interface CapiResult {
  sent: boolean;
  reason: string;
  metaResponse?: unknown;
}

import { createHash } from 'node:crypto';
function sha256(value: string): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex');
}

// fbc/fbp só entram no formato que a Meta aceita (fb.<subdomain>.<ts>.<...>).
// Valor fora do formato era uma das causas do HTTP 400 recorrente: melhor
// omitir o campo do que derrubar o evento inteiro.
export function validFbc(value?: string): string | undefined {
  const v = String(value ?? '').trim();
  return /^fb\.\d+\.\d+\..+/.test(v) ? v : undefined;
}
export function validFbp(value?: string): string | undefined {
  const v = String(value ?? '').trim();
  return /^fb\.\d+\.\d+\.\d+$/.test(v) ? v : undefined;
}

// Telefone para hash: a Meta exige código do país. Com país conhecido,
// número nacional ganha o DDI certo (PT 351, IT 39, BR 55...). Sem país,
// só aceita número já internacional reconhecível — 10 dígitos ambíguos
// (pode ser IT) são omitidos: hash errado é pior que ausência.
const DIAL: Record<string, string> = {
  BR: '55', PT: '351', IT: '39', ES: '34', FR: '33', US: '1', MX: '52', AR: '54', CO: '57', CL: '56', PE: '51'
};
export function phoneForHash(phone?: string, countryIso?: string): string | undefined {
  const raw = String(phone ?? '').trim();
  let digits = raw.replace(/\D/g, '');
  if (!digits) return undefined;
  const dial = DIAL[String(countryIso ?? '').trim().toUpperCase()];
  if (dial) {
    if (digits.startsWith(dial) && digits.length > dial.length + 8) {
      // já internacional
    } else {
      digits = digits.replace(/^0+/, '');
      digits = `${dial}${digits}`;
    }
    return digits.length >= 11 && digits.length <= 15 ? digits : undefined;
  }
  if (raw.startsWith('+')) {
    return digits.length >= 11 && digits.length <= 15 ? digits : undefined;
  }
  // BR nacional inequívoco: DDD + 9 + 8 dígitos (11) ou DDD + fixo (10,
  // terceiro dígito 2-5). 10 dígitos começando com 3xx é celular italiano
  // sem DDI: omite em vez de carimbar 55.
  if (/^[1-9]\d9\d{8}$/.test(digits)) return `55${digits}`;
  if (/^[1-9]\d[245]\d{7}$/.test(digits)) return `55${digits}`; // terceiro dígito 3 é ambíguo com celular IT
  if (/^55[1-9]\d9?\d{8}$/.test(digits)) return digits;
  if (/^351\d{9}$/.test(digits) || /^39\d{9,10}$/.test(digits)) return digits;
  return undefined;
}

export async function sendPurchaseToMeta(input: PurchaseEventInput): Promise<CapiResult> {
  if (!input.accessToken) {
    return { sent: false, reason: 'sem token da Conversions API (META_CAPI_TOKEN não configurado)' };
  }
  if (!input.pixelId || !/^\d+$/.test(String(input.pixelId).trim())) {
    return { sent: false, reason: 'pixel sem ID numérico da Meta configurado' };
  }
  const userData: Record<string, unknown> = {};
  const email = String(input.email ?? '').trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) userData.em = [sha256(email)];
  const phone = phoneForHash(input.phone, input.countryIso);
  if (phone) userData.ph = [sha256(phone)];
  const fbc = validFbc(input.fbc);
  if (fbc) userData.fbc = fbc;
  const fbp = validFbp(input.fbp);
  if (fbp) userData.fbp = fbp;
  if (input.ip) userData.client_ip_address = input.ip;
  if (input.userAgent) userData.client_user_agent = input.userAgent;
  if (Object.keys(userData).length === 0) {
    return {
      sent: false,
      reason: 'sem dado de usuário válido para a Conversions API (e-mail, telefone, fbc/fbp, IP ou navegador)'
    };
  }

  const eventName = input.eventName || 'Purchase';
  // custom_data só com valor de verdade: mandar {currency} sem value em
  // PageView/ViewContent/IC derrubava o evento com HTTP 400. Sem valor,
  // o evento vai limpo (content_name quando houver).
  const customData: Record<string, unknown> = {};
  if (input.valueBrl != null && Number.isFinite(input.valueBrl) && input.valueBrl > 0) {
    customData.value = Math.round(input.valueBrl * 100) / 100;
    customData.currency = /^[A-Za-z]{3}$/.test(input.currency || '') ? (input.currency as string).toUpperCase() : 'BRL';
  }
  if (input.contentName && customData.value != null) customData.content_name = input.contentName;
  // content_type/num_items só acompanham valor: custom_data parcial sem
  // value/currency não está provado que a Meta aceita (400 recorrente).
  if (customData.value != null) {
    customData.content_type = input.contentType || 'product';
    if (input.numItems != null && input.numItems > 0) customData.num_items = input.numItems;
  }

  const event: Record<string, unknown> = {
    event_name: eventName,
    event_time: Math.floor(Date.now() / 1000),
    event_id: input.eventId,
    // Sem URL da página (Purchase de webhook) não inventa event_source_url:
    // action_source system_generated é o que a Meta aceita nesse caso.
    action_source: input.eventSourceUrl ? 'website' : 'system_generated',
    user_data: userData
  };
  if (input.eventSourceUrl && /^https?:\/\//i.test(input.eventSourceUrl)) {
    event.event_source_url = input.eventSourceUrl;
  }
  if (Object.keys(customData).length > 0) event.custom_data = customData;

  const body: Record<string, unknown> = { data: [event] };
  const testCode = input.testEventCode || process.env.META_TEST_EVENT_CODE;
  if (testCode) body.test_event_code = testCode;

  const url = `https://graph.facebook.com/v19.0/${encodeURIComponent(input.pixelId)}/events?access_token=${encodeURIComponent(input.accessToken)}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = (await res.json().catch(() => null)) as
      | { error?: { message?: string; code?: number; error_subcode?: number; fbtrace_id?: string } }
      | null;
    if (!res.ok) {
      // Guarda a causa que a Meta devolveu (sem token) — "HTTP 400" seco
      // não permitia diagnosticar nada na tela de Eventos.
      const err = json?.error;
      const parts = [
        `Meta respondeu HTTP ${res.status}`,
        err?.message ? String(err.message).slice(0, 240) : '',
        err?.code != null ? `código ${err.code}` : '',
        err?.error_subcode != null ? `subcódigo ${err.error_subcode}` : '',
        err?.fbtrace_id ? `fbtrace ${err.fbtrace_id}` : ''
      ].filter(Boolean);
      return { sent: false, reason: parts.join(' · '), metaResponse: json };
    }
    return { sent: true, reason: 'ok', metaResponse: json };
  } catch (e) {
    return { sent: false, reason: `erro de rede: ${(e as Error).message}` };
  }
}

// Gera o snippet fbq completo para instalar na página de vendas.
export function pixelSnippet(pixelId: string, checkoutEvent: string): string {
  const initCheckout =
    checkoutEvent === 'botao_pagina'
      ? `\n  // Início de checkout: dispara ao clicar em qualquer botão de compra\n  document.querySelectorAll('a[href*="pay.wiapy.com"], a[href*="checkout"]').forEach(function (el) {\n    el.addEventListener('click', function () { fbq('track', 'InitiateCheckout'); });\n  });`
      : checkoutEvent === 'pagina_checkout'
        ? `\n  // Início de checkout: dispara na abertura da página de checkout\n  if (location.href.indexOf('pay.wiapy.com') !== -1) { fbq('track', 'InitiateCheckout'); }`
        : '';
  return `<!-- Meta Pixel Code -->\n<script>\n!function(f,b,e,v,n,t,s)\n{if(f.fbq)return;n=f.fbq=function(){n.callMethod?\nn.callMethod.apply(n,arguments):n.queue.push(arguments)};\nif(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';\nn.queue=[];t=b.createElement(e);t.async=!0;\nt.src=v;s=b.getElementsByTagName(e)[0];\ns.parentNode.insertBefore(t,s)}(window, document,'script',\n'https://connect.facebook.net/en_US/fbevents.js');\nfbq('init', '${pixelId}');\nfbq('track', 'PageView');\nfbq('track', 'ViewContent');${initCheckout}\n</script>\n<noscript><img height="1" width="1" style="display:none"\nsrc="https://www.facebook.com/tr?id=${pixelId}&ev=PageView&noscript=1"\n/></noscript>\n<!-- End Meta Pixel Code -->`;
}

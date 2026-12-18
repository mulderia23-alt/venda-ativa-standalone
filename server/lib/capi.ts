// Meta Conversions API (server-side): envia o evento Purchase quando uma venda
// é aprovada. O token vem de META_CAPI_TOKEN (env) ou do token guardado no pixel
// (campo mascarado na UI — nunca devolvido pela API). Sem token, nada é enviado.
export interface PurchaseEventInput {
  eventName?: string; // PageView | ViewContent | InitiateCheckout | AddToCart | Lead | Purchase
  pixelId: string;
  accessToken: string; // já resolvido (pixel ou env); vazio = não envia
  eventId: string; // id do pagamento — deduplicação na Meta
  valueBrl?: number; // valor em reais (opcional: 'não enviar')
  testEventCode?: string;
  email?: string;
  phone?: string;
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

export async function sendPurchaseToMeta(input: PurchaseEventInput): Promise<CapiResult> {
  if (!input.accessToken) {
    return { sent: false, reason: 'sem token da Conversions API (META_CAPI_TOKEN não configurado)' };
  }
  if (!input.pixelId) {
    return { sent: false, reason: 'pixel sem ID configurado' };
  }
  const userData: Record<string, unknown> = {};
  if (input.email) userData.em = [sha256(input.email)];
  if (input.phone) userData.ph = [sha256(input.phone.replace(/\D/g, ''))];
  if (input.fbc) userData.fbc = input.fbc;
  if (input.fbp) userData.fbp = input.fbp;
  if (input.ip) userData.client_ip_address = input.ip;
  if (input.userAgent) userData.client_user_agent = input.userAgent;

  const body: Record<string, unknown> = {
    data: [
      {
        event_name: input.eventName || 'Purchase',
        event_time: Math.floor(Date.now() / 1000),
        event_id: input.eventId,
        event_source_url: input.eventSourceUrl || undefined,
        action_source: 'website',
        user_data: userData,
        custom_data: input.valueBrl == null ? { currency: 'BRL' } : { currency: 'BRL', value: input.valueBrl }
      }
    ]
  };
  const testCode = input.testEventCode || process.env.META_TEST_EVENT_CODE;
  if (testCode) body.test_event_code = testCode;

  const url = `https://graph.facebook.com/v19.0/${encodeURIComponent(input.pixelId)}/events?access_token=${encodeURIComponent(input.accessToken)}`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return { sent: false, reason: `Meta respondeu HTTP ${res.status}`, metaResponse: json };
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

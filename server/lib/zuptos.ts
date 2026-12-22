// Mapeamento do webhook da Zuptos.
// A Zuptos não publica o formato do payload (conferido 22/12/2026: a ajuda
// pública só diz Integrações > Webhooks > Adicionar Webhook, com Nome, URL
// Postback, Produtos e Status — Pagas, Chargeback, Reembolsadas — e que não
// pede token). Por isso o leitor é tolerante: procura os campos por vários
// nomes prováveis (pt/en, aninhados em data/order/pedido/venda/transacao…)
// e o endpoint guarda o payload bruto inteiro para auditoria. Na primeira
// venda real, conferir o bruto em Integrações/Eventos e apertar o mapa se
// algum campo vier com nome fora daqui — nunca chutar valor/status: sem
// status reconhecido ou sem valor, vira só registro bruto (event-only).
//
// Status conhecidos da tela da Zuptos: Pagas (aprovada), Chargeback,
// Reembolsadas. Pendente/recusada entram se o produtor marcar esses status
// no webhook (Pix gerado, cartão recusado do recuperador etc.).
export type InternalStatus = 'aprovada' | 'pendente' | 'reembolsada' | 'chargeback';

export interface MappedZuptosItem {
  name: string;
  amountCents: number;
  isBump: boolean;
}

export interface MappedZuptosOrder {
  externalId: string;
  status: InternalStatus;
  product: string;
  productId: string;
  checkoutId: string;
  paymentType: string; // pix | cartao | boleto
  amountCents: number; // bruto total em BRL (centavos)
  netCents: number | null; // líquido do produtor, se vier
  items: MappedZuptosItem[]; // itens/bumps discriminados, se vierem
  email: string;
  customerName: string;
  customerPhone: string;
  customerDocument: string;
  date: Date;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  utmTerm: string;
  src: string;
  sck: string;
  xcod: string;
  fbc: string;
  fbp: string;
  fbclid: string;
  isTest: boolean;
}

export type ZuptosMapResult =
  | { kind: 'order'; order: MappedZuptosOrder; eventLabel: string }
  | { kind: 'event-only'; eventLabel: string; reason: string };

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}
function normKey(k: string): string {
  return k.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Coleta todos os objetos aninhados (payload, data, order, customer, utm…)
// para procurar campo por nome em qualquer nível razoável.
function flatten(root: unknown, depth = 0, out: Obj[] = []): Obj[] {
  if (!isObj(root) || depth > 4) return out;
  out.push(root);
  for (const v of Object.values(root)) {
    if (isObj(v)) flatten(v, depth + 1, out);
  }
  return out;
}

function pick(objs: Obj[], names: string[]): unknown {
  // Prioridade é a ordem da lista, não a ordem das chaves no JSON:
  // status vence type/event, order_id vence id genérico etc.
  for (const name of names) {
    const wanted = normKey(name);
    for (const o of objs) {
      for (const [k, v] of Object.entries(o)) {
        if (normKey(k) === wanted && v !== null && v !== undefined && v !== '') return v;
      }
    }
  }
  return undefined;
}
function pickStr(objs: Obj[], names: string[]): string {
  return str(pick(objs, names));
}

// Dinheiro: número pode vir em reais (14, 14.0, "14,00", "R$ 14,00") ou em
// centavos (1400) com nome *_cents/centavos. Nome manda: *cent* = centavos;
// senão, valor com casas ou <= 999 é reais; inteiro >= 1000 sem casa é
// centavos (nenhum produto daqui custa R$ 1.000+ no checkout).
export function moneyToCents(value: unknown, keyHint = ''): number | null {
  if (value === null || value === undefined || value === '') return null;
  let n: number;
  if (typeof value === 'number') n = value;
  else {
    const s = String(value).replace(/[R$\s]/g, '');
    // "1.400" pt-BR é milhar (1400), não 1,40.
    n = Number(/^\d{1,3}(\.\d{3})+$/.test(s) ? s.replace(/\./g, '') : s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  }
  if (!Number.isFinite(n) || n < 0) return null;
  if (/cent/i.test(keyHint)) return Math.round(n);
  if (Number.isInteger(n) && n >= 100) return n; // lowticket: 990/1400/2700 são centavos
  return Math.round(n * 100);
}

function pickMoney(objs: Obj[], names: string[]): number | null {
  for (const name of names) {
    const wanted = normKey(name);
    for (const o of objs) {
      for (const [k, v] of Object.entries(o)) {
        if (normKey(k) !== wanted) continue;
        const cents = moneyToCents(v, k);
        if (cents !== null && cents > 0) return cents;
      }
    }
  }
  return null;
}

const STATUS_MAP: Record<string, InternalStatus> = {
  paga: 'aprovada', pagas: 'aprovada', pago: 'aprovada', paid: 'aprovada',
  aprovada: 'aprovada', aprovado: 'aprovada', approved: 'aprovada',
  confirmada: 'aprovada', confirmado: 'aprovada', completed: 'aprovada',
  concluida: 'aprovada', sucesso: 'aprovada', success: 'aprovada',
  pendente: 'pendente', pending: 'pendente', aguardando: 'pendente',
  aguardandopagamento: 'pendente', gerada: 'pendente', gerado: 'pendente',
  processando: 'pendente', processing: 'pendente', pixgerado: 'pendente',
  recusada: 'pendente', recusado: 'pendente', declined: 'pendente',
  negada: 'pendente', failed: 'pendente', cancelada: 'pendente',
  cancelado: 'pendente', canceled: 'pendente', cancelled: 'pendente',
  expirada: 'pendente', expired: 'pendente',
  reembolsada: 'reembolsada', reembolsadas: 'reembolsada', reembolsado: 'reembolsada',
  reembolso: 'reembolsada', refunded: 'reembolsada', refund: 'reembolsada',
  chargeback: 'chargeback', chargebacks: 'chargeback', contestada: 'chargeback', disputada: 'chargeback'
};

const STATUS_LABEL: Record<InternalStatus, string> = {
  aprovada: 'Venda paga (Zuptos)',
  pendente: 'Venda pendente/recusada (Zuptos)',
  reembolsada: 'Reembolso (Zuptos)',
  chargeback: 'Chargeback (Zuptos)'
};

function paymentType(raw: string): string {
  const s = raw.toLowerCase();
  if (s.includes('pix')) return 'pix';
  if (s.includes('boleto') || s.includes('billet')) return 'boleto';
  return 'cartao';
}

function parseDate(objs: Obj[]): Date {
  const raw = pick(objs, [
    'paid_at', 'approved_at', 'payment_date', 'data_pagamento', 'data_aprovacao',
    'created_at', 'data_criacao', 'order_date', 'data_pedido', 'date', 'data',
    'timestamp', 'created', 'updated_at'
  ]);
  if (typeof raw === 'number' && raw > 0) {
    const d = new Date(raw > 1e12 ? raw : raw * 1000);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const s = str(raw);
  if (s) {
    const d = new Date(s.replace(' ', 'T'));
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

function parseItems(payload: unknown): MappedZuptosItem[] {
  const arrays: unknown[] = [];
  const visit = (v: unknown, depth: number) => {
    if (depth > 4 || !isObj(v)) return;
    for (const [k, val] of Object.entries(v)) {
      if (Array.isArray(val) && /item|produto|product|bump|oferta|offer/i.test(k)) arrays.push(val);
      else if (isObj(val)) visit(val, depth + 1);
    }
  };
  visit(payload, 0);
  const items: MappedZuptosItem[] = [];
  for (const arr of arrays as unknown[][]) {
    for (const raw of arr) {
      if (!isObj(raw)) continue;
      const objs = flatten(raw);
      const name = pickStr(objs, ['name', 'nome', 'product_name', 'produto', 'title', 'titulo']);
      const cents =
        pickMoney(objs, ['amount_cents', 'price_cents', 'valor_centavos']) ??
        pickMoney(objs, ['amount', 'price', 'valor', 'preco', 'total']);
      if (!name || !cents) continue;
      const bumpFlag = pick(objs, ['is_order_bump', 'order_bump', 'is_bump', 'bump']);
      const type = pickStr(objs, ['type', 'tipo', 'kind']);
      items.push({
        name,
        amountCents: cents,
        isBump: bumpFlag === true || /bump/i.test(type)
      });
    }
    if (items.length) break;
  }
  return items;
}

export function mapZuptosPayload(payload: unknown): ZuptosMapResult {
  const objs = flatten(payload);
  const statusRaw = pickStr(objs, [
    'status', 'situacao', 'payment_status', 'order_status', 'status_pagamento',
    'event', 'evento', 'type', 'tipo_evento'
  ]);
  const status = STATUS_MAP[normKey(statusRaw)];
  if (!status) {
    return {
      kind: 'event-only',
      eventLabel: `Evento Zuptos ${statusRaw || 'sem status'}`,
      reason: `status não reconhecido: ${statusRaw || '(vazio)'}`
    };
  }

  const externalId = pickStr(objs, [
    'transaction_id', 'payment_id', 'order_id', 'pedido_id', 'sale_id',
    'venda_id', 'id_transacao', 'transacao_id', 'code', 'codigo', 'id'
  ]);
  const amountCents =
    pickMoney(objs, ['amount_cents', 'total_cents', 'valor_centavos', 'amount_in_cents']) ??
    pickMoney(objs, [
      'amount', 'total', 'valor', 'valor_total', 'total_amount', 'price',
      'preco', 'valor_pago', 'paid_amount', 'gross_amount', 'valor_bruto'
    ]);
  if (!externalId || !amountCents) {
    return {
      kind: 'event-only',
      eventLabel: STATUS_LABEL[status],
      reason: !externalId ? 'sem id da transação/pedido' : 'sem valor da venda'
    };
  }

  const netCents =
    pickMoney(objs, ['net_cents', 'liquido_centavos']) ??
    pickMoney(objs, [
      'net_amount', 'valor_liquido', 'liquido', 'producer_amount',
      'valor_produtor', 'amount_net', 'receivable'
    ]);

  const items = parseItems(payload);
  const product =
    pickStr(objs, ['product_name', 'nome_produto', 'produto_nome']) ||
    items.find((i) => !i.isBump)?.name ||
    pickStr(objs, ['product', 'produto', 'offer_name', 'nome_oferta', 'name', 'nome']) ||
    'Encaderna na Hora';

  // UTMs: campos utm_* em qualquer nível, ou dentro de tracking/origin/utm.
  const utm = (key: string) => pickStr(objs, [key]);
  const testFlag = pick(objs, ['is_test', 'test', 'teste', 'sandbox', 'is_sandbox']);

  return {
    kind: 'order',
    eventLabel: STATUS_LABEL[status],
    order: {
      externalId: `zuptos:${externalId}`,
      status,
      product,
      productId: pickStr(objs, ['product_id', 'produto_id', 'id_produto']),
      checkoutId: pickStr(objs, ['checkout_id', 'offer_id', 'oferta_id', 'checkout']),
      paymentType: paymentType(
        pickStr(objs, ['payment_method', 'metodo_pagamento', 'forma_pagamento', 'payment_type', 'method', 'meio_pagamento'])
      ),
      amountCents,
      netCents: netCents !== null && netCents < amountCents ? netCents : null,
      items,
      email: pickStr(objs, ['email', 'customer_email', 'buyer_email', 'comprador_email']),
      customerName: pickStr(objs, ['customer_name', 'buyer_name', 'nome_comprador', 'comprador', 'customer', 'name', 'nome']),
      customerPhone: pickStr(objs, ['phone', 'telefone', 'celular', 'whatsapp', 'customer_phone', 'buyer_phone']),
      customerDocument: pickStr(objs, ['document', 'documento', 'cpf', 'cnpj', 'customer_document']),
      date: parseDate(objs),
      utmSource: utm('utm_source'),
      utmMedium: utm('utm_medium'),
      utmCampaign: utm('utm_campaign'),
      utmContent: utm('utm_content'),
      utmTerm: utm('utm_term'),
      src: pickStr(objs, ['src']),
      sck: pickStr(objs, ['sck']),
      xcod: pickStr(objs, ['xcod']),
      fbc: pickStr(objs, ['fbc']),
      fbp: pickStr(objs, ['fbp']),
      fbclid: pickStr(objs, ['fbclid']),
      isTest: testFlag === true || String(testFlag).toLowerCase() === 'true'
    }
  };
}

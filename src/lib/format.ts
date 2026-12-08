// Formatação pt-BR (R$, datas GMT-3, percentuais). Null = "—".
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const num = new Intl.NumberFormat('pt-BR');
const num1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const num2 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const fmtBRL = (cents: number | null | undefined) =>
  cents == null ? '—' : brl.format(cents / 100);
export const fmtInt = (n: number | null | undefined) => (n == null ? '—' : num.format(n));
export const fmtRatio = (n: number | null | undefined) => (n == null ? '—' : `${num2.format(n)}x`);
export const fmtPct = (n: number | null | undefined) => (n == null ? '—' : `${num1.format(n)}%`);
export const fmtPct2 = (n: number | null | undefined) => (n == null ? '—' : `${num2.format(n)}%`);

export const STATUS_LABEL: Record<string, string> = {
  aprovada: 'Aprovada',
  pendente: 'Pendente',
  reembolsada: 'Reembolsada',
  chargeback: 'Chargeback'
};

export const PAYMENT_LABEL: Record<string, string> = {
  pix: 'Pix',
  cartao: 'Cartão',
  boleto: 'Boleto'
};

export function fmtDate(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function fmtDateTime(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export function todayISO(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

export function monthStartISO(): string {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  return first.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

export function toCSV(rows: Array<Record<string, unknown>>, headers: string[]): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return s.includes(';') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(';'), ...rows.map((r) => headers.map((h) => esc(r[h])).join(';'))].join('\n');
}

export function downloadText(filename: string, text: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// Gera a URL de checkout com UTMs preservadas (script de passagem de UTMs).
export function buildUtmUrl(base: string, p: Record<string, string>): string {
  const url = new URL(base);
  for (const [k, v] of Object.entries(p)) {
    if (v) url.searchParams.set(k, v);
  }
  return url.toString();
}

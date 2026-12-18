// Cotação para converter gasto/orçamento da moeda da conta Meta para BRL.
// Fonte pública: AwesomeAPI (bid do dia). Cache em memória do processo;
// se a fonte cair, usa a última cotação conhecida (stale) em vez de gravar
// dólar como se fosse real. Sem nenhuma cotação conhecida, lança erro —
// nunca converte no escuro.
export interface FxRate {
  currency: string; // moeda de origem (ex.: USD)
  rate: number; // 1 unidade da moeda = rate BRL
  source: string;
  quotedAt: string; // ISO
  stale: boolean;
}

const cache = new Map<string, FxRate>();
const TTL_MS = 30 * 60 * 1000;
const fetchedAt = new Map<string, number>();

export function convertCentsToBrl(cents: number, rate: number): number {
  return Math.round(cents * rate);
}
export function convertBrlCentsToCurrency(centsBrl: number, rate: number): number {
  return Math.round(centsBrl / rate);
}

export async function getFxRateToBrl(
  currencyRaw: string,
  fetchImpl: typeof fetch = fetch
): Promise<FxRate> {
  const currency = String(currencyRaw || 'BRL').toUpperCase();
  if (currency === 'BRL') {
    return { currency, rate: 1, source: 'moeda da conta já é BRL', quotedAt: new Date().toISOString(), stale: false };
  }
  const cached = cache.get(currency);
  if (cached && Date.now() - (fetchedAt.get(currency) ?? 0) < TTL_MS) return cached;
  try {
    const res = await fetchImpl(
      `https://economia.awesomeapi.com.br/json/last/${currency}-BRL`,
      { signal: AbortSignal.timeout(10000) }
    );
    const json = (await res.json().catch(() => null)) as Record<
      string,
      { bid?: string; create_date?: string }
    > | null;
    const row = json?.[`${currency}BRL`];
    const rate = row?.bid ? parseFloat(row.bid) : NaN;
    if (!res.ok || !Number.isFinite(rate) || rate <= 0) {
      throw new Error(`cotação ${currency}-BRL indisponível (HTTP ${res.status})`);
    }
    const fx: FxRate = {
      currency,
      rate,
      source: 'AwesomeAPI (bid)',
      quotedAt: row?.create_date ? new Date(row.create_date.replace(' ', 'T') + '-03:00').toISOString() : new Date().toISOString(),
      stale: false
    };
    cache.set(currency, fx);
    fetchedAt.set(currency, Date.now());
    return fx;
  } catch (e) {
    if (cached) return { ...cached, stale: true };
    throw new Error(
      `Não foi possível obter a cotação ${currency}→BRL para converter o gasto da conta: ${(e as Error).message}`
    );
  }
}

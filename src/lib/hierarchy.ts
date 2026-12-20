// Seleção hierárquica da tela de plataforma (modelo UTMify):
// marcar uma conta/campanha/conjunto filtra os níveis ABAIXO dele
// (Campanhas → Conjuntos → Anúncios). A seleção sobrevive à troca de aba;
// o nível atual nunca é filtrado pela própria seleção, para dar para
// marcar/desmarcar sem a linha sumir da tela.
//
// Identidade por nome composto (conta|campanha|conjunto): as linhas de
// anúncio não trazem o meta_id do pai, só os nomes — incluir a conta e a
// campanha na chave evita misturar conjuntos homônimos de campanhas
// diferentes.

export type HierarchyLevel = 'account' | 'campaign' | 'adset' | 'ad';

export interface HierarchyRow {
  accountName: string;
  campaignName: string;
  adsetName: string;
  adName: string;
}

export interface HierarchySelection {
  accounts: string[]; // chaves de conta
  campaigns: string[]; // chaves conta|campanha
  adsets: string[]; // chaves conta|campanha|conjunto
}

export const emptyHierarchy = (): HierarchySelection => ({ accounts: [], campaigns: [], adsets: [] });

const SEP = '\u0001';
export const accountKey = (r: HierarchyRow) => r.accountName;
export const campaignKey = (r: HierarchyRow) => [r.accountName, r.campaignName].join(SEP);
export const adsetKey = (r: HierarchyRow) => [r.accountName, r.campaignName, r.adsetName].join(SEP);

export function keyForLevel(level: HierarchyLevel, r: HierarchyRow): string {
  if (level === 'account') return accountKey(r);
  if (level === 'campaign') return campaignKey(r);
  return adsetKey(r);
}

export function isHierarchyEmpty(sel: HierarchySelection): boolean {
  return sel.accounts.length === 0 && sel.campaigns.length === 0 && sel.adsets.length === 0;
}

function toggleIn(list: string[], key: string, on: boolean): string[] {
  const set = new Set(list);
  if (on) set.add(key);
  else set.delete(key);
  return [...set];
}

// Marca/desmarca uma linha na seleção hierárquica. Desmarcar uma campanha
// também limpa os conjuntos dela (senão o filtro de anúncio continuaria
// preso a um conjunto de campanha desmarcada).
export function toggleHierarchy(
  sel: HierarchySelection,
  level: HierarchyLevel,
  r: HierarchyRow,
  on: boolean
): HierarchySelection {
  if (level === 'account') {
    const key = accountKey(r);
    return {
      accounts: toggleIn(sel.accounts, key, on),
      campaigns: on ? sel.campaigns : sel.campaigns.filter((k) => !k.startsWith(key + SEP)),
      adsets: on ? sel.adsets : sel.adsets.filter((k) => !k.startsWith(key + SEP))
    };
  }
  if (level === 'campaign') {
    const key = campaignKey(r);
    return {
      ...sel,
      campaigns: toggleIn(sel.campaigns, key, on),
      adsets: on ? sel.adsets : sel.adsets.filter((k) => !k.startsWith(key + SEP))
    };
  }
  if (level === 'adset') {
    return { ...sel, adsets: toggleIn(sel.adsets, adsetKey(r), on) };
  }
  return sel;
}

// A linha aparece neste nível respeitando a seleção dos níveis acima?
export function matchesHierarchy(level: HierarchyLevel, r: HierarchyRow, sel: HierarchySelection): boolean {
  if (level === 'account') return true;
  if (sel.accounts.length > 0 && !sel.accounts.includes(accountKey(r))) return false;
  if (level === 'campaign') return true;
  if (sel.campaigns.length > 0 && !sel.campaigns.includes(campaignKey(r))) return false;
  if (level === 'adset') return true;
  if (sel.adsets.length > 0 && !sel.adsets.includes(adsetKey(r))) return false;
  return true;
}

// Rótulos legíveis da seleção (para o aviso "filtrando por …").
export function hierarchyLabels(sel: HierarchySelection): string[] {
  const last = (k: string) => k.split(SEP).filter(Boolean).pop() ?? k;
  return [
    ...sel.accounts.map((k) => `Conta: ${last(k)}`),
    ...sel.campaigns.map((k) => `Campanha: ${last(k)}`),
    ...sel.adsets.map((k) => `Conjunto: ${last(k)}`)
  ];
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type PlatformRow, type MetaConnection } from '../lib/api';
import { fmtBRL, fmtDateTime, fmtInt, fmtPct, fmtRatio, todayISO } from '../lib/format';
import { Card, Btn, ErrorBox, Empty, Modal, Field, Tabs, Toggle, useConfirm, Badge, PeriodFilter, PageHead } from '../components/ui';
import {
  emptyHierarchy, hierarchyLabels, isHierarchyEmpty, keyForLevel, matchesHierarchy,
  toggleHierarchy, type HierarchySelection
} from '../lib/hierarchy';

const LEVELS = [
  { id: 'account', label: 'Contas' },
  { id: 'campaign', label: 'Campanhas' },
  { id: 'adset', label: 'Conjuntos' },
  { id: 'ad', label: 'Anúncios' }
] as const;
type Level = (typeof LEVELS)[number]['id'];

const PLATFORM_LABEL: Record<string, string> = { meta: 'Meta', tiktok: 'TikTok', kwai: 'Kwai', google: 'Google', taboola: 'Taboola' };
const LEVEL_LABEL: Record<Level, string> = { account: 'Conta', campaign: 'Campanha', adset: 'Conjunto', ad: 'Anúncio' };
const PAGE_SIZE = 100;

type SortKey =
  | 'spendCents' | 'grossCents' | 'profitCents' | 'roas' | 'marginPct' | 'roiPct'
  | 'initiateCheckout' | 'cpiCents' | 'cpcCents' | 'ctrPct' | 'cpmCents'
  | 'impressions' | 'clicks' | 'cpvCents';

function relTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000) return 'agora mesmo';
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `há ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `há ${h} h`;
  return fmtDateTime(iso);
}

export default function Plataforma({ platform, from, to, refreshKey, onPeriod, onRefresh }: { platform: string; from: string; to: string; refreshKey: number; onPeriod?: (f:string,t:string)=>void; onRefresh?: () => void }) {
  const [level, setLevel] = useState<Level>('campaign');
  const [rows, setRows] = useState<PlatformRow[]>([]);
  const [untracked, setUntracked] = useState(0);
  const [pageViews, setPageViews] = useState(0);
  const [campaignProducts, setCampaignProducts] = useState<Record<string, string>>({});
  const [apiEnabled, setApiEnabled] = useState<Array<{ name: string; accountId: string }>>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // Seleção hierárquica (conta/campanha/conjunto marcados): filtra os
  // níveis abaixo e NÃO se perde ao trocar de aba (bug 20/12: selecionar
  // campanha+conjunto e ir para Anúncios mostrava todos). Separada do
  // `selected` de ações em massa, que é por nível e limpa a cada carga.
  const [hierarchy, setHierarchy] = useState<HierarchySelection>(emptyHierarchy());
  const [showSpend, setShowSpend] = useState(false);
  const [bulkValue, setBulkValue] = useState('');
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [metricsUpdatedAt, setMetricsUpdatedAt] = useState<string | null>(null);
  const [eventsUpdatedAt, setEventsUpdatedAt] = useState<string | null>(null);
  const [conn, setConn] = useState<MetaConnection | null>(null);
  const [connLoaded, setConnLoaded] = useState(false);
  const [nameFilter, setNameFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('qualquer');
  const [accountFilter, setAccountFilter] = useState('');
  const [productFilter, setProductFilter] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('profitCents');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(0);
  const [info, setInfo] = useState('');
  const [busyIds, setBusyIds] = useState<Set<number>>(new Set());
  const [actionLog, setActionLog] = useState<Array<{ id: number; action: string; name: string; beforeValue: string; afterValue: string; status: string; detail: string; createdAt: string }>>([]);
  const autoSyncTried = useRef(false);
  const ALL_COLS = ['vendas','cpa','gastos','faturamento','lucro','roas','margem','roi','ic','cpi','cpc','ctr','cpm','impressoes','cliques','bidcap','gastomin','gastomax','cpv'];
  const DEFAULT_COLS = ALL_COLS.filter((c) => !['bidcap', 'gastomin', 'gastomax', 'cpv'].includes(c));
  const [cols, setCols] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('va-cols-' + platform) || 'null') as string[] | null;
      if (!saved) return DEFAULT_COLS;
      // Padrão antigo salvo (com colunas sempre "—") migra para o novo.
      if (saved.length === ALL_COLS.length && ALL_COLS.every((c) => saved.includes(c))) return DEFAULT_COLS;
      return saved.filter((c) => ALL_COLS.includes(c));
    } catch { return DEFAULT_COLS; }
  });
  const [showCols, setShowCols] = useState(false);
  const [draftCols, setDraftCols] = useState<string[]>(cols);
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setLoading(true);
    api
      .platform(platform, level, from, to)
      .then((r) => {
        setRows(r.rows);
        // Remarca os checkboxes que fazem parte da seleção hierárquica
        // deste nível, para a seleção continuar visível ao voltar de aba.
        const keys =
          level === 'account' ? hierarchy.accounts : level === 'campaign' ? hierarchy.campaigns : level === 'adset' ? hierarchy.adsets : [];
        setSelected(new Set(r.rows.filter((row) => keys.includes(keyForLevel(level, row))).map((row) => row.id)));
        setUntracked(r.untrackedSales);
        setPageViews(r.pageViews);
        setCampaignProducts(r.campaignProducts);
        setApiEnabled(r.enabledAccounts ?? []);
        setMetricsUpdatedAt(r.metricsUpdatedAt ?? null);
        setEventsUpdatedAt(r.eventsUpdatedAt ?? null);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };

  useEffect(load, [platform, level, from, to, refreshKey]);

  // Conexão real com o Gerenciador (só Meta tem conexão com a API).
  // A mensagem "Nunca sincronizado" só some quando há conexão real com token
  // E um sync executado (lastSyncAt só é gravado pelo sync).
  useEffect(() => {
    if (platform !== 'meta') {
      setLastSync(null);
      setConn(null);
      setConnLoaded(true);
      return;
    }
    setConnLoaded(false);
    api.metaActionLog().then((r) => setActionLog(r.log)).catch(() => undefined);
    api
      .metaConnection()
      .then(async (r) => {
        setConn(r.connection);
        setLastSync(r.connection?.lastSyncAt ?? null);
        // Auto-sync ao abrir: se o último sync tiver mais de 10 min (ou
        // nunca), busca os dados novos sozinho — igual à UTMify.
        const c = r.connection;
        const stale =
          !c?.lastSyncAt || Date.now() - new Date(c.lastSyncAt).getTime() > 10 * 60000;
        if (c && stale && c.accounts.some((a) => a.enabled) && !autoSyncTried.current) {
          autoSyncTried.current = true;
          try {
            const res = await api.syncMeta({ auto: true });
            if (!res.skipped) {
              setLastSync(new Date().toISOString());
              load();
            }
          } catch {
            // Silencioso: o botão Sincronizar em Integrações mostra o erro.
          }
        }
      })
      .catch(() => undefined)
      .finally(() => setConnLoaded(true));
  }, [platform, refreshKey]);

  useEffect(() => {
    setPage(0);
  }, [nameFilter, statusFilter, accountFilter, productFilter, level, platform, from, to, hierarchy]);

  // Conta desligada sai do filtro: seleção antiga volta para Todas (ligadas).
  useEffect(() => {
    if (platform === 'meta' && accountFilter && connLoaded && !accountOptions.includes(accountFilter)) {
      setAccountFilter('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, connLoaded, accountFilter, platform]);

  const levelName = (r: PlatformRow) =>
    level === 'account' ? r.accountName : level === 'campaign' ? r.campaignName : level === 'adset' ? r.adsetName : r.adName;

  // Filtros da tela Meta (modelo UTMify). TikTok/Kwai não têm filtros.
  const filtered = useMemo(() => {
    if (platform !== 'meta') return rows;
    const name = nameFilter.trim().toLowerCase();
    return rows.filter((r) => {
      if (!matchesHierarchy(level, r, hierarchy)) return false;
      if (name && !levelName(r).toLowerCase().includes(name)) return false;
      if (statusFilter !== 'qualquer' && r.status !== statusFilter) return false;
      if (accountFilter && r.accountName !== accountFilter) return false;
      if (productFilter && (campaignProducts[r.campaignName] ?? '') !== productFilter) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, platform, nameFilter, statusFilter, accountFilter, productFilter, campaignProducts, level, hierarchy]);

  const withCpv = useMemo(
    () =>
      filtered.map((r) => ({
        ...r,
        cpvCents: pageViews > 0 ? Math.round(r.spendCents / pageViews) : null
      })),
    [filtered, pageViews]
  );

  // Ordenação: gasto decrescente por padrão; clique no cabeçalho alterna.
  const sorted = useMemo(() => {
    if (platform !== 'meta') return withCpv;
    const arr = [...withCpv];
    const dir = sortDir === 'desc' ? -1 : 1;
    arr.sort((a, b) => {
      const av = (a as unknown as Record<string, number | null>)[sortKey] ?? -Infinity;
      const bv = (b as unknown as Record<string, number | null>)[sortKey] ?? -Infinity;
      if (av === bv) return 0;
      return av > bv ? dir : -dir;
    });
    return arr;
  }, [withCpv, platform, sortKey, sortDir]);

  const pageRows = sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));

  // Totais do rodapé (sobre as linhas filtradas, não só a página).
  const totals = useMemo(() => {
    const t = { spend: 0, gross: 0, net: 0, profit: 0, ic: 0, impressions: 0, clicks: 0 };
    for (const r of filtered) {
      t.spend += r.spendCents;
      t.gross += r.grossCents;
      t.net += r.netCents;
      t.profit += r.profitCents;
      t.ic += r.initiateCheckout;
      t.impressions += r.impressions;
      t.clicks += r.clicks;
    }
    return {
      ...t,
      roas: t.spend > 0 ? t.gross / t.spend : null,
      margin: t.net !== 0 ? (t.profit / t.net) * 100 : null,
      roi: t.spend > 0 ? (t.net / t.spend) * 100 : null,
      cpi: t.ic > 0 ? Math.round(t.spend / t.ic) : null,
      cpc: t.clicks > 0 ? Math.round(t.spend / t.clicks) : null,
      ctr: t.impressions > 0 ? (t.clicks / t.impressions) * 100 : null,
      cpm: t.impressions > 0 ? Math.round((t.spend / t.impressions) * 1000) : null,
      cpv: pageViews > 0 ? Math.round(t.spend / pageViews) : null
    };
  }, [filtered, pageViews]);

  // Filtro de Conta lista SÓ contas ligadas na chavinha (regra UTMify).
  const accountOptions =
    platform === 'meta'
      ? [...new Set([
          ...(conn?.accounts.filter((a) => a.enabled).map((a) => a.name) ?? []),
          ...apiEnabled.map((a) => a.name)
        ].filter(Boolean))]
      : [...new Set(rows.map((r) => r.accountName).filter(Boolean))];
  const productOptions = [...new Set(Object.values(campaignProducts).filter(Boolean))];
  const enabledAccounts = accountOptions.length;

  const toggle = (id: number) => {
    const next = new Set(selected);
    const on = !next.has(id);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
    const row = rows.find((r) => r.id === id);
    if (row && level !== 'ad') setHierarchy((h) => toggleHierarchy(h, level, row, on));
  };

  const toggleAllPage = () => {
    const allOn = selected.size === pageRows.length && pageRows.length > 0;
    setSelected(allOn ? new Set() : new Set(pageRows.map((r) => r.id)));
    if (level !== 'ad') {
      setHierarchy((h) => pageRows.reduce((acc, r) => toggleHierarchy(acc, level, r, !allOn), h));
    }
  };

  const clearHierarchy = () => {
    setHierarchy(emptyHierarchy());
    setSelected(new Set());
  };

  // Clique no nome desce um nível já filtrando por aquela linha
  // (campanha → conjuntos dela; conjunto → anúncios dele).
  const drillDown = (r: PlatformRow) => {
    if (level === 'ad') return;
    setHierarchy((h) => toggleHierarchy(h, level, r, true));
    setLevel(level === 'account' ? 'campaign' : level === 'campaign' ? 'adset' : 'ad');
  };

  const runBulk = async (ids: number[], action: string, valueCents = 0) => {
    setInfo('');
    setBusyIds(new Set(ids));
    try {
      const r = await api.bulkPlatform(ids, action, valueCents);
      const failed = r.results.filter((x) => !x.ok);
      if (failed.length > 0) {
        setInfo('');
        setError(failed.map((f) => `${f.name}: ${f.error}`).join(' · '));
      } else {
        setError('');
        setInfo(
          action === 'pausar'
            ? 'Pausado na Meta e confirmado.'
            : action === 'ativar'
              ? 'Ativado na Meta e confirmado.'
              : 'Orçamento atualizado na Meta e confirmado.'
        );
      }
      api.metaActionLog().then((x) => setActionLog(x.log)).catch(() => undefined);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyIds(new Set());
    }
  };

  const bulk = async (action: string) => {
    if (selected.size === 0) return;
    const valueCents = bulkValue ? Math.round(Number(bulkValue.replace(',', '.')) * 100) : 0;
    setBulkValue('');
    await runBulk([...selected], action, valueCents);
  };

  // Interruptor da linha: pausa/ativa NA META (confirmado relendo o objeto).
  const toggleRow = (r: PlatformRow, active: boolean) => {
    if (!r.metaId) return;
    void runBulk([r.id], active ? 'ativar' : 'pausar');
  };

  // Editar orçamento diário da linha (campanha CBO ou conjunto ABO).
  const editBudget = (r: PlatformRow) => {
    const atual = ((r.budgetCents ?? 0) / 100).toFixed(2).replace('.', ',');
    const input = window.prompt(
      `Orçamento de "${levelName(r)}" em R$ (convertido para a moeda da conta na Meta):`,
      atual
    );
    if (input === null) return;
    const cents = Math.round(Number(input.replace(/\./g, '').replace(',', '.')) * 100);
    if (!Number.isFinite(cents) || cents <= 0) {
      setError('Orçamento inválido: informe um valor maior que zero, ex.: 50,00.');
      return;
    }
    void runBulk([r.id], 'definir_orcamento', cents);
  };

  const removeSelected = () => {
    ask(`Excluir ${selected.size} ${selected.size === 1 ? 'linha' : 'linhas'} de métrica?`, async () => {
      try {
        await api.deletePlatformRows([...selected]);
        load();
      } catch (e) {
        setError((e as Error).message);
      }
    });
  };

  const sortTh = (label: string, key?: SortKey, title?: string) => (
    <th
      className="num"
      title={title}
      onClick={
        key
          ? () => {
              if (sortKey === key) setSortDir(sortDir === 'desc' ? 'asc' : 'desc');
              else {
                setSortKey(key);
                setSortDir('desc');
              }
            }
          : undefined
      }
      style={key ? { cursor: 'pointer' } : undefined}
    >
      {label}
      {sortKey === key ? (sortDir === 'desc' ? ' ↓' : ' ↑') : ''}
    </th>
  );

  const COLDEF: Record<string,{label:string;key?:SortKey;cell:(r:PlatformRow&{cpvCents:number|null})=>React.ReactNode;total:()=>React.ReactNode}> = {
    vendas:{label:'VENDAS',cell:r=>fmtInt(r.salesApproved),total:()=>fmtInt(filtered.reduce((a,r)=>a+r.salesApproved,0))},
    cpa:{label:'CPA',cell:r=>fmtBRL(r.cpaCents),total:()=>fmtBRL(filtered.reduce((a,r)=>a+r.salesApproved,0)>0?Math.round(totals.spend/filtered.reduce((a,r)=>a+r.salesApproved,0)):null)},
    gastos:{label:'GASTOS',key:'spendCents',cell:r=>fmtBRL(r.spendCents),total:()=>fmtBRL(totals.spend)},
    faturamento:{label:'FATURAMENTO',key:'grossCents',cell:r=>fmtBRL(r.grossCents),total:()=>fmtBRL(totals.gross)},
    lucro:{label:'LUCRO',key:'profitCents',cell:r=>fmtBRL(r.profitCents),total:()=>fmtBRL(totals.profit)},
    roas:{label:'ROAS',key:'roas',cell:r=>fmtRatio(r.roas),total:()=>fmtRatio(totals.roas)},
    margem:{label:'MARGEM',key:'marginPct',cell:r=>fmtPct(r.marginPct),total:()=>fmtPct(totals.margin)},
    roi:{label:'ROI',key:'roiPct',cell:r=>fmtPct(r.roiPct),total:()=>fmtPct(totals.roi)},
    ic:{label:'IC',key:'initiateCheckout',cell:r=>fmtInt(r.initiateCheckout),total:()=>fmtInt(totals.ic)},
    cpi:{label:'CPI',key:'cpiCents',cell:r=>fmtBRL(r.cpiCents),total:()=>fmtBRL(totals.cpi)},
    cpc:{label:'CPC',key:'cpcCents',cell:r=>fmtBRL(r.cpcCents),total:()=>fmtBRL(totals.cpc)},
    ctr:{label:'CTR',key:'ctrPct',cell:r=>fmtPct(r.ctrPct),total:()=>fmtPct(totals.ctr)},
    cpm:{label:'CPM',key:'cpmCents',cell:r=>fmtBRL(r.cpmCents),total:()=>fmtBRL(totals.cpm)},
    impressoes:{label:'IMPRESSÕES',key:'impressions',cell:r=>fmtInt(r.impressions),total:()=>fmtInt(totals.impressions)},
    cliques:{label:'CLIQUES',key:'clicks',cell:r=>fmtInt(r.clicks),total:()=>fmtInt(totals.clicks)},
    bidcap:{label:'BID CAP',cell:()=> '—',total:()=>'—'},
    gastomin:{label:'GASTO MÍNIMO',cell:()=> '—',total:()=>'—'},
    gastomax:{label:'GASTO MÁXIMO',cell:()=> '—',total:()=>'—'},
    cpv:{label:'CPV',key:'cpvCents',cell:r=>fmtBRL(r.cpvCents),total:()=>fmtBRL(totals.cpv)}
  };

  return (
    <div>
      <PageHead
        title={PLATFORM_LABEL[platform] ?? platform}
        subtitle={platform === 'meta' ? 'Resultado dos anúncios no Facebook e Instagram, por campanha, conjunto e anúncio.' : undefined}
      />
      {confirmNode}
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      {info && (
        <div className="warn-box" style={{ marginBottom: 12 }}>
          {info}{' '}
          <button type="button" onClick={() => setInfo('')} aria-label="Fechar">
            ×
          </button>
        </div>
      )}
      <Card
        title={PLATFORM_LABEL[platform] ?? platform}
        subtitle="Ordenado por lucro. Gasto e cliques vêm da sincronização; IC e vendas, do pixel e do webhook."
        actions={
          // A Meta NÃO tem gasto manual: o gasto vem somente do sync automático
          // do Gerenciador. TikTok/Kwai não têm conexão automática, então o
          // manual continua sendo o único jeito lá.
          platform === 'meta' ? (
            <div className="row">
              <button className="gear-btn" title="Personalizar colunas" onClick={() => { setDraftCols(cols); setShowCols(true); }}>⚙</button>
              <Btn variant="primary" onClick={() => onRefresh?.()}>Atualizar</Btn>
            </div>
          ) : (
            <div className="row">
              <Btn variant="primary" onClick={() => setShowSpend(true)}>
                + Gasto manual
              </Btn>
            </div>
          )
        }
      >
        <Tabs tabs={LEVELS.map((l) => ({ id: l.id, label: l.label }))} value={level} onChange={(v) => setLevel(v as Level)} />
        {platform === 'meta' && !isHierarchyEmpty(hierarchy) && (
          <div className="warn-box" style={{ marginTop: 8 }}>
            Mostrando só a seleção — {hierarchyLabels(hierarchy).join(' · ')}{' '}
            <Btn onClick={clearHierarchy}>Limpar seleção (ver todos)</Btn>
          </div>
        )}
        {platform === 'meta' && (
          <>
            <p className="muted" style={{ marginTop: 8 }}>
              {lastSync
                ? `Gasto e cliques sincronizados ${relTime(lastSync)}${metricsUpdatedAt ? ` · última linha do período registrada ${relTime(metricsUpdatedAt)}` : ''}${eventsUpdatedAt ? ` · último evento do pixel ${relTime(eventsUpdatedAt)}` : ''}.`
                : 'Nunca sincronizado — conecte o Meta Ads em Integrações para trazer as campanhas do Gerenciador de Anúncios.'}
            </p>
            {connLoaded && !conn && (
              <div className="row" style={{ margin: '8px 0' }}>
                <Btn variant="primary" onClick={() => (window.location.href = '/api/meta/oauth/start')}>
                  Conectar com o Facebook
                </Btn>
                <span className="muted">Conecte seu perfil para trazer as campanhas do Gerenciador de Anúncios.</span>
              </div>
            )}
            {conn && enabledAccounts === 0 && (
              <div className="empty-account-box">
                <strong>Nenhuma conta de anúncio ligada.</strong> Por padrão, nada aparece aqui —
                ligue o interruptor da conta que você quer trabalhar em{' '}
                <strong>Integrações → Anúncios</strong> e só campanhas, conjuntos e anúncios dela
                vão aparecer, ativados ou pausados.
              </div>
            )}
            {untracked > 0 && (
              <div className="warn-box">
                {untracked} {untracked === 1 ? 'venda aprovada' : 'vendas aprovadas'} sem UTM de campanha — não dá para saber de qual
                anúncio vieram. Confira se o script de UTMs está na página de vendas.
              </div>
            )}
            <div className="filters">
              <PeriodFilter from={from} to={to} onPeriod={onPeriod} />
              <label className="field">
                <span className="field-label">Nome da {LEVEL_LABEL[level].toLowerCase()}</span>
                <input value={nameFilter} onChange={(e) => setNameFilter(e.target.value)} placeholder="Buscar…" />
              </label>
              <label className="field">
                <span className="field-label">Status</span>
                <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="qualquer">Qualquer</option>
                  <option value="ativo">Ativa</option>
                  <option value="pausado">Pausada</option><option value="arquivada">Arquivada</option><option value="excluida">Excluída</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">Conta de Anúncio</span>
                <select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}>
                  <option value="">Qualquer</option>
                  {accountOptions.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Produto</span>
                <select value={productFilter} onChange={(e) => setProductFilter(e.target.value)}>
                  <option value="">Qualquer</option>
                  {productOptions.map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </label>
            </div>
          </>
        )}
        {selected.size > 0 && (
          <div className="row" style={{ marginBottom: 12 }}>
            <span className="muted">{selected.size} {selected.size === 1 ? 'selecionada' : 'selecionadas'}</span>
            {level !== 'account' && <Btn onClick={() => bulk('ativar')}>Ativar</Btn>}
            {level !== 'account' && <Btn onClick={() => bulk('pausar')}>Pausar</Btn>}
            {(level === 'campaign' || level === 'adset') && (
              <>
                <input
                  style={{ width: 130 }}
                  placeholder="Valor R$ (orçamento)"
                  value={bulkValue}
                  onChange={(e) => setBulkValue(e.target.value)}
                />
                <Btn onClick={() => bulk('aumentar_orcamento')}>+ Orçamento</Btn>
                <Btn onClick={() => bulk('diminuir_orcamento')}>− Orçamento</Btn>
                <Btn onClick={() => bulk('definir_orcamento')}>Definir orçamento</Btn>
              </>
            )}
            <Btn variant="danger" onClick={removeSelected}>
              Excluir
            </Btn>
          </div>
        )}
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : rows.length === 0 ? (
          <Empty>
            {platform === 'meta'
              ? enabledAccounts === 0
                ? 'Nenhuma conta ligada — tabela vazia, Totais zerados. Ligue o interruptor da conta em Integrações → Anúncios.'
                : 'Nenhuma linha neste nível/período para as contas ligadas.'
              : `${PLATFORM_LABEL[platform] ?? platform} não conectado — tabela vazia, Totais zerados. Cadastre um gasto manual ou importe vendas com UTMs.`}
          </Empty>
        ) : platform === 'meta' ? (
          <>
            {filtered.length === 0 && (
              <Empty>Nenhuma linha neste nível para a seleção/filtros atuais. <Btn onClick={clearHierarchy}>Limpar seleção (ver todos)</Btn></Empty>
            )}
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th><input type="checkbox" checked={selected.size === pageRows.length && pageRows.length > 0} onChange={toggleAllPage} /></th>
                    <th>STATUS</th>
                    <th>{LEVEL_LABEL[level].toUpperCase()}</th>
                    {(level === 'adset' || level === 'ad') && <th>CAMPANHA</th>}
                    {level === 'ad' && <th>CONJUNTO</th>}
                    {(level === 'campaign' || level === 'adset') && <th className="num" title="Orçamento diário na Meta — clique para editar">ORÇAMENTO</th>}
                    <th>ÚLT. ATUALIZAÇÃO</th>
                    {cols.map(c => sortTh(COLDEF[c].label, COLDEF[c].key))}
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                      </td>
                      <td>
                        <span
                          title={
                            r.metaId
                              ? `Pausar/ativar na Meta${r.effectiveStatus ? ` (status na Meta: ${r.effectiveStatus})` : ''}`
                              : 'Sem ID da Meta — sincronize para habilitar o interruptor.'
                          }
                        >
                          <Toggle
                            checked={r.status === 'ativo'}
                            disabled={!r.metaId || r.id < 0 || busyIds.has(r.id)}
                            label={`Status: ${r.status}`}
                            onChange={(v) => toggleRow(r, v)}
                          />
                        </span>
                      </td>
                      <td>{level==='ad' ? <>{levelName(r)}</> : (
                        <button type="button" className="link-btn" title={`Ver ${level === 'account' ? 'campanhas' : level === 'campaign' ? 'conjuntos' : 'anúncios'} de ${levelName(r)}`} onClick={() => drillDown(r)}>{levelName(r)}</button>
                      )}{r.metaId && <div className="muted" style={{fontSize:11}}>ID {r.metaId}</div>}</td>
                      {(level === 'adset' || level === 'ad') && <td>{r.campaignName}</td>}
                      {level === 'ad' && <td>{r.adsetName}</td>}
                      {(level === 'campaign' || level === 'adset') && (
                        <td className="num">
                          {r.metaId && r.id > 0 && (r.budgetCents ?? 0) > 0 ? (
                            <button
                              type="button"
                              className="link-btn"
                              disabled={busyIds.has(r.id)}
                              title="Editar orçamento na Meta"
                              onClick={() => editBudget(r)}
                            >
                              {fmtBRL(r.budgetCents)}
                            </button>
                          ) : (
                            <span className="muted" title="Orçamento fica no outro nível (CBO = campanha, ABO = conjunto)">
                              —
                            </span>
                          )}
                        </td>
                      )}
                      <td className="muted">{r.updatedAt ? relTime(r.updatedAt) : '—'}</td>
                      {cols.map(c => <td key={c} className="num">{COLDEF[c].cell(r)}</td>)}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3 + ((level==='adset'||level==='ad')?1:0) + (level==='ad'?1:0) + ((level==='campaign'||level==='adset')?1:0) + 1}><strong>Totais</strong></td>
                    {cols.map(c => <td key={c} className="num"><strong>{COLDEF[c].total()}</strong></td>)}
                  </tr>
                </tfoot>
              </table>
            </div>
            {totalPages > 1 && (
              <div className="pagination">
                <span>
                  {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, sorted.length)} de {fmtInt(sorted.length)}
                </span>
                <Btn disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Anterior</Btn>
                <Btn disabled={page + 1 >= totalPages} onClick={() => setPage(page + 1)}>Próxima ›</Btn>
              </div>
            )}
          </>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>
                    <input type="checkbox" checked={selected.size === rows.length && rows.length > 0} onChange={() => setSelected(selected.size === rows.length ? new Set() : new Set(rows.map((r) => r.id)))} />
                  </th>
                  <th>Nome</th>
                  <th>Status</th>
                  <th className="num" title="Quanto você gastou com anúncios">Gasto</th>
                  <th className="num" title="Vendas com pagamento confirmado">Vendas</th>
                  <th className="num" title="Total das vendas aprovadas, já descontada a taxa do gateway">Faturamento</th>
                  <th className="num" title="Lucro = Faturamento Líquido − Gastos − Despesas">Lucro</th>
                  <th className="num" title="Quantos reais voltam por R$ 1 investido. ROAS = Faturamento Bruto / Gastos">ROAS</th>
                  <th className="num" title="Retorno sobre o investimento. ROI = Faturamento Líquido / Gastos">ROI</th>
                  <th className="num" title="Custo médio por venda. CPA = Gastos / Vendas aprovadas">CPA</th>
                  <th className="num" title="Custo médio por clique. CPC = Gastos / Cliques">CPC</th>
                  <th className="num" title="Taxa de cliques. CTR = Cliques / Impressões">CTR</th>
                  <th className="num" title="Custo por mil impressões">CPM</th>
                  <th className="num" title="Quantas vezes o anúncio foi exibido">Impr.</th>
                  <th className="num" title="Quantos cliques o anúncio recebeu">Cliques</th>
                  <th className="num" title="Quantas pessoas iniciaram o checkout">IC</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                    </td>
                    <td>{r.name}</td>
                    <td>
                      <Badge tone={r.status === 'ativo' ? 'good' : 'muted'}>{r.status === 'ativo' ? 'Ativa' : r.status === 'pausado' ? 'Pausada' : r.status}</Badge>
                    </td>
                    <td className="num">{fmtBRL(r.spendCents)}</td>
                    <td className="num">{fmtInt(r.salesApproved)}</td>
                    <td className="num">{fmtBRL(r.grossCents)}</td>
                    <td className="num">{fmtBRL(r.profitCents)}</td>
                    <td className="num">{fmtRatio(r.roas)}</td>
                    <td className="num">{fmtPct(r.roiPct)}</td>
                    <td className="num">{fmtBRL(r.cpaCents)}</td>
                    <td className="num">{fmtBRL(r.cpcCents)}</td>
                    <td className="num">{fmtPct(r.ctrPct)}</td>
                    <td className="num">{fmtBRL(r.cpmCents)}</td>
                    <td className="num">{fmtInt(r.impressions)}</td>
                    <td className="num">{fmtInt(r.clicks)}</td>
                    <td className="num">{fmtInt(r.initiateCheckout)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {platform === 'meta' && actionLog.length > 0 && (
        <Card title="Ações feitas na Meta pelo painel" subtitle="Pausar/ativar e orçamento, com confirmação da Meta.">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Quando</th>
                  <th>Ação</th>
                  <th>Objeto</th>
                  <th>Antes → Depois</th>
                  <th>Resultado</th>
                </tr>
              </thead>
              <tbody>
                {actionLog.slice(0, 15).map((l) => (
                  <tr key={l.id}>
                    <td>{fmtDateTime(l.createdAt)}</td>
                    <td>{l.action.replace(/_/g, ' ')}</td>
                    <td>{l.name}</td>
                    <td>
                      {l.beforeValue || '—'} → {l.afterValue || '—'}
                    </td>
                    <td>
                      <Badge tone={l.status === 'ok' ? 'good' : 'muted'}>
                        {l.status === 'ok' ? 'confirmado' : 'erro'}
                      </Badge>
                      {l.status !== 'ok' && <span className="muted"> {l.detail}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {showCols && (
        <Modal title="Personalizar colunas" onClose={() => setShowCols(false)}>
          <div className="col-modal">
            {ALL_COLS.map(c => (
              <label key={c}><input type="checkbox" checked={draftCols.includes(c)}
                onChange={(e)=>setDraftCols(e.target.checked?ALL_COLS.filter(x=>draftCols.includes(x)||x===c):draftCols.filter(x=>x!==c))} />
                {COLDEF[c].label}{(c==='bidcap'||c==='gastomin'||c==='gastomax') && <span className="muted"> (sem dado na Meta — mostra —)</span>}</label>
            ))}
          </div>
          <div className="row-end">
            <Btn variant="ghost" onClick={() => setShowCols(false)}>Cancelar</Btn>
            <Btn variant="primary" onClick={() => { setCols(draftCols); localStorage.setItem('va-cols-'+platform, JSON.stringify(draftCols)); setShowCols(false); }}>Salvar</Btn>
          </div>
        </Modal>
      )}
      {showSpend && platform !== 'meta' && (
        <SpendForm
          platform={platform}
          level={level}
          onClose={() => setShowSpend(false)}
          onSaved={() => {
            setShowSpend(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function SpendForm({ platform, level, onClose, onSaved }: { platform: string; level: Level; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    accountName: '',
    campaignName: '',
    adsetName: '',
    adName: '',
    date: todayISO(),
    spend: '',
    impressions: '',
    clicks: '',
    initiateCheckout: '',
    status: 'ativo'
  });
  const [error, setError] = useState('');
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    try {
      await api.addSpend({
        platform,
        level,
        accountName: form.accountName,
        campaignName: form.campaignName,
        adsetName: form.adsetName,
        adName: form.adName,
        date: form.date,
        spend: Number(form.spend.replace(',', '.')) || 0,
        impressions: Number(form.impressions) || 0,
        clicks: Number(form.clicks) || 0,
        initiateCheckout: Number(form.initiateCheckout) || 0,
        status: form.status
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Modal title="Cadastrar gasto de campanha" onClose={onClose}>
      {error && <ErrorBox message={error} />}
      <div className="form-grid">
        <Field label="Conta"><input value={form.accountName} onChange={(e) => set('accountName', e.target.value)} placeholder="Ex.: Conta Principal" /></Field>
        <Field label="Campanha"><input value={form.campaignName} onChange={(e) => set('campaignName', e.target.value)} placeholder="Ex.: galinheiro" /></Field>
        <Field label="Conjunto"><input value={form.adsetName} onChange={(e) => set('adsetName', e.target.value)} /></Field>
        <Field label="Anúncio"><input value={form.adName} onChange={(e) => set('adName', e.target.value)} /></Field>
        <Field label="Data"><input type="date" value={form.date} onChange={(e) => set('date', e.target.value)} /></Field>
        <Field label="Gasto (R$)"><input inputMode="decimal" value={form.spend} onChange={(e) => set('spend', e.target.value)} placeholder="0,00" /></Field>
        <Field label="Impressões"><input inputMode="numeric" value={form.impressions} onChange={(e) => set('impressions', e.target.value)} /></Field>
        <Field label="Cliques"><input inputMode="numeric" value={form.clicks} onChange={(e) => set('clicks', e.target.value)} /></Field>
        <Field label="Inícios de checkout"><input inputMode="numeric" value={form.initiateCheckout} onChange={(e) => set('initiateCheckout', e.target.value)} /></Field>
        <Field label="Status">
          <select value={form.status} onChange={(e) => set('status', e.target.value)}>
            <option value="ativo">Ativo</option>
            <option value="pausado">Pausado</option>
          </select>
        </Field>
      </div>
      <p className="muted">O nome da campanha deve ser igual à utm_campaign dos pedidos para cruzar vendas com gasto.</p>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" onClick={save}>Salvar gasto</Btn>
      </div>
    </Modal>
  );
}

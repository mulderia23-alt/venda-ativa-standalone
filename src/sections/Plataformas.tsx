import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type PlatformRow, type MetaConnection } from '../lib/api';
import { fmtBRL, fmtDateTime, fmtInt, fmtPct, fmtRatio, todayISO } from '../lib/format';
import { Card, Btn, ErrorBox, Empty, Modal, Field, Tabs, Toggle, useConfirm, Badge } from '../components/ui';

const LEVELS = [
  { id: 'account', label: 'Contas' },
  { id: 'campaign', label: 'Campanhas' },
  { id: 'adset', label: 'Conjuntos' },
  { id: 'ad', label: 'Anúncios' }
] as const;
type Level = (typeof LEVELS)[number]['id'];

const PLATFORM_LABEL: Record<string, string> = { meta: 'Meta', tiktok: 'TikTok', kwai: 'Kwai' };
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

export default function Plataforma({ platform, from, to, refreshKey }: { platform: string; from: string; to: string; refreshKey: number }) {
  const [level, setLevel] = useState<Level>('campaign');
  const [rows, setRows] = useState<PlatformRow[]>([]);
  const [untracked, setUntracked] = useState(0);
  const [pageViews, setPageViews] = useState(0);
  const [campaignProducts, setCampaignProducts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [showSpend, setShowSpend] = useState(false);
  const [bulkValue, setBulkValue] = useState('');
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [conn, setConn] = useState<MetaConnection | null>(null);
  const [connLoaded, setConnLoaded] = useState(false);
  const [nameFilter, setNameFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('qualquer');
  const [accountFilter, setAccountFilter] = useState('');
  const [productFilter, setProductFilter] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('spendCents');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(0);
  const [info, setInfo] = useState('');
  const [busyIds, setBusyIds] = useState<Set<number>>(new Set());
  const [actionLog, setActionLog] = useState<Array<{ id: number; action: string; name: string; beforeValue: string; afterValue: string; status: string; detail: string; createdAt: string }>>([]);
  const autoSyncTried = useRef(false);
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setLoading(true);
    api
      .platform(platform, level, from, to)
      .then((r) => {
        setRows(r.rows);
        setUntracked(r.untrackedSales);
        setPageViews(r.pageViews);
        setCampaignProducts(r.campaignProducts);
        setSelected(new Set());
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
  }, [nameFilter, statusFilter, accountFilter, productFilter, level, platform, from, to]);

  const levelName = (r: PlatformRow) =>
    level === 'account' ? r.accountName : level === 'campaign' ? r.campaignName : level === 'adset' ? r.adsetName : r.adName;

  // Filtros da tela Meta (modelo UTMify). TikTok/Kwai não têm filtros.
  const filtered = useMemo(() => {
    if (platform !== 'meta') return rows;
    const name = nameFilter.trim().toLowerCase();
    return rows.filter((r) => {
      if (name && !levelName(r).toLowerCase().includes(name)) return false;
      if (statusFilter !== 'qualquer' && r.status !== statusFilter) return false;
      if (accountFilter && r.accountName !== accountFilter) return false;
      if (productFilter && (campaignProducts[r.campaignName] ?? '') !== productFilter) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, platform, nameFilter, statusFilter, accountFilter, productFilter, campaignProducts, level]);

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

  const accountOptions = [...new Set(rows.map((r) => r.accountName).filter(Boolean))];
  const productOptions = [...new Set(Object.values(campaignProducts).filter(Boolean))];
  const enabledAccounts = conn?.accounts.filter((a) => a.enabled).length ?? 0;

  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const runBulk = async (ids: number[], action: string, valueCents = 0) => {
    setBusyIds(new Set(ids));
    try {
      const r = await api.bulkPlatform(ids, action, valueCents);
      const failed = r.results.filter((x) => !x.ok);
      if (failed.length > 0) {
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
      `Orçamento diário de "${levelName(r)}" (R$):`,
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
    ask(`Excluir ${selected.size} linha(s) de métrica?`, async () => {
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

  return (
    <div>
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
        subtitle="Linhas ordenadas por lucro. O gasto é somado por nível — sem dupla contagem."
        actions={
          // A Meta NÃO tem gasto manual: o gasto vem somente do sync automático
          // do Gerenciador. TikTok/Kwai não têm conexão automática, então o
          // manual continua sendo o único jeito lá.
          platform === 'meta' ? undefined : (
            <div className="row">
              <Btn variant="primary" onClick={() => setShowSpend(true)}>
                + Gasto manual
              </Btn>
            </div>
          )
        }
      >
        <Tabs tabs={LEVELS.map((l) => ({ id: l.id, label: l.label }))} value={level} onChange={(v) => setLevel(v as Level)} />
        {platform === 'meta' && (
          <>
            <p className="muted" style={{ marginTop: 8 }}>
              {lastSync
                ? `Atualizado ${relTime(lastSync)}`
                : 'Nunca sincronizado — conecte o Meta Ads em Integrações para trazer as campanhas do gerenciador.'}
            </p>
            {connLoaded && !conn && (
              <div className="row" style={{ margin: '8px 0' }}>
                <Btn variant="primary" onClick={() => (window.location.href = '/api/meta/oauth/start')}>
                  Conectar com o Facebook
                </Btn>
                <span className="muted">Conecte seu perfil para trazer as campanhas do gerenciador.</span>
              </div>
            )}
            {conn && conn.accounts.length > 0 && enabledAccounts === 0 && (
              <div className="warn-box">
                Nenhuma conta de anúncio ligada — ligue ao menos uma em Integrações → Meta Ads →
                Contas de Anúncio.
              </div>
            )}
            {untracked > 0 && (
              <div className="warn-box">
                {untracked} venda(s) aprovada(s) sem UTM de campanha — não dá para saber de qual
                anúncio vieram. Confira se o script de UTMs está na página de vendas.
              </div>
            )}
            <div className="filter-bar">
              <label className="field">
                <span className="field-label">Nome da {LEVEL_LABEL[level].toLowerCase()}</span>
                <input value={nameFilter} onChange={(e) => setNameFilter(e.target.value)} placeholder="Buscar…" />
              </label>
              <label className="field">
                <span className="field-label">Status</span>
                <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="qualquer">Qualquer</option>
                  <option value="ativo">Ativa</option>
                  <option value="pausado">Pausada</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">Conta de anúncio</span>
                <select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}>
                  <option value="">Todas</option>
                  {accountOptions.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Produto</span>
                <select value={productFilter} onChange={(e) => setProductFilter(e.target.value)}>
                  <option value="">Todos</option>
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
            <span className="muted">{selected.size} selecionada(s)</span>
            <Btn onClick={() => bulk('ativar')}>Ativar</Btn>
            <Btn onClick={() => bulk('pausar')}>Pausar</Btn>
            <input
              style={{ width: 130 }}
              placeholder="Valor R$ (orçamento)"
              value={bulkValue}
              onChange={(e) => setBulkValue(e.target.value)}
            />
            <Btn onClick={() => bulk('aumentar_orcamento')}>+ Orçamento</Btn>
            <Btn onClick={() => bulk('diminuir_orcamento')}>− Orçamento</Btn>
            <Btn onClick={() => bulk('definir_orcamento')}>Definir orçamento</Btn>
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
              ? 'Nenhuma linha neste nível/período. Conecte o Meta Ads em Integrações para trazer as campanhas do gerenciador.'
              : 'Nenhuma linha neste nível/período. Cadastre um gasto manual ou importe vendas com UTMs.'}
          </Empty>
        ) : platform === 'meta' ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>
                      <input type="checkbox" checked={selected.size === pageRows.length && pageRows.length > 0} onChange={() => setSelected(selected.size === pageRows.length ? new Set() : new Set(pageRows.map((r) => r.id)))} />
                    </th>
                    <th>Status</th>
                    <th>{LEVEL_LABEL[level].toUpperCase()}</th>
                    {(level === 'campaign' || level === 'adset') && (
                      <th className="num" title="Orçamento diário na Meta — clique para editar">
                        Orçamento/dia
                      </th>
                    )}
                    {sortTh('Gastos', 'spendCents', 'Quanto você gastou com anúncios')}
                    {sortTh('Faturamento', 'grossCents', 'Total das vendas aprovadas, já descontada a taxa do gateway')}
                    {sortTh('Lucro', 'profitCents', 'Lucro = Faturamento Líquido − Gastos')}
                    {sortTh('ROAS', 'roas', 'ROAS = Faturamento Bruto / Gastos')}
                    {sortTh('Margem', 'marginPct', 'Margem = Lucro / Faturamento Líquido')}
                    {sortTh('ROI', 'roiPct', 'ROI = Faturamento Líquido / Gastos')}
                    {sortTh('IC', 'initiateCheckout', 'Quantas pessoas iniciaram o checkout')}
                    {sortTh('CPI', 'cpiCents', 'Custo por início de checkout. CPI = Gastos / IC')}
                    {sortTh('CPC', 'cpcCents', 'Custo médio por clique. CPC = Gastos / Cliques')}
                    {sortTh('CTR', 'ctrPct', 'Taxa de cliques. CTR = Cliques / Impressões')}
                    {sortTh('CPM', 'cpmCents', 'Custo por mil impressões')}
                    {sortTh('Impressões', 'impressions', 'Quantas vezes o anúncio foi exibido')}
                    {sortTh('Cliques', 'clicks', 'Quantos cliques o anúncio recebeu')}
                    {sortTh('CPV', 'cpvCents', 'Custo por visualização de página. CPV = Gastos / PageViews')}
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
                            disabled={!r.metaId || busyIds.has(r.id)}
                            label={`Status: ${r.status}`}
                            onChange={(v) => toggleRow(r, v)}
                          />
                        </span>
                      </td>
                      <td>{levelName(r)}</td>
                      {(level === 'campaign' || level === 'adset') && (
                        <td className="num">
                          {r.metaId && (r.budgetCents ?? 0) > 0 ? (
                            <button
                              type="button"
                              className="link-btn"
                              disabled={busyIds.has(r.id)}
                              title="Editar orçamento diário na Meta"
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
                      <td className="num">{fmtBRL(r.spendCents)}</td>
                      <td className="num">{fmtBRL(r.grossCents)}</td>
                      <td className="num">{fmtBRL(r.profitCents)}</td>
                      <td className="num">{fmtRatio(r.roas)}</td>
                      <td className="num">{fmtPct(r.marginPct)}</td>
                      <td className="num">{fmtPct(r.roiPct)}</td>
                      <td className="num">{fmtInt(r.initiateCheckout)}</td>
                      <td className="num">{fmtBRL(r.cpiCents)}</td>
                      <td className="num">{fmtBRL(r.cpcCents)}</td>
                      <td className="num">{fmtPct(r.ctrPct)}</td>
                      <td className="num">{fmtBRL(r.cpmCents)}</td>
                      <td className="num">{fmtInt(r.impressions)}</td>
                      <td className="num">{fmtInt(r.clicks)}</td>
                      <td className="num">{fmtBRL(r.cpvCents)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={level === 'campaign' || level === 'adset' ? 4 : 3}><strong>Total</strong></td>
                    <td className="num"><strong>{fmtBRL(totals.spend)}</strong></td>
                    <td className="num"><strong>{fmtBRL(totals.gross)}</strong></td>
                    <td className="num"><strong>{fmtBRL(totals.profit)}</strong></td>
                    <td className="num"><strong>{fmtRatio(totals.roas)}</strong></td>
                    <td className="num"><strong>{fmtPct(totals.margin)}</strong></td>
                    <td className="num"><strong>{fmtPct(totals.roi)}</strong></td>
                    <td className="num"><strong>{fmtInt(totals.ic)}</strong></td>
                    <td className="num"><strong>{fmtBRL(totals.cpi)}</strong></td>
                    <td className="num"><strong>{fmtBRL(totals.cpc)}</strong></td>
                    <td className="num"><strong>{fmtPct(totals.ctr)}</strong></td>
                    <td className="num"><strong>{fmtBRL(totals.cpm)}</strong></td>
                    <td className="num"><strong>{fmtInt(totals.impressions)}</strong></td>
                    <td className="num"><strong>{fmtInt(totals.clicks)}</strong></td>
                    <td className="num"><strong>{fmtBRL(totals.cpv)}</strong></td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="pagination">
              <span>
                {sorted.length === 0 ? '0' : `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, sorted.length)}`} de {fmtInt(sorted.length)}
              </span>
              <Btn disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Anterior</Btn>
              <Btn disabled={page + 1 >= totalPages} onClick={() => setPage(page + 1)}>Próxima ›</Btn>
            </div>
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
                      <Badge tone={r.status === 'ativo' ? 'good' : 'muted'}>{r.status}</Badge>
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

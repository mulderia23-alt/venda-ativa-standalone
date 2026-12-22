import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { fmtBRL, fmtPct, fmtRatio, fmtInt, downloadText } from '../lib/format';
import { Card, Stat, ErrorBox, Empty, Btn, PeriodFilter, InfoTip } from '../components/ui';

type LayoutItem = { id: string; span: number };
const DEFAULT_LAYOUT: LayoutItem[] = [
  { id: 'fatliq', span: 2 }, { id: 'gastos', span: 1 }, { id: 'roas', span: 1 },
  { id: 'lucro', span: 1 }, { id: 'pendentes', span: 1 }, { id: 'roi', span: 1 }, { id: 'custos', span: 1 },
  { id: 'reembolsadas', span: 1 }, { id: 'chargeback', span: 1 }, { id: 'despesas', span: 1 }, { id: 'fatbruto', span: 1 },
  { id: 'funil', span: 2 }, { id: 'reembolso', span: 1 }, { id: 'taxas', span: 1 },
  { id: 'imposto', span: 1 }, { id: 'aprovacao', span: 1 }, { id: 'vendas', span: 1 }, { id: 'cpa', span: 1 },
  { id: 'horario', span: 2 }, { id: 'pagamento', span: 1 }, { id: 'produtos', span: 1 },
  { id: 'fonte', span: 2 }, { id: 'lucrodia', span: 2 }
];
const GROUPS: Array<[string, Array<[string, string]>]> = [
  ['Geral', [['fatliq','Faturamento Líquido'],['fatbruto','Faturamento Bruto'],['lucro','Lucro'],['gastos','Gastos com anúncios'],['despesas','Despesas adicionais'],['custos','Custos de Produto']]],
  ['Vendas', [['vendas','Vendas aprovadas'],['pendentes','Vendas Pendentes'],['reembolsadas','Vendas Reembolsadas'],['chargeback','Chargeback'],['reembolso','Reembolso %'],['produtos','Produtos Vendidos'],['pagamento','Vendas por Pagamento'],['fonte','Vendas por Plataforma/Fonte']]],
  ['Meta Ads', [['roas','ROAS'],['roi','ROI'],['cpa','CPA'],['funil','Funil de Conversão (Meta Ads)'],['imposto','Imposto Meta Ads']]],
  ['Google Ads', []], ['Kwai Ads', []], ['TikTok Ads', []], ['Taboola', []],
  ['Gráficos', [['horario','Vendas por Horário'],['lucrodia','Lucro por Dia']]],
  ['Taxas de Aprovação', [['aprovacao','Taxa de Aprovação'],['taxas','Taxas']]]
];
const loadLayout = (): LayoutItem[] => {
  try { const raw = localStorage.getItem('va-layout'); if (raw) return JSON.parse(raw); } catch { /* padrão */ }
  return DEFAULT_LAYOUT;
};

// Funil de Conversão no estilo UTMify (PDF do Resumo): cartão escuro largo,
// área suave em degradê azul→roxo→rosa estreitando por etapa, rótulo em cima,
// percentual dentro da área e contagem embaixo, divisórias verticais.
function FunnelCard({ stages }: { stages: Array<[string, number, number | null]>; max?: number }) {
  const W = 640, H = 300, top = 46, bottom = 252, mid = (top + bottom) / 2;
  const colW = W / stages.length;
  // Escala pela maior etapa (cliques normalmente): nunca estoura o cartão
  // quando cliques=0 e há venda sem clique trackeado.
  const max = Math.max(...stages.map(([, n]) => n), 1);
  const half = stages.map(([, n]) =>
    n > 0 ? Math.min(Math.max((n / max) * ((bottom - top) / 2), 15), (bottom - top) / 2) : 0
  );
  // Pontos da borda superior/inferior nos centros das colunas (+ bordas).
  const xs = [0, ...stages.map((_, i) => colW * i + colW / 2), W];
  const hs = [half[0], ...half, half[half.length - 1]];
  const smooth = (pts: Array<[number, number]>) => {
    let d = `M ${pts[0][0]} ${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
      const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
      const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
      d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0]} ${p2[1].toFixed(1)}`;
    }
    return d;
  };
  const topPts = xs.map((x, i) => [x, mid - hs[i]] as [number, number]);
  const botPts = xs.map((x, i) => [x, mid + hs[i]] as [number, number]).reverse();
  const area = `${smooth(topPts)} L ${W} ${botPts[0][1].toFixed(1)} ${smooth(botPts).slice(smooth(botPts).indexOf('C') - 0)} Z`;
  const hasData = stages.some(([, n]) => n > 0);
  return (
    <section className="card funnel-card">
      <div className="card-head">
        <h3>Funil de Conversão (Meta Ads)</h3>
        <InfoTip tip="Percentuais sobre os Cliques reais da Meta, da conta ligada. ICs e visitas vêm do pixel da página." />
      </div>
      <div className="card-body funnel-body">
        {!hasData && <p className="muted funnel-empty">Sem cliques nem eventos no período.</p>}
        <svg viewBox={`0 0 ${W} ${H}`} className="funnel-svg" role="img"
          aria-label={stages.map(([l, n, p]) => `${l}: ${n} (${p == null ? '—' : fmtPct(p)})`).join(', ')}>
          <defs>
            <linearGradient id="va-funnel-grad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#2563eb" />
              <stop offset="45%" stopColor="#4f46e5" />
              <stop offset="75%" stopColor="#9333ea" />
              <stop offset="100%" stopColor="#c026d3" />
            </linearGradient>
          </defs>
          {hasData && <path d={area} fill="url(#va-funnel-grad)" />}
          {stages.map(([label, n, p], i) => {
            const x = colW * i;
            return (
              <g key={label}>
                {i > 0 && <line x1={x} y1={top - 14} x2={x} y2={bottom + 8} className="funnel-divider" />}
                <text x={x + 10} y={top - 22} className="funnel-stage-label">{label}</text>
                <text x={x + colW / 2} y={mid + 5} textAnchor="middle" className="funnel-pct">
                  {p == null ? '—' : fmtPct(p)}
                </text>
                <text x={x + colW / 2} y={bottom + 30} textAnchor="middle" className="funnel-count">
                  {fmtInt(n)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}

export default function Resumo({ from, to, refreshKey, editSignal, onPeriod, onRefresh }:
  { from: string; to: string; refreshKey: number; editSignal?: number; onPeriod?: (f:string,t:string)=>void; onRefresh?: () => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.summary>> | null>(null);
  const [report, setReport] = useState<Awaited<ReturnType<typeof api.report>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [account, setAccount] = useState(''); const [source, setSource] = useState('');
  const [platform, setPlatform] = useState(''); const [product, setProduct] = useState('');
  const [type, setType] = useState(''); const [more, setMore] = useState(false);
  const [layout, setLayout] = useState<LayoutItem[]>(loadLayout);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<LayoutItem[]>(layout);
  const [openGroup, setOpenGroup] = useState('Geral');
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const dragId = useRef<string>('');

  useEffect(() => { if (editSignal) { setDraft(layout); setEditing(true); } }, [editSignal]); // eslint-disable-line
  // Conta desligada sai do filtro: se a selecionada foi desligada, volta a Qualquer.
  useEffect(() => {
    if (account && data && !data.filterOptions.accounts.includes(account)) setAccount('');
  }, [data, account]);
  useEffect(() => {
    setLoading(true);
    Promise.all([api.summary(from, to, { account, source, platform, product, type }), api.report(from, to)])
      .then(([s, r]) => { setData(s); setReport(r); setError(''); setUpdatedAt(new Date()); })
      .catch((e) => setError((e as Error).message)).finally(() => setLoading(false));
  }, [from, to, refreshKey, account, source, platform, product, type]);

  const cards = useMemo(() => {
    if (!data) return {} as Record<string, ReactNode>;
    const s = data.summary; const mf = data.metaFunnel;
    const maxF = Math.max(mf.clicks, 1);
    const totalHour = data.salesByHour.reduce((a,b)=>a+b,0); const maxHour = Math.max(...data.salesByHour,1);
    const bars = (rows: Array<{name:string;sales:number;grossCents:number}>) => rows.length===0
      ? <Empty>Nenhuma venda aprovada no período/filtros.</Empty>
      : <div>{rows.map(r=>{const max=Math.max(...rows.map(x=>x.sales),1);return(
        <div className="hbar-row" key={r.name}><span>{r.name}</span><span className="hbar"><i style={{width:`${(r.sales/max)*100}%`}}/></span><span>{fmtInt(r.sales)} · {fmtBRL(r.grossCents)}</span></div>);})}</div>;
    const maxProfit = Math.max(...(report?.rows.map(r=>Math.abs(r.profitCents)) ?? [1]),1);
    return {
      fatliq: <Stat label="Faturamento Líquido" value={fmtBRL(s.netCents)} tip="Líquido = Bruto − Taxas (pagamento + imposto s/ vendas) − Custo do produto." />,
      fatbruto: <Stat label="Faturamento Bruto" value={fmtBRL(s.grossCents)} tip="Vendas aprovadas menos taxa do gateway." />,
      gastos: <Stat label="Gastos com anúncios" value={fmtBRL(s.spendCents)} tip="Gasto real sincronizado das contas no período/filtros." />,
      roas: <Stat label="ROAS" value={fmtRatio(s.roas)} tone={s.roas==null?undefined:s.roas<1?'bad':'good'} tip="ROAS = Faturamento Bruto / Gastos." />,
      lucro: <Stat label="Lucro" value={fmtBRL(s.profitCents)} tone={s.profitCents>=0?'good':'bad'} tip="Lucro = Fat. Líquido − Gastos − Despesas." />,
      pendentes: <Stat label="Vendas Pendentes" value={fmtBRL(data.pendingCents)} sub={`${fmtInt(s.salesPending)} ${s.salesPending === 1 ? 'pedido' : 'pedidos'}`} />,
      roi: <Stat label="ROI" value={fmtPct(s.roiPct)} tone={s.roiPct==null?undefined:s.roiPct<100?'bad':'good'} tip="ROI = Fat. Líquido / Gastos." />,
      custos: <Stat label="Custos de Produto" value={fmtBRL(data.productCostsCents)} tip="Custo cadastrado em Taxas × vendas aprovadas." />,
      reembolsadas: <Stat label="Vendas Reembolsadas" value={fmtBRL(data.refundedCents)} sub={`${fmtInt(s.salesRefunded)} ${s.salesRefunded === 1 ? 'pedido' : 'pedidos'}`} />,
      chargeback: <Stat label="Chargeback" value={fmtBRL(data.chargebackCents)} sub={`${fmtInt(s.salesChargeback)} ${s.salesChargeback === 1 ? 'pedido' : 'pedidos'} · ${fmtPct(data.chargebackPct)}`} />,
      despesas: <Stat label="Despesas adicionais" value={fmtBRL(s.expensesCents)} />,
      reembolso: <Stat label="Reembolso" value={fmtPct(data.refundPct)} />,
      taxas: <Stat label="Taxas" value={fmtBRL(data.feesCents)} sub={`pagamento ${fmtBRL(data.methodFeesCents)} · imposto s/ vendas ${fmtBRL(data.salesTaxCents)}`} tip={`Bruto − Taxas − Custo = Líquido. A taxa do gateway (${fmtBRL(data.gatewayFeesCents)}) já está descontada do Faturamento Bruto.`} />,
      imposto: <Stat label="Imposto Meta Ads" value={fmtBRL(data.metaAdsTaxCents)} tip="A Meta não informa imposto por anúncio — R$ 0,00, nunca inventado." />,
      vendas: <Stat label="Vendas aprovadas" value={fmtInt(s.salesApproved)} sub={`${fmtInt(s.salesTotal)} no total`} />,
      cpa: <Stat label="CPA" value={fmtBRL(s.cpaCents)} tip="CPA = Gastos / Vendas aprovadas." />,
      funil: <FunnelCard stages={[
        ['Cliques', mf.clicks, mf.clicks > 0 ? 100 : null],
        ['Vis. Página', mf.pageView, mf.pctPageView],
        ['ICs', mf.initiateCheckout, mf.pctInitiateCheckout],
        ['Vendas Inic.', mf.ordersCreated, mf.pctOrdersCreated],
        ['Vendas Apr.', mf.ordersApproved, mf.pctOrdersApproved]
      ]} max={maxF} />,
      aprovacao: <Card title="Taxa de Aprovação"><div>{data.approvalByPayment.map(r=>(
        <span className="ring" key={r.name}><b>{r.pct==null?'—':fmtPct(r.pct)}</b><small>{({cartao:'Cartão',pix:'Pix',boleto:'Boleto',outros:'Outros'} as Record<string,string>)[r.name]} ({r.approved}/{r.total})</small></span>))}</div></Card>,
      horario: <Card title="Vendas por Horário">{totalHour===0?<Empty>Nenhuma venda aprovada no período/filtros.</Empty>:
        <div className="hour-bars">{data.salesByHour.map((n,h)=>(
          <div className="hour-bar-col" key={h}><span className="hour-pct">{n>0?fmtPct((n/totalHour)*100):''}</span>
          <div className="hour-bar" style={{height:`${Math.max((n/maxHour)*100,n>0?4:0)}%`}} title={`${String(h).padStart(2,'0')}h — ${n}`}/>
          <span className="hour-label">{String(h).padStart(2,'0')}h</span></div>))}</div>}</Card>,
      pagamento: <Card title="Vendas por Pagamento">{bars(data.byPayment)}</Card>,
      produtos: <Card title="Produtos Vendidos">{bars(data.byProduct)}</Card>,
      fonte: <Card title="Vendas por Plataforma/Fonte">{bars(data.bySource)}</Card>,
      lucrodia: <Card title="Lucro por Dia">{!report||report.rows.length===0?<Empty>Sem dados no período.</Empty>:
        <div className="hour-bars">{report.rows.map(r=>(
          <div className="hour-bar-col" key={r.label}><span className="hour-pct">{fmtBRL(r.profitCents)}</span>
          <div className="hour-bar" style={{height:`${Math.max((Math.abs(r.profitCents)/maxProfit)*100,3)}%`,background:r.profitCents<0?'var(--bad)':undefined}} title={`${r.label} — ${fmtBRL(r.profitCents)}`}/>
          <span className="hour-label">{r.label.slice(5)}</span></div>))}</div>}</Card>
    } as Record<string, ReactNode>;
  }, [data, report]);

  const shown = editing ? draft : layout;
  const move = (fromId: string, toId: string) => setDraft((d) => {
    const arr = [...d]; const i = arr.findIndex(x=>x.id===fromId); const j = arr.findIndex(x=>x.id===toId);
    if (i<0||j<0) return d; const [it]=arr.splice(i,1); arr.splice(j,0,it); return arr;
  });
  const save = () => { setLayout(draft); localStorage.setItem('va-layout', JSON.stringify(draft)); setEditing(false); };

  return (
    <div style={{display:'flex',gap:0}}>
      {editing && (
        <aside className="metrics-panel">
          <h3>Métricas Disponíveis</h3>
          {GROUPS.map(([g, items]) => (
            <div key={g}>
              <button className="acc-head" onClick={() => setOpenGroup(openGroup===g?'':g)}>{g}<span>{openGroup===g?'▾':'▸'}</span></button>
              {openGroup===g && (items.length===0
                ? <p className="muted" style={{padding:'0 4px'}}>Sem integração/dados reais ainda.</p>
                : items.map(([id,label]) => (
                  <div key={id} className={`metric-item ${draft.some(d=>d.id===id)?'used':''}`} draggable
                    onDragStart={() => { dragId.current = id; }}
                    onDoubleClick={() => { if(!draft.some(d=>d.id===id)) setDraft([...draft,{id,span:1}]); }}
                    title="Arraste para a grade ou clique duas vezes para adicionar">
                    <span>⠿</span>{label}
                  </div>)))}
            </div>
          ))}
        </aside>
      )}
      <div style={{flex:1,minWidth:0,paddingLeft:editing?20:0}}>
        <div className="page-head">
          <h1>Resumo</h1>
          <span className="muted">{updatedAt ? `Atualizado às ${updatedAt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
          <span style={{flex:1}} />
          <Btn variant="primary" onClick={() => onRefresh?.()}>Atualizar</Btn>
        </div>
        <div className="filters">
          <PeriodFilter from={from} to={to} onPeriod={onPeriod} />
          <label className="field"><span className="field-label">Conta de Anúncio</span>
            <select value={account} onChange={e=>setAccount(e.target.value)}><option value="">Qualquer</option>
              {(data?.filterOptions.accounts??[]).map(a=><option key={a} value={a}>{a}</option>)}</select></label>
          <label className="field"><span className="field-label">Fonte de Tráfego</span>
            <select value={source} onChange={e=>setSource(e.target.value)}><option value="">Qualquer</option>
              {(data?.filterOptions.sources??[]).map(a=><option key={a} value={a}>{a}</option>)}</select></label>
          <label className="field"><span className="field-label">Plataforma</span>
            <select value={platform} onChange={e=>setPlatform(e.target.value)}>
              <option value="">Qualquer</option><option value="meta">Meta</option><option value="google">Google</option>
              <option value="kwai">Kwai</option><option value="tiktok">TikTok</option><option value="taboola">Taboola</option></select></label>
          <label className="field"><span className="field-label">Produto</span>
            <select value={product} onChange={e=>setProduct(e.target.value)}><option value="">Qualquer</option>
              {(data?.filterOptions.products??[]).map(a=><option key={a} value={a}>{a}</option>)}</select></label>
          <Btn variant="ghost" onClick={() => setMore(!more)}>Mais filtros {more?'▴':'▾'}</Btn>
          {more && <label className="field"><span className="field-label">Tipo de venda</span>
            <select value={type} onChange={e=>setType(e.target.value)}>
              <option value="">Qualquer</option><option value="aprovada">Aprovada</option><option value="pendente">Pendente</option>
              <option value="reembolsada">Reembolsada</option><option value="chargeback">Chargeback</option>
              <option value="pix">Pix</option><option value="cartao">Cartão</option><option value="boleto">Boleto</option></select></label>}
        </div>
        {data && !data.hasEnabledAccount && (!platform || platform === 'meta') && (
          <div className="empty-account-box">
            <strong>Nenhuma conta de anúncio ligada.</strong> Por padrão, nada aparece aqui —
            ligue o interruptor da conta que você quer trabalhar em{' '}
            <strong>Integrações → Anúncios</strong> e só os dados dela vão aparecer neste
            dashboard.
          </div>
        )}
        {editing && (
          <div className="edit-bar">
            <Btn variant="ghost" onClick={() => setEditing(false)}>Cancelar</Btn>
            <span className="grow">Arraste os cartões para reposicioná-los ou use a alça no canto inferior direito para redimensionar</span>
            <label className="field" style={{margin:0}}><select aria-label="Mais" defaultValue="" onChange={(e)=>{
              if(e.target.value==='restore') setDraft(DEFAULT_LAYOUT);
              if(e.target.value==='export') downloadText('layout-venda-ativa.json', JSON.stringify(draft,null,2), 'application/json');
              if(e.target.value==='code') navigator.clipboard?.writeText(JSON.stringify(draft));
              if(e.target.value==='import'){ const raw=window.prompt('Cole o código do layout:'); if(raw){ try{setDraft(JSON.parse(raw));}catch{setError('Layout inválido.');} } }
              e.target.value='';
            }}><option value="">Mais ▾</option><option value="import">Importar layout</option><option value="export">Exportar layout</option><option value="code">Exportar código</option><option value="restore">Restaurar padrão</option></select></label>
            <Btn variant="primary" onClick={save}>Salvar</Btn>
          </div>
        )}
        {loading ? <p className="muted">Carregando…</p> : error ? <ErrorBox message={error} /> : !data ? <Empty>Sem dados no período.</Empty> : (
          <div className={`dash-grid ${editing?'editing':''}`}
            onDragOver={(e)=>e.preventDefault()}
            onDrop={()=>{ if(dragId.current && !draft.some(d=>d.id===dragId.current)) setDraft([...draft,{id:dragId.current,span:1}]); }}>
            {shown.filter(it=>cards[it.id]).map(it => (
              <div key={it.id} className={`dash-card span${Math.min(Math.max(it.span,1),4)}`}
                draggable={editing}
                onDragStart={() => { dragId.current = it.id; }}
                onDragOver={(e)=>e.preventDefault()}
                onDrop={(e)=>{ e.stopPropagation(); if(dragId.current && draft.some(d=>d.id===dragId.current)) move(dragId.current,it.id); else if(dragId.current) setDraft([...draft,{id:dragId.current,span:1}]); }}>
                {cards[it.id]}
                {editing && <>
                  <button className="remove-card" title="Remover cartão" onClick={()=>setDraft(draft.filter(d=>d.id!==it.id))}>×</button>
                  <button className="resize-handle" title="Redimensionar (clique alterna largura)"
                    onClick={()=>setDraft(draft.map(d=>d.id===it.id?{...d,span:d.span>=4?1:d.span+1}:d))}>⤡</button>
                </>}
              </div>
            ))}
          </div>
        )}
        {(data?.noUtmSales ?? 0) > 0 && (
          <p className="muted" style={{ marginTop: 14 }}>
            Vendas sem UTM no período/filtros: {fmtInt(data?.noUtmSales ?? 0)} — sem atribuição,
            nunca inventadas.
          </p>
        )}
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtBRL, fmtPct, fmtRatio, fmtInt, fmtDate } from '../lib/format';
import { Card, Stat, ErrorBox, Empty, Badge } from '../components/ui';

export default function Resumo({ from, to, refreshKey }: { from: string; to: string; refreshKey: number }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.summary>> | null>(null);
  const [report, setReport] = useState<Awaited<ReturnType<typeof api.report>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    Promise.all([api.summary(from, to), api.report(from, to)])
      .then(([s, r]) => {
        setData(s);
        setReport(r);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [from, to, refreshKey]);

  if (loading) return <p className="muted">Carregando…</p>;
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Empty>Sem dados no período. Ajuste o período no topo da tela ou aguarde a primeira venda chegar pelo webhook da Wiapy.</Empty>;

  const s = data.summary;
  const maxFunnel = Math.max(data.funnel.pageView, 1);

  // Funil de Conversão (Meta Ads): percentuais sobre os Cliques.
  const mf = data.metaFunnel;
  const maxMetaFunnel = Math.max(mf.clicks, 1);
  const metaFunnelRows: Array<[string, number, number | null]> = [
    ['Cliques (Meta)', mf.clicks, 100],
    ['Vis. Página', mf.pageView, mf.pctPageView],
    ['ICs', mf.initiateCheckout, mf.pctInitiateCheckout],
    ['Vendas Inic.', mf.ordersCreated, mf.pctOrdersCreated],
    ['Vendas Apr.', mf.ordersApproved, mf.pctOrdersApproved]
  ];
  const totalHourSales = data.salesByHour.reduce((a, b) => a + b, 0);
  const maxHour = Math.max(...data.salesByHour, 1);
  const totalProductSales = data.byProduct.reduce((a, r) => a + r.sales, 0);
  const funnelRows: Array<[string, string, number]> = [
    ['Visualização da página', 'PageView', data.funnel.pageView],
    ['Visualização do produto', 'ViewContent', data.funnel.viewContent],
    ['Adicionou ao carrinho', 'AddToCart', data.funnel.addToCart],
    ['Iniciou o checkout', 'InitiateCheckout', data.funnel.initiateCheckout],
    ['Compra concluída', 'Purchase', data.funnel.purchase]
  ];

  const goalProgress = (g: { date: string; type: string; targetCents: number }) => {
    const dayLabel = new Date(g.date).toISOString().slice(0, 10);
    const row = report?.rows.find((r) => r.label === dayLabel);
    const value = row ? (g.type === 'lucro' ? row.profitCents : row.netCents) : 0;
    return { value, pct: g.targetCents > 0 ? (value / g.targetCents) * 100 : 0 };
  };

  return (
    <div>
      <div className="stats">
        <Stat label="Faturamento bruto" value={fmtBRL(s.grossCents)} tip="Total das vendas aprovadas, já descontada a taxa do gateway. Bruto = Venda − taxa do gateway." />
        <Stat label="Faturamento líquido" value={fmtBRL(s.netCents)} tip="O que sobra depois de tirar taxas, impostos e custo do produto. Líquido = Bruto − Taxas − Impostos − Custo do produto." />
        <Stat label="Lucro" value={fmtBRL(s.profitCents)} tone={s.profitCents >= 0 ? 'good' : 'bad'} tip="O que sobrou de verdade no bolso. Lucro = Faturamento Líquido − Gastos com anúncios − Despesas adicionais." />
        <Stat label="Gastos" value={fmtBRL(s.spendCents)} tip="Total investido em anúncios no período (Meta, TikTok e Kwai)." />
        <Stat label="ROAS" value={fmtRatio(s.roas)} tip="Quantos reais voltam para cada R$ 1 investido em anúncios. ROAS = Faturamento Bruto / Gastos com anúncios. Acima de 1x, o anúncio se paga." />
        <Stat label="ROI" value={fmtPct(s.roiPct)} tip="Retorno sobre o investimento. ROI = Faturamento Líquido / Gastos totais. Acima de 100%, houve lucro." />
        <Stat label="Margem" value={fmtPct(s.marginPct)} tip="Quanto do faturamento líquido virou lucro. Margem = Lucro / Faturamento Líquido." />
        <Stat label="CPA" value={fmtBRL(s.cpaCents)} tip="Custo médio para conseguir uma venda. CPA = Gastos com anúncios / Vendas aprovadas." />
        <Stat label="Vendas aprovadas" value={fmtInt(s.salesApproved)} sub={`${fmtInt(s.salesTotal)} no total · aprovação ${fmtPct(s.approvalRatePct)}`} tip="Vendas com pagamento confirmado no período. O total inclui pendentes, reembolsadas e chargebacks." />
        <Stat label="Vendas sem UTM" value={fmtInt(data.noUtmSales)} sub="sem atribuição" tip="Vendas aprovadas sem origem identificada — não deu para saber de qual anúncio vieram. Confira se o script de UTMs está na página de vendas." />
      </div>

      <div className="stats">
        <Stat label="Reembolso" value={fmtPct(data.refundPct)} tip="Reembolsadas sobre o total de pedidos do período." />
        <Stat label="Chargeback" value={fmtPct(data.chargebackPct)} tip="Chargebacks sobre o total de pedidos do período." />
        <Stat label="Taxas" value={fmtBRL(data.feesCents)} tip="Taxa do gateway + taxa da forma de pagamento das vendas aprovadas." />
        <Stat label="Imposto Meta Ads" value={fmtBRL(data.metaAdsTaxCents)} tip="A Meta não informa imposto por anúncio — R$ 0,00 por enquanto, nunca inventado." />
        <Stat label="Vendas pendentes" value={fmtBRL(data.pendingCents)} sub={`${fmtInt(s.salesPending)} pedido(s)`} tip="Valor bruto dos pedidos ainda não aprovados no período." />
      </div>

      <div className="grid grid-2">
        <Card title="Funil de Conversão (Meta Ads)">
          <div className="funnel">
            {metaFunnelRows.map(([label, n, pct]) => (
              <div className="funnel-row" key={label}>
                <span className="funnel-label">{label}</span>
                <div className="funnel-bar">
                  <div className="funnel-fill" style={{ width: `${Math.max((n / maxMetaFunnel) * 100, n > 0 ? 2 : 0)}%` }} />
                </div>
                <span className="funnel-num">{fmtInt(n)} · {fmtPct(pct)}</span>
              </div>
            ))}
          </div>
          <p className="meta-funnel-note">
            Percentuais sobre os Cliques (100%). Vendas iniciadas podem ser maiores que os ICs —
            o checkout pode começar no gateway sem o evento do pixel — e isso é esperado, não é erro.
          </p>
        </Card>

        <Card title="Vendas por Horário">
          {totalHourSales === 0 ? (
            <Empty>Nenhuma venda aprovada no período.</Empty>
          ) : (
            <div className="hour-bars">
              {data.salesByHour.map((n, h) => (
                <div className="hour-bar-col" key={h}>
                  <span className="hour-pct">{n > 0 ? fmtPct((n / totalHourSales) * 100) : ''}</span>
                  <div className="hour-bar" style={{ height: `${Math.max((n / maxHour) * 100, n > 0 ? 4 : 0)}%` }} title={`${String(h).padStart(2, '0')}h — ${n} venda(s)`} />
                  <span className="hour-label">{String(h).padStart(2, '0')}h</span>
                </div>
              ))}
            </div>
          )}
          <p className="muted" style={{ marginTop: 8 }}>% de vendas por hora (fuso de Brasília), só aprovadas.</p>
        </Card>
      </div>

      <div className="grid grid-2">
        <Card title="Funil de eventos">
          <div className="funnel">
            {funnelRows.map(([label, original, n]) => (
              <div className="funnel-row" key={original}>
                <span className="funnel-label">
                  {label} <small>({original})</small>
                </span>
                <div className="funnel-bar">
                  <div className="funnel-fill" style={{ width: `${Math.max((n / maxFunnel) * 100, n > 0 ? 2 : 0)}%` }} />
                </div>
                <span className="funnel-num">{fmtInt(n)}</span>
              </div>
            ))}
          </div>
          <p className="muted" style={{ marginTop: 12 }}>
            Pendentes: {fmtInt(s.salesPending)} · Reembolsadas: {fmtInt(s.salesRefunded)} · Chargebacks:{' '}
            {fmtInt(s.salesChargeback)}
          </p>
        </Card>

        <Card title="Metas diárias">
          {data.goals.length === 0 ? (
            <Empty>Nenhuma meta no período. Cadastre metas em Relatórios ou abaixo.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Data</th>
                    <th>Tipo</th>
                    <th className="num">Meta</th>
                    <th className="num">Alcançado</th>
                    <th className="num">%</th>
                  </tr>
                </thead>
                <tbody>
                  {data.goals.map((g) => {
                    const p = goalProgress(g);
                    return (
                      <tr key={g.id}>
                        <td>{fmtDate(g.date)}</td>
                        <td>{g.type === 'lucro' ? 'Lucro' : 'Fat. líquido'}</td>
                        <td className="num">{fmtBRL(g.targetCents)}</td>
                        <td className="num">{fmtBRL(p.value)}</td>
                        <td className="num">
                          <Badge tone={p.pct >= 100 ? 'good' : p.pct >= 50 ? 'warn' : 'muted'}>{fmtPct(p.pct)}</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      <div className="grid grid-3">
        <Card title="Vendas por produto">
          {data.byProduct.length === 0 ? (
            <Empty>Nenhuma venda aprovada no período. Ajuste o período no topo da tela ou aguarde a primeira venda chegar pelo webhook da Wiapy.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Nome</th>
                    <th className="num">Vendas</th>
                    <th className="num">%</th>
                    <th className="num">Bruto</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byProduct.map((r) => (
                    <tr key={r.name}>
                      <td>{r.name}</td>
                      <td className="num">{fmtInt(r.sales)}</td>
                      <td className="num">{fmtPct(totalProductSales > 0 ? (r.sales / totalProductSales) * 100 : null)}</td>
                      <td className="num">{fmtBRL(r.grossCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Vendas por fonte">
          <MiniTable rows={data.bySource} />
        </Card>
        <Card title="Vendas por pagamento">
          <MiniTable rows={data.byPayment} />
        </Card>
      </div>
    </div>
  );
}

function MiniTable({ rows }: { rows: Array<{ name: string; sales: number; grossCents: number }> }) {
  if (rows.length === 0) return <Empty>Nenhuma venda aprovada no período. Ajuste o período no topo da tela ou aguarde a primeira venda chegar pelo webhook da Wiapy.</Empty>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Nome</th>
            <th className="num">Vendas</th>
            <th className="num">Bruto</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td>{r.name}</td>
              <td className="num">{fmtInt(r.sales)}</td>
              <td className="num">{fmtBRL(r.grossCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

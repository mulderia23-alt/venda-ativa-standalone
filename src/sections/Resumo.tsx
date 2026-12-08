import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtBRL, fmtPct, fmtRatio, fmtInt, fmtDate } from '../lib/format';
import { Card, Stat, ErrorBox, Empty, Badge } from '../components/ui';

export default function Resumo({ from, to }: { from: string; to: string }) {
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
  }, [from, to]);

  if (loading) return <p className="muted">Carregando…</p>;
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Empty>Sem dados no período.</Empty>;

  const s = data.summary;
  const maxFunnel = Math.max(data.funnel.pageView, 1);
  const funnelRows: Array<[string, number]> = [
    ['PageView', data.funnel.pageView],
    ['ViewContent', data.funnel.viewContent],
    ['AddToCart', data.funnel.addToCart],
    ['InitiateCheckout', data.funnel.initiateCheckout],
    ['Purchase', data.funnel.purchase]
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
        <Stat label="Faturamento bruto" value={fmtBRL(s.grossCents)} />
        <Stat label="Faturamento líquido" value={fmtBRL(s.netCents)} />
        <Stat label="Lucro" value={fmtBRL(s.profitCents)} tone={s.profitCents >= 0 ? 'good' : 'bad'} />
        <Stat label="Gastos" value={fmtBRL(s.spendCents)} />
        <Stat label="ROAS" value={fmtRatio(s.roas)} />
        <Stat label="ROI" value={fmtPct(s.roiPct)} />
        <Stat label="Margem" value={fmtPct(s.marginPct)} />
        <Stat label="CPA" value={fmtBRL(s.cpaCents)} />
        <Stat label="Vendas aprovadas" value={fmtInt(s.salesApproved)} sub={`${fmtInt(s.salesTotal)} no total · aprovação ${fmtPct(s.approvalRatePct)}`} />
        <Stat label="Vendas sem UTM" value={fmtInt(data.noUtmSales)} sub="sem atribuição" />
      </div>

      <div className="grid grid-2">
        <Card title="Funil de eventos">
          <div className="funnel">
            {funnelRows.map(([label, n]) => (
              <div className="funnel-row" key={label}>
                <span>{label}</span>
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
          <MiniTable rows={data.byProduct} />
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
  if (rows.length === 0) return <Empty>Nenhuma venda aprovada no período.</Empty>;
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

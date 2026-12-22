import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtBRL, fmtInt, fmtRatio, toCSV, downloadText, todayISO } from '../lib/format';
import { Card, Btn, ErrorBox, Empty, Field, PeriodFilter, PageHead } from '../components/ui';

export default function Relatorios({ from, to, refreshKey, onPeriod }: { from: string; to: string; refreshKey: number; onPeriod?: (f: string, t: string) => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.report>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [goalDate, setGoalDate] = useState(todayISO());
  const [goalType, setGoalType] = useState('liquido');
  const [goalValue, setGoalValue] = useState('');
  const [goals, setGoals] = useState<Array<{ id: number; date: string; type: string; targetCents: number }>>([]);

  const load = () => {
    setLoading(true);
    Promise.all([api.report(from, to), api.goals(from, to)])
      .then(([r, g]) => {
        setData(r);
        setGoals(g.goals);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(load, [from, to, refreshKey]);

  const exportCsv = () => {
    if (!data) return;
    downloadText(
      `relatorio-${from}-a-${to}.csv`,
      toCSV(
        data.rows.map((r) => ({
          periodo: r.label,
          vendas: r.sales,
          bruto: (r.grossCents / 100).toFixed(2).replace('.', ','),
          liquido: (r.netCents / 100).toFixed(2).replace('.', ','),
          gasto: (r.spendCents / 100).toFixed(2).replace('.', ','),
          despesas: (r.expensesCents / 100).toFixed(2).replace('.', ','),
          lucro: (r.profitCents / 100).toFixed(2).replace('.', ','),
          roas: r.roas == null ? '' : r.roas.toFixed(2).replace('.', ',')
        })),
        ['periodo', 'vendas', 'bruto', 'liquido', 'gasto', 'despesas', 'lucro', 'roas']
      )
    );
  };

  const addGoal = async () => {
    try {
      await api.addGoal({ date: goalDate, type: goalType, target: Number(goalValue.replace(',', '.')) || 0 });
      setGoalValue('');
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div>
      <PageHead title="Relatórios" subtitle="Evolução do período e metas diárias, nos mesmos números do Resumo." />
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <div className="filters"><PeriodFilter from={from} to={to} onPeriod={onPeriod} /></div>
      <Card
        title="Relatórios"
        subtitle={data?.hourly ? 'Período de um único dia — linhas por hora.' : 'Linhas por dia, com vendas, gastos, despesas, faturamento, lucro e ROAS.'}
        actions={<Btn onClick={exportCsv}>Exportar CSV</Btn>}
      >
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : !data || data.rows.length === 0 ? (
          <Empty>Sem dados no período. Ajuste o período acima ou cadastre vendas e gastos para ver a evolução aqui.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{data.hourly ? 'Hora' : 'Dia'}</th>
                  <th className="num">Vendas</th>
                  <th className="num">Bruto</th>
                  <th className="num">Líquido</th>
                  <th className="num">Gasto</th>
                  <th className="num">Despesas</th>
                  <th className="num">Lucro</th>
                  <th className="num">ROAS</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.label}>
                    <td>{r.label}</td>
                    <td className="num">{fmtInt(r.sales)}</td>
                    <td className="num">{fmtBRL(r.grossCents)}</td>
                    <td className="num">{fmtBRL(r.netCents)}</td>
                    <td className="num">{fmtBRL(r.spendCents)}</td>
                    <td className="num">{fmtBRL(r.expensesCents)}</td>
                    <td className="num">{fmtBRL(r.profitCents)}</td>
                    <td className="num">{fmtRatio(r.roas)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Metas diárias">
        <div className="row" style={{ marginBottom: 12 }}>
          <input type="date" value={goalDate} aria-label="Data da meta" onChange={(e) => setGoalDate(e.target.value)} />
          <select value={goalType} aria-label="Tipo da meta" onChange={(e) => setGoalType(e.target.value)}>
            <option value="liquido">Faturamento líquido</option>
            <option value="lucro">Lucro</option>
          </select>
          <input placeholder="Meta R$" aria-label="Valor da meta em reais" value={goalValue} onChange={(e) => setGoalValue(e.target.value)} />
          <Btn variant="primary" onClick={addGoal}>Adicionar meta</Btn>
        </div>
        {goals.length === 0 ? (
          <Empty>Nenhuma meta no período. Use o formulário acima para criar a primeira meta do dia (faturamento líquido ou lucro).</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Data</th><th>Tipo</th><th className="num">Meta</th><th></th></tr>
              </thead>
              <tbody>
                {goals.map((g) => (
                  <tr key={g.id}>
                    <td>{g.date.slice(0, 10)}</td>
                    <td>{g.type === 'lucro' ? 'Lucro' : 'Fat. líquido'}</td>
                    <td className="num">{fmtBRL(g.targetCents)}</td>
                    <td>
                      <Btn
                        variant="ghost"
                        onClick={async () => {
                          await api.deleteGoal(g.id);
                          load();
                        }}
                      >
                        Excluir
                      </Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Field label="" hint="">
        <span />
      </Field>
    </div>
  );
}

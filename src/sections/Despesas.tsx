import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtBRL, fmtDate, todayISO } from '../lib/format';
import { Card, Btn, ErrorBox, Empty, useConfirm, PeriodFilter, PageHead } from '../components/ui';

export default function Despesas({ from, to, refreshKey, onPeriod }: { from: string; to: string; refreshKey: number; onPeriod?: (f: string, t: string) => void }) {
  const [expenses, setExpenses] = useState<Array<{ id: number; name: string; amountCents: number; date: string; isDemo: boolean }>>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayISO());
  const [q,setQ]=useState('');
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setLoading(true);
    api
      .expenses(from, to)
      .then((r) => {
        setExpenses(r.expenses);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(load, [from, to, refreshKey]);

  const add = async () => {
    try {
      await api.addExpense({ name, amount: Number(amount.replace(',', '.')) || 0, date });
      setName('');
      setAmount('');
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const total = expenses.reduce((s, e) => s + e.amountCents, 0);

  return (
    <div>
      <PageHead title="Despesas" subtitle="Gastos fora dos anúncios — entram no cálculo do lucro." />
      {confirmNode}
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <Card title="Despesas" subtitle={`Total no período: ${fmtBRL(total)} — Lucro = faturamento líquido − gastos − despesas.`}>
        <div className="filters"><PeriodFilter from={from} to={to} onPeriod={onPeriod} /><label className="field"><span className="field-label">Buscar</span><input placeholder="Buscar descrição…" value={q} onChange={e=>setQ(e.target.value)} /></label></div>
        <div className="row" style={{ marginBottom: 12 }}>
          <input placeholder="Descrição da despesa" aria-label="Descrição da despesa" value={name} onChange={(e) => setName(e.target.value)} />
          <input placeholder="Valor R$" aria-label="Valor em reais" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <input type="date" value={date} aria-label="Data da despesa" onChange={(e) => setDate(e.target.value)} />
          <Btn variant="primary" onClick={add}>Adicionar</Btn>
        </div>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : expenses.length === 0 ? (
          <Empty>Nenhuma despesa no período. Cadastre a primeira despesa no formulário acima — ela entra no cálculo do lucro.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>DATA</th><th>DESCRIÇÃO</th><th className="num">VALOR</th><th></th></tr>
              </thead>
              <tbody>
                {expenses.filter(e=>!q||e.name.toLowerCase().includes(q.toLowerCase())).map((e) => (
                  <tr key={e.id}>
                    <td>{fmtDate(e.date)}</td>
                    <td>{e.name}</td>
                    <td className="num">{fmtBRL(e.amountCents)}</td>
                    <td>
                      <Btn variant="ghost" onClick={() => ask(`Excluir a despesa "${e.name}"?`, async () => { await api.deleteExpense(e.id); load(); })}>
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
    </div>
  );
}

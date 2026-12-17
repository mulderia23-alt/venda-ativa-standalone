import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtBRL, fmtDate, todayISO } from '../lib/format';
import { Card, Btn, ErrorBox, Empty, Field, useConfirm, Badge } from '../components/ui';

export default function Despesas({ from, to, refreshKey }: { from: string; to: string; refreshKey: number }) {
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
      {confirmNode}
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <Card title="Despesas" subtitle={`Total no período: ${fmtBRL(total)} — despesas entram no lucro (Lucro = Fat. Líq − Gastos − Despesas).`}>
        <div className="filters"><label className="field"><span className="field-label">Buscar / Categoria</span><input placeholder="Qualquer" value={q} onChange={e=>setQ(e.target.value)} /></label></div>
        <div className="row" style={{ marginBottom: 12 }}>
          <input style={{ width: 280 }} placeholder="Descrição da despesa" value={name} onChange={(e) => setName(e.target.value)} />
          <input style={{ width: 130 }} placeholder="Valor R$" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <input style={{ width: 170 }} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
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
                <tr><th>DATA</th><th>TIPO</th><th>CATEGORIA</th><th>DESCRIÇÃO</th><th className="num">VALOR</th><th>MAIS</th></tr>
              </thead>
              <tbody>
                {expenses.filter(e=>!q||e.name.toLowerCase().includes(q.toLowerCase())).map((e) => (
                  <tr key={e.id}>
                    <td>{fmtDate(e.date)}</td><td>Despesa</td><td>{e.name.split(' ')[0]}</td>
                    <td>
                      {e.name}
                      {e.isDemo && <Badge tone="warn"> DEMO</Badge>}
                    </td>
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
      <Field label="" hint="">
        <span />
      </Field>
    </div>
  );
}

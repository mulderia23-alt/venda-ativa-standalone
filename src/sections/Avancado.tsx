import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Card, Btn, ErrorBox, Empty, Field, useConfirm, Badge } from '../components/ui';

export default function Avancado() {
  const [dashboards, setDashboards] = useState<Array<{ id: number; name: string; revenueType: string; timezone: string; currency: string; countInterest: boolean; countShipping: boolean; position: number }>>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setLoading(true);
    api
      .dashboards()
      .then((r) => {
        setDashboards(r.dashboards);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const create = async () => {
    if (!name.trim()) return;
    try {
      await api.saveDashboard({ name: name.trim(), revenueType: 'liquido', timezone: 'America/Sao_Paulo', currency: 'BRL', position: dashboards.length });
      setName('');
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div>
      {confirmNode}
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <Card title="Dashboards" subtitle="Múltiplos painéis (ex.: um por produto ou por operação). O primeiro é o Principal.">
        <div className="row" style={{ marginBottom: 12 }}>
          <input style={{ width: 300 }} placeholder="Nome do novo dashboard" value={name} onChange={(e) => setName(e.target.value)} />
          <Btn variant="primary" onClick={create}>Criar dashboard</Btn>
        </div>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : dashboards.length === 0 ? (
          <Empty>Nenhum dashboard extra. Crie um novo painel no campo acima para separar os números por produto ou por operação.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>#</th><th>Nome</th><th>Tipo de faturamento</th><th>Fuso</th><th>Moeda</th><th></th></tr>
              </thead>
              <tbody>
                {dashboards.map((d, i) => (
                  <tr key={d.id}>
                    <td>{i + 1}</td>
                    <td>
                      {d.name} {i === 0 && <Badge tone="good">Principal</Badge>}
                    </td>
                    <td>{d.revenueType === 'liquido' ? 'Líquido' : 'Bruto'}</td>
                    <td>{d.timezone}</td>
                    <td>{d.currency}</td>
                    <td>
                      <Btn variant="ghost" disabled={i === 0} onClick={async () => { await api.moveDashboard(d.id, 'up'); load(); }}>↑</Btn>{' '}
                      <Btn variant="ghost" disabled={i === dashboards.length - 1} onClick={async () => { await api.moveDashboard(d.id, 'down'); load(); }}>↓</Btn>{' '}
                      {i !== 0 && (
                        <Btn
                          variant="ghost"
                          onClick={() => ask(`Excluir o dashboard "${d.name}"? Os pedidos não são apagados.`, async () => { await api.deleteDashboard(d.id); load(); })}
                        >
                          Excluir
                        </Btn>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Sobre este deploy">
        <p className="muted">
          App standalone do Venda Ativa, hospedado na Vercel com banco Neon (Postgres). O webhook da Wiapy
          chega em <span className="mono">/api/webhooks/wiapy</span> neste mesmo domínio. Código-fonte e
          instruções de deploy estão no README do repositório.
        </p>
      </Card>
      <Field label="" hint="">
        <span />
      </Field>
    </div>
  );
}

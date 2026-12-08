import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Card, Btn, ErrorBox, Empty, Field } from '../components/ui';

export default function Notificacoes() {
  const [data, setData] = useState<{ salesApproved: boolean; salesPending: boolean; reportTimes: string } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState('');

  useEffect(() => {
    api
      .notifications()
      .then((r) => {
        setData(r.notifications ?? { salesApproved: true, salesPending: true, reportTimes: '08:00,12:00,18:00,23:00' });
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  const save = async () => {
    if (!data) return;
    try {
      await api.saveNotifications(data);
      setSaved('Preferências salvas.');
      setTimeout(() => setSaved(''), 3000);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (loading) return <p className="muted">Carregando…</p>;
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Empty>Não foi possível carregar as preferências de notificação. Atualize a página ou confira a conexão com o banco.</Empty>;

  return (
    <Card title="Notificações" subtitle="Avisos de vendas e horários dos relatórios diários." actions={<Btn variant="primary" onClick={save}>Salvar</Btn>}>
      {saved && <p className="muted">{saved}</p>}
      <Field label="Avisar quando uma venda for aprovada">
        <input type="checkbox" checked={data.salesApproved} onChange={(e) => setData({ ...data, salesApproved: e.target.checked })} />
      </Field>
      <Field label="Avisar quando uma venda ficar pendente (Pix/boleto gerado)">
        <input type="checkbox" checked={data.salesPending} onChange={(e) => setData({ ...data, salesPending: e.target.checked })} />
      </Field>
      <Field label="Horários dos relatórios (separados por vírgula)" hint="Ex.: 08:00,12:00,18:00,23:00">
        <input value={data.reportTimes} onChange={(e) => setData({ ...data, reportTimes: e.target.value })} />
      </Field>
      <p className="muted">
        O envio por e-mail/WhatsApp depende de um serviço de notificação configurado no servidor
        (ainda não implementado nesta versão — as preferências ficam guardadas para quando ele existir).
      </p>
    </Card>
  );
}

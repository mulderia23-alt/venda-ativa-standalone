import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtInt, fmtDateTime } from '../lib/format';
import { Card, ErrorBox, Empty, Badge } from '../components/ui';

export default function Eventos({ from, to, refreshKey }: { from: string; to: string; refreshKey: number }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.events>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tipo,setTipo]=useState('');

  useEffect(() => {
    setLoading(true);
    api
      .events(from, to)
      .then((r) => {
        setData(r);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [from, to, refreshKey]);

  if (loading) return <p className="muted">Carregando…</p>;
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Empty>Sem dados no período. Ajuste o período no topo da tela ou confira se o pixel está instalado na página de vendas.</Empty>;

  const maxFunnel = Math.max(data.funnel.pageView, 1);
  const funnelRows: Array<[string, string, number]> = [
    ['Visualização da página', 'PageView', data.funnel.pageView],
    ['Visualização do produto', 'ViewContent', data.funnel.viewContent],
    ['Adicionou ao carrinho', 'AddToCart', data.funnel.addToCart],
    ['Iniciou o checkout', 'InitiateCheckout', data.funnel.initiateCheckout],
    ['Compra concluída', 'Purchase', data.funnel.purchase]
  ];

  return (
    <div>
      <div className="filters"><label className="field"><span className="field-label">Tipo de evento</span>
        <select value={tipo} onChange={e=>setTipo(e.target.value)}><option value="">Qualquer</option>
        {['PageView','ViewContent','AddToCart','InitiateCheckout','Lead','Purchase'].map(t=><option key={t} value={t}>{t}</option>)}</select></label></div>
      <div className="grid grid-2">
        <Card title="Funil de eventos do pixel">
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
        </Card>
        <Card title="Contadores">
          <p>
            Total de eventos: <strong>{fmtInt(data.total)}</strong>
          </p>
          <p>
            <Badge tone="good">OK: {fmtInt(data.okCount)}</Badge>{' '}
            <Badge tone="bad">Erro: {fmtInt(data.erroCount)}</Badge>
          </p>
          <p className="muted">
            Os eventos de Purchase chegam da Conversions API (vendas aprovadas) e os demais do pixel
            instalado na página. O funil nunca é invertido: cada etapa é no máximo a anterior.
          </p>
        </Card>
      </div>

      <Card title="Eventos recentes do pixel">
        {data.events.length === 0 ? (
          <Empty>Nenhum evento no período. Os eventos aparecem aqui quando alguém visita a página com o pixel instalado — ajuste o período no topo da tela se precisar ver mais dias.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Quando</th><th>Evento</th><th>Status</th><th>URL</th><th>UTM Source</th><th>UTM Medium</th><th>UTM Campaign</th><th>UTM Content</th><th>Detalhe</th></tr>
              </thead>
              <tbody>
                {data.events.filter(e=>!tipo||e.eventName===tipo).map((e) => (
                  <tr key={e.id}>
                    <td>{fmtDateTime(e.occurredAt)}</td>
                    <td>{e.eventName}</td>
                    <td><Badge tone={e.status === 'ok' ? 'good' : 'bad'}>{e.status}</Badge></td>
                    <td className="mono">{e.url || '—'}</td>
                    <td>{e.utmSource || '—'}</td>
                    <td>{e.utmMedium || '—'}</td>
                    <td>{e.utmCampaign || '—'}</td>
                    <td>{e.utmContent || '—'}</td>
                    <td>{e.detail || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Eventos de webhook recebidos">
        {data.webhookEvents.length === 0 ? (
          <Empty>Nenhum webhook recebido no histórico. Faça uma compra teste no checkout.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Quando</th><th>Plataforma</th><th>Evento</th><th>Status</th></tr>
              </thead>
              <tbody>
                {data.webhookEvents.map((e) => (
                  <tr key={e.id}>
                    <td>{fmtDateTime(e.receivedAt)}</td>
                    <td>{e.platform}</td>
                    <td>{e.eventLabel}</td>
                    <td><Badge tone={e.status === 'ok' ? 'good' : 'bad'}>{e.status}</Badge></td>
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

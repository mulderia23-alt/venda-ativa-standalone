import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtInt, fmtDateTime } from '../lib/format';
import { Card, ErrorBox, Empty, Badge, Btn, PeriodFilter, PageHead } from '../components/ui';

const PAGE_SIZE = 50;

export default function Eventos({
  from,
  to,
  refreshKey,
  onPeriod
}: {
  from: string;
  to: string;
  refreshKey: number;
  onPeriod?: (f: string, t: string) => void;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.events>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tipo, setTipo] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [from, to, tipo, status, q]);

  useEffect(() => {
    setLoading(true);
    const extra =
      `${tipo ? `&type=${encodeURIComponent(tipo)}` : ''}` +
      `${status ? `&status=${encodeURIComponent(status)}` : ''}` +
      `${q ? `&q=${encodeURIComponent(q)}` : ''}` +
      `&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`;
    api
      .events(from, to, extra)
      .then((r) => {
        setData(r);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [from, to, refreshKey, tipo, status, q, page]);

  const maxFunnel = Math.max(data?.funnel.pageView ?? 1, 1);
  const funnelRows: Array<[string, string, number]> = data
    ? [
        ['Visualização da página', 'PageView', data.funnel.pageView],
        ['Visualização do produto', 'ViewContent', data.funnel.viewContent],
        ['Adicionou ao carrinho', 'AddToCart', data.funnel.addToCart],
        ['Iniciou o checkout', 'InitiateCheckout', data.funnel.initiateCheckout],
        ['Compra concluída', 'Purchase', data.funnel.purchase]
      ]
    : [];
  const totalPages = data ? Math.max(1, Math.ceil(data.filteredTotal / PAGE_SIZE)) : 1;

  return (
    <div>
      <PageHead
        title="Eventos"
        subtitle="O que o pixel e o webhook registraram no período, com a mesma fonte e o mesmo escopo do Resumo e da Meta."
      />
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <div className="filters">
        <PeriodFilter from={from} to={to} onPeriod={onPeriod} />
        <label className="field">
          <span className="field-label">Tipo de evento</span>
          <select value={tipo} onChange={(e) => setTipo(e.target.value)}>
            <option value="">Qualquer</option>
            {['PageView', 'ViewContent', 'AddToCart', 'InitiateCheckout', 'Lead', 'Purchase'].map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Qualquer</option>
            <option value="ok">OK</option>
            <option value="erro">Erro</option>
          </select>
        </label>
        <label className="field">
          <span className="field-label">Buscar</span>
          <input placeholder="URL, UTM ou detalhe" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>

      {loading && !data ? (
        <p className="muted">Carregando…</p>
      ) : !data ? (
        <Empty>Sem dados no período. Confira se o pixel está instalado na página de vendas.</Empty>
      ) : (
        <>
          {!data.hasEnabledAccount && (
            <div className="warn-box">
              Nenhuma conta de anúncios ligada: ligue o interruptor da conta em Integrações para ver
              os eventos.
            </div>
          )}
          <div className="grid grid-2">
            <Card title="Funil de eventos do pixel">
              <div className="funnel">
                {funnelRows.map(([label, original, n]) => (
                  <div className="funnel-row" key={original}>
                    <span className="funnel-label">
                      {label} <small>({original})</small>
                    </span>
                    <div className="funnel-bar">
                      <div
                        className="funnel-fill"
                        style={{ width: `${Math.max((n / maxFunnel) * 100, n > 0 ? 2 : 0)}%` }}
                      />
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
                Erro é falha no envio à Meta (Conversions API) — o evento da página continua
                registrado e conta no funil; o detalhe de cada linha mostra a causa que a Meta
                devolveu. Purchase chega do webhook de venda aprovada.
              </p>
            </Card>
          </div>

          <Card title="Eventos do pixel">
            {data.events.length === 0 ? (
              <Empty>
                Nenhum evento com esses filtros no período. Os eventos aparecem aqui quando alguém
                visita a página com o pixel instalado.
              </Empty>
            ) : (
              <>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Quando</th>
                        <th>Evento</th>
                        <th>Status</th>
                        <th>URL</th>
                        <th>UTM Source</th>
                        <th>UTM Medium</th>
                        <th>UTM Campaign</th>
                        <th>UTM Content</th>
                        <th>Detalhe</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.events.map((e) => (
                        <tr key={e.id}>
                          <td>{fmtDateTime(e.occurredAt)}</td>
                          <td>{e.eventName}</td>
                          <td>
                            <Badge tone={e.status === 'ok' ? 'good' : 'bad'}>
                              {e.status === 'ok' ? 'OK' : 'Erro'}
                            </Badge>
                          </td>
                          <td className="mono cell-wrap">{e.url || '—'}</td>
                          <td>{e.utmSource || '—'}</td>
                          <td>{e.utmMedium || '—'}</td>
                          <td>{e.utmCampaign || '—'}</td>
                          <td>{e.utmContent || '—'}</td>
                          <td className="cell-wrap">{e.detail || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pagination">
                  <span>
                    Mostrando {fmtInt(page * PAGE_SIZE + 1)}–
                    {fmtInt(Math.min((page + 1) * PAGE_SIZE, data.filteredTotal))} de{' '}
                    {fmtInt(data.filteredTotal)}
                  </span>
                  <Btn disabled={page === 0 || loading} onClick={() => setPage(page - 1)}>
                    ‹ Anterior
                  </Btn>
                  <Btn disabled={page + 1 >= totalPages || loading} onClick={() => setPage(page + 1)}>
                    Próxima ›
                  </Btn>
                </div>
              </>
            )}
          </Card>

          <Card title="Eventos de webhook recebidos">
            {data.webhookEvents.length === 0 ? (
              <Empty>Nenhum webhook recebido no período.</Empty>
            ) : (
              <>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Quando</th>
                        <th>Plataforma</th>
                        <th>Evento</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.webhookEvents.map((e) => (
                        <tr key={e.id}>
                          <td>{fmtDateTime(e.receivedAt)}</td>
                          <td>{e.platform}</td>
                          <td>{e.eventLabel}</td>
                          <td>
                            <Badge tone={e.status === 'ok' ? 'good' : 'bad'}>
                              {e.status === 'ok' ? 'OK' : 'Erro'}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="muted">
                  Mostrando {fmtInt(data.webhookEvents.length)} de {fmtInt(data.webhookTotal)} no
                  período.
                </p>
              </>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

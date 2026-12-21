import { useEffect, useState } from 'react';
import { api, type MetaConnection, type MetaAdAccount, type Pixel, type Webhook } from '../lib/api';
import { fmtDateTime, buildUtmUrl } from '../lib/format';
import { Card, Btn, ErrorBox, Empty, Modal, Field, Badge, Toggle, Tabs, useConfirm } from '../components/ui';

const PLATFORMS = [
  { value: 'wiapy', label: 'Wiapy' },
  { value: 'hotmart', label: 'Hotmart' },
  { value: 'kiwify', label: 'Kiwify' },
  { value: 'cartpanda', label: 'CartPanda' },
  { value: 'eduzz', label: 'Eduzz' },
  { value: 'monetizze', label: 'Monetizze' },
  { value: 'perfectpay', label: 'Perfect Pay' },
  { value: 'yampi', label: 'Yampi' },
  { value: 'cakto', label: 'Cakto' },
  { value: 'braip', label: 'Braip' },
  { value: 'ticto', label: 'Ticto' },
  { value: 'kirvano', label: 'Kirvano' },
  { value: 'greenn', label: 'Greenn' },
  { value: 'outra', label: 'Outra' }
];



export default function Integracoes() {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.integrations>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [snippet, setSnippet] = useState<{ pixel: Pixel; code: string; utmScript?: string } | null>(null);
  const [showAccount, setShowAccount] = useState(false);
  const [showWebhook, setShowWebhook] = useState(false);
  const [showPixel, setShowPixel] = useState(false);
  const [editPixel, setEditPixel] = useState<Pixel | null>(null);
  const [copied, setCopied] = useState('');
  const [tab, setTab] = useState('anuncios');
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setLoading(true);
    api
      .integrations()
      .then((r) => {
        setData(r);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      setError('Não foi possível copiar — copie manualmente.');
    }
  };

  const openSnippet = async (pixel: Pixel) => {
    try {
      const r = await api.pixelSnippet(pixel.id);
      setSnippet({ pixel, code: r.snippet, utmScript: r.utmScript });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const testWebhook = async (w: Webhook) => {
    try {
      await api.testWebhook(w.id);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (loading) return <p className="muted">Carregando…</p>;
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Empty>Não foi possível carregar as integrações. Atualize a página ou confira a conexão com o banco.</Empty>;

  return (
    <div>
      {confirmNode}
      {copied && <p className="muted">Copiado: {copied}</p>}
      <Tabs tabs={[{id:'anuncios',label:'Anúncios'},{id:'webhooks',label:'Webhooks'},{id:'utms',label:'UTMs'},{id:'pixel',label:'Pixel'},{id:'whatsapp',label:'WhatsApp'},{id:'testes',label:'Testes'}]} value={tab} onChange={setTab} />
      {tab==='whatsapp' && <Empty>WhatsApp não conectado — sem integração real ainda.</Empty>}

      {tab==='anuncios' && <><Card title="Contas de anúncios" actions={<Btn variant="primary" onClick={() => setShowAccount(true)}>+ Conta</Btn>}>
        {data.accounts.length === 0 ? (
          <Empty>Nenhuma conta conectada. Cadastre a conta para organizar os gastos por plataforma.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Plataforma</th><th>Nome</th><th>ID da conta</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>
                {data.accounts.map((a) => (
                  <tr key={a.id}>
                    <td>{a.platform}</td>
                    <td>{a.name}</td>
                    <td>{a.accountId || '—'}</td>
                    <td>
                      {a.platform === 'meta' && a.source === 'manual' ? (
                        <span title="Cadastro manual — sem conexão real com o Gerenciador. Conecte o perfil em Meta Ads abaixo para sincronizar.">
                          <Badge tone="muted">manual — sem conexão</Badge>
                        </span>
                      ) : (
                        <Badge tone={a.status === 'conectada' ? 'good' : 'muted'}>{a.status}</Badge>
                      )}
                    </td>
                    <td>
                      <Btn variant="ghost" onClick={() => ask(`Excluir a conta "${a.name}"?`, async () => { await api.deleteAdAccount(a.id); load(); })}>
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

      </>}{tab==='webhooks' && <Card
        title="Webhooks de plataformas de venda"
        subtitle="Cada webhook tem sua própria URL de recebimento neste domínio. Cadastre essa URL na plataforma de vendas."
      >
        <div className="row" style={{ marginBottom: 12 }}>
          <Btn variant="primary" onClick={() => setShowWebhook(true)}>+ Webhook</Btn>
        </div>
        {data.webhooks.length === 0 ? (
          <Empty>Nenhum webhook cadastrado. O webhook da Wiapy já vem pronto no seed — cadastre um se ele não estiver aqui.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Nome</th><th>Plataforma</th><th>Status</th><th>URL de recebimento</th><th>Último evento</th><th></th></tr>
              </thead>
              <tbody>
                {data.webhooks.map((w) => (
                  <tr key={w.id}>
                    <td>{w.name}</td>
                    <td>{w.platform}</td>
                    <td><Badge tone={w.status === 'ativo' ? 'good' : 'muted'}>{w.status}</Badge></td>
                    <td>
                      <span className="mono">{w.receiveUrl}</span>{' '}
                      <Btn variant="ghost" onClick={() => copy('URL do webhook', w.receiveUrl)}>Copiar</Btn>
                    </td>
                    <td>{w.lastEventAt ? `${w.lastEventLabel} · ${fmtDateTime(w.lastEventAt)}` : '—'}</td>
                    <td>
                      <Btn variant="ghost" onClick={() => testWebhook(w)}>Testar</Btn>{' '}
                      <Btn variant="ghost" onClick={() => ask(`Excluir o webhook "${w.name}"?`, async () => { await api.deleteWebhook(w.id); load(); })}>Excluir</Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>}

      {tab==='pixel' && <Card title="Pixels" subtitle="Preencha os dados, confirme em Salvar Dados e o painel gera o Código do Pixel para colar na página. O token fica só no servidor, nunca na página." actions={<Btn variant="primary" onClick={() => { setEditPixel(null); setShowPixel(true); }}>Adicionar Pixel</Btn>}>
        {data.pixels.length === 0 ? (
          <Empty>Nenhum pixel cadastrado. Clique em “Adicionar Pixel”, preencha os dados e confirme — o script da página é gerado na hora.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Nome</th><th>Tipo</th><th>Produto</th><th>Status</th><th>Purchase</th><th>Token</th><th></th></tr>
              </thead>
              <tbody>
                {data.pixels.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}{p.nickname ? <span className="muted"> · {p.nickname}</span> : null}</td>
                    <td style={{ textTransform: 'capitalize' }}>{p.platform}</td>
                    <td>{p.product || 'Qualquer'}</td>
                    <td>
                      <span className="row" style={{ gap: 8 }}>
                        <Toggle checked={p.enabled} label={`${p.enabled ? 'Desativar' : 'Ativar'} pixel ${p.name}`}
                          onChange={async (v) => { await api.togglePixel(p.id, v); load(); }} />
                        <Badge tone={p.enabled ? 'good' : 'muted'}>{p.enabled ? 'Ativado' : 'Desativado'}</Badge>
                      </span>
                    </td>
                    <td>{p.purchaseTrigger === 'aprovadas' ? 'Só aprovadas' : p.purchaseTrigger === 'geradas' ? 'Só geradas' : 'Geradas e aprovadas'}</td>
                    <td><Badge tone={p.accessTokenSet ? 'good' : 'muted'}>{p.accessTokenSet ? 'Configurado (oculto)' : 'Não configurado'}</Badge></td>
                    <td>
                      <Btn variant="ghost" onClick={() => openSnippet(p)}>Ver código</Btn>{' '}
                      <Btn variant="ghost" onClick={() => { setEditPixel(p); setShowPixel(true); }}>Editar</Btn>{' '}
                      <Btn variant="ghost" onClick={() => ask(`Excluir o pixel "${p.name}"?`, async () => { await api.deletePixel(p.id); load(); })}>Excluir</Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>}

      {tab==='anuncios' && <MetaAdsCard />}

      {tab==='utms' && <UtmGenerator />}
      {tab==='testes' && <Testes lastPurchase={data.lastPurchase} lastWebhook={data.lastWebhook} />}

      {showAccount && <AccountForm onClose={() => setShowAccount(false)} onSaved={() => { setShowAccount(false); load(); }} />}
      {showWebhook && <WebhookForm onClose={() => setShowWebhook(false)} onSaved={() => { setShowWebhook(false); load(); }} />}
      {showPixel && (
        <PixelForm
          pixel={editPixel}
          onClose={() => setShowPixel(false)}
          onSaved={(saved) => {
            setShowPixel(false);
            load();
            if (saved) setSnippet({ pixel: saved.pixel, code: saved.snippet, utmScript: saved.utmScript });
          }}
        />
      )}
      {snippet && (
        <Modal title={`Código do Pixel — ${snippet.pixel.name}`} onClose={() => setSnippet(null)}>
          <p className="muted">Cole no &lt;head&gt; da página de vendas. PageView/ViewContent automáticos; InitiateCheckout pela regra configurada. O token nunca vai no código da página.</p>
          <pre className="code">{snippet.code}</pre>
          <div className="row-end">
            <Btn onClick={() => copy('Código do Pixel', snippet.code)}>Copiar</Btn>
          </div>
          {snippet.utmScript && (
            <>
              <p className="muted" style={{ marginTop: 16 }}>Script de UTMs — captura as UTMs e repassa ao checkout da plataforma de venda (Wiapy), para a venda voltar atribuída à campanha/conjunto/anúncio:</p>
              <pre className="code">{snippet.utmScript}</pre>
              <div className="row-end">
                <Btn onClick={() => copy('Script de UTMs', snippet.utmScript!)}>Copiar script de UTMs</Btn>
                <Btn variant="primary" onClick={() => setSnippet(null)}>Fechar</Btn>
              </div>
            </>
          )}
        </Modal>
      )}
    </div>
  );
}

function MetaAdsCard() {
  const [conn, setConn] = useState<MetaConnection | null>(null);
  const [accounts, setAccounts] = useState<MetaAdAccount[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [token, setToken] = useState('');
  const [adAccountId, setAdAccountId] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [toggling, setToggling] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();

  const load = async (refreshAccounts = false) => {
    try {
      const r = await api.metaConnection();
      setConn(r.connection);
      if (r.connection) setAccounts(r.connection.accounts);
      if (refreshAccounts && r.connection) {
        try {
          const a = await api.metaAccounts();
          setAccounts(a.accounts);
        } catch (e) {
          // A lista salva continua valendo; o erro explica por que não atualizou.
          setError((e as Error).message);
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  };

  useEffect(() => {
    // Volta do OAuth: ?meta=conectado ou ?meta=erro&motivo=...
    const q = new URLSearchParams(location.search);
    const meta = q.get('meta');
    if (meta === 'conectado') {
      setInfo('Perfil conectado com o Facebook. Escolha abaixo as contas de anúncio para sincronizar.');
    }
    if (meta === 'erro') {
      setError(q.get('motivo') || 'Falha ao conectar com o Facebook. Tente novamente.');
    }
    if (meta) {
      const u = new URL(location.href);
      u.searchParams.delete('meta');
      u.searchParams.delete('motivo');
      history.replaceState(null, '', u.pathname + u.search);
    }
    load(true);
  }, []);

  const connectOAuth = () => {
    window.location.href = '/api/meta/oauth/start';
  };

  const connectManual = async () => {
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const r = await api.saveMetaConnection({ accessToken: token, adAccountId });
      setConn(r.connection);
      setAccounts(r.connection.accounts);
      setToken('');
      setInfo(`Conectado à conta ${r.connection.accountName}. Clique em "Sincronizar agora" para trazer as campanhas.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const r = await api.testMetaConnection();
      setInfo(`Conexão OK — ${r.accountName || 'perfil'}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sync = async () => {
    setError('');
    setInfo('');
    setBusy(true);
    try {
      const r = await api.syncMeta();
      setInfo(
        `Sincronizado: ${r.accounts} conta(s), ${r.campaigns} campanhas, ${r.adsets} conjuntos, ${r.ads} anúncios em ${r.days} dias — ${r.inserted} linhas novas, ${r.updated} atualizadas${r.skippedDemo ? `, ${r.skippedDemo} puladas (demonstração)` : ''}${r.errors.length ? ` — ${r.errors.length} conta(s) com erro: ${r.errors.join('; ')}` : ''}.`
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () => {
    ask('Desconectar o Meta Ads? As campanhas já sincronizadas continuam no painel.', async () => {
      try {
        await api.deleteMetaConnection();
        setConn(null);
        setAccounts([]);
        setInfo('');
        setError('');
      } catch (e) {
        setError((e as Error).message);
      }
    });
  };

  const toggleAccount = async (accountId: string, enabled: boolean) => {
    setToggling(accountId);
    setError('');
    try {
      await api.toggleMetaAccount(accountId, enabled);
      setAccounts((list) => list.map((a) => (a.accountId === accountId ? { ...a, enabled } : a)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setToggling(null);
    }
  };

  const toggleAll = async (enabled: boolean) => {
    setBusy(true);
    setError('');
    try {
      await api.enableAllMetaAccounts(enabled);
      setAccounts((list) => list.map((a) => ({ ...a, enabled })));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const refreshAccounts = async () => {
    setBusy(true);
    setError('');
    try {
      const a = await api.metaAccounts();
      setAccounts(a.accounts);
      setInfo('Lista de contas atualizada com o Gerenciador.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const allEnabled = accounts.length > 0 && accounts.every((a) => a.enabled);

  return (
    <Card
      title="Meta Ads — Gerenciador de Anúncios"
      subtitle="As campanhas ativadas no gerenciador aparecem na tela Meta, com gasto e métricas por dia — na mesma estrutura (contas, campanhas, conjuntos, anúncios)."
    >
      {confirmNode}
      {error && <ErrorBox message={error} />}
      {info && <p className="muted">{info}</p>}
      {!loaded ? (
        <p className="muted">Carregando…</p>
      ) : !conn ? (
        <>
          <p className="muted">
            Conecte seu perfil do Facebook para trazer as campanhas do gerenciador — igual à
            UTMify. Você autoriza com a sua conta e escolhe quais contas de anúncio sincronizar.
          </p>
          <div className="row">
            <Btn variant="primary" disabled={busy} onClick={connectOAuth}>
              Adicionar perfil
            </Btn>
          </div>
          <p className="muted" style={{ marginTop: 16 }}>
            Ou conecte com token manualmente (usuário do sistema, sem expiração):
          </p>
          <div className="form-grid">
            <Field
              label="Token de acesso (usuário do sistema)"
              hint="Gere no Gerenciador de Negócios com permissão ads_read na conta. Nunca é exibido depois de salvo."
            >
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Cole o token aqui"
              />
            </Field>
            <Field
              label="ID da conta de anúncio"
              hint="Ex.: act_6931458613765 — pode colar só os números."
            >
              <input
                value={adAccountId}
                onChange={(e) => setAdAccountId(e.target.value)}
                placeholder="act_..."
              />
            </Field>
          </div>
          <div className="row-end">
            <Btn variant="primary" disabled={busy || !token || !adAccountId} onClick={connectManual}>
              {busy ? 'Conectando…' : 'Conectar'}
            </Btn>
          </div>
        </>
      ) : (
        <>
          <div className="grid grid-2">
            <div>
              <p className="muted">Perfil conectado</p>
              <p>
                <strong>{conn.authType === 'oauth' ? conn.profileName || 'Perfil do Facebook' : 'Token manual (usuário do sistema)'}</strong>{' '}
                <Badge tone={conn.status === 'conectada' ? 'good' : 'bad'}>{conn.status}</Badge>
              </p>
              {conn.authType === 'oauth' && (
                <p className="muted">
                  {conn.expiresAt
                    ? `Token válido até ${fmtDateTime(conn.expiresAt)}`
                    : 'Token sem expiração conhecida.'}
                </p>
              )}
              {conn.authType === 'manual' && (
                <p className="muted">Conta: <strong>{conn.accountName}</strong> <span className="mono">{conn.adAccountId}</span></p>
              )}
            </div>
            <div>
              <p className="muted">Última sincronização</p>
              <p>{conn.lastSyncAt ? fmtDateTime(conn.lastSyncAt) : 'Nunca sincronizado'}</p>
            </div>
          </div>

          {conn.authType === 'oauth' && conn.tokenExpired && (
            <div className="danger-box">
              O token do Facebook expirou — a sincronização está parada. Clique em{' '}
              <strong>Reconectar</strong> e autorize novamente.
            </div>
          )}
          {conn.authType === 'oauth' && !conn.tokenExpired && conn.tokenExpiringSoon && (
            <div className="warn-box">
              O token expira em breve ({conn.expiresAt ? fmtDateTime(conn.expiresAt) : ''}).
              Reconecte para não perder a sincronização.
            </div>
          )}
          {conn.authType === 'oauth' && (conn.tokenExpired || conn.tokenExpiringSoon) && (
            <div className="row" style={{ marginBottom: 12 }}>
              <Btn variant="primary" disabled={busy} onClick={connectOAuth}>
                Reconectar
              </Btn>
            </div>
          )}
          {conn.authType === 'manual' && (
            <div className="row" style={{ marginBottom: 12 }}>
              <Btn disabled={busy} onClick={connectOAuth}>
                Conectar com o Facebook
              </Btn>
              <span className="muted">Troca o token manual pelo login com o Facebook (perfil + escolha de contas).</span>
            </div>
          )}

          <h4 style={{ margin: '16px 0 4px' }}>Contas de Anúncio (Meta)</h4>
          <p className="muted">
            Ligue a chavinha só da conta que você quer trabalhar: só ela sincroniza e só os dados
            dela aparecem no dashboard (Resumo e Meta). Conta desligada não aparece em lugar
            nenhum — por padrão, nenhuma ligada = dashboard vazio, como na UTMify.
          </p>
          <div className="row" style={{ marginBottom: 8 }}>
            <span className="muted">Ativar todas:</span>
            <Toggle checked={allEnabled} onChange={toggleAll} disabled={busy || accounts.length === 0} label="Ativar todas as contas" />
            <Btn variant="ghost" disabled={busy} onClick={refreshAccounts}>
              Atualizar lista
            </Btn>
          </div>
          {accounts.length === 0 ? (
            <Empty>Nenhuma conta encontrada no perfil. Clique em "Atualizar lista" para buscar as contas do Gerenciador.</Empty>
          ) : (
            <div>
              {accounts.map((a) => (
                <div className="account-row" key={a.accountId}>
                  <Toggle
                    checked={a.enabled}
                    onChange={(v) => toggleAccount(a.accountId, v)}
                    disabled={toggling === a.accountId}
                    label={`${a.enabled ? 'Desligar' : 'Ligar'} a conta ${a.name}`}
                  />
                  <div className="account-info">
                    <div className="account-name">{a.name}</div>
                    <div className="account-id mono">{a.accountId}</div>
                  </div>
                  <Badge tone={a.metaStatus === 'Ativa' ? 'good' : a.metaStatus === 'Desabilitada' ? 'bad' : 'muted'}>
                    {a.metaStatus || '—'}
                  </Badge>
                </div>
              ))}
            </div>
          )}
          <p className="muted" style={{ marginTop: 8 }}>
            O status (Ativa/Desabilitada) vem da Meta. Conta desligada não sincroniza e some do
            Resumo, da tela Meta e dos filtros; campanha pausada dentro da conta ligada continua
            aparecendo. O gasto da Meta vem somente do sync automático, nunca de lançamento manual.
          </p>

          <div className="row">
            <Btn variant="primary" disabled={busy} onClick={sync}>
              {busy ? 'Sincronizando…' : 'Sincronizar agora'}
            </Btn>
            <Btn disabled={busy} onClick={test}>
              Testar conexão
            </Btn>
            <Btn variant="danger" disabled={busy} onClick={disconnect}>
              Desconectar
            </Btn>
          </div>
          <p className="muted">
            A sincronização traz os últimos 30 dias das contas ligadas e roda sozinha a cada
            20 minutos (e ao abrir a tela Meta, se o último sync tiver mais de 10 min). Não é
            tempo real — a Meta atrasa alguns minutos. Na tela Meta, o interruptor pausa/ativa
            de verdade e o orçamento diário é editável clicando no valor.
          </p>
        </>
      )}
    </Card>
  );
}

function AccountForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [platform, setPlatform] = useState('meta');
  const [name, setName] = useState('');
  const [accountId, setAccountId] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await api.saveAdAccount({ platform, name, accountId });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title="Cadastrar conta de anúncio" onClose={onClose}>
      {error && <ErrorBox message={error} />}
      <Field label="Plataforma">
        <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
          <option value="meta">Meta (Facebook/Instagram)</option>
          <option value="tiktok">TikTok</option>
          <option value="kwai">Kwai</option>
        </select>
      </Field>
      <Field label="Nome"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Conta Principal" /></Field>
      <Field label="ID da conta (opcional)"><input value={accountId} onChange={(e) => setAccountId(e.target.value)} /></Field>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" onClick={save}>Salvar</Btn>
      </div>
    </Modal>
  );
}

function WebhookForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [platform, setPlatform] = useState('wiapy');
  const [name, setName] = useState('Wiapy — Galinheiro');
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await api.saveWebhook({ platform, name, token: token.trim() });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title="Cadastrar webhook" onClose={onClose}>
      {error && <ErrorBox message={error} />}
      <Field label="Plataforma">
        <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
          {PLATFORMS.map((p) => (
            <option key={p.value} value={p.value}>{p.label}</option>
          ))}
        </select>
      </Field>
      <Field label="Nome"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field
        label={platform === 'hotmart' ? 'Hottok da Hotmart (opcional)' : 'Token para autenticação (opcional)'}
        hint={
          platform === 'hotmart'
            ? 'Cole aqui o hottok da conta Hotmart (Ferramentas > Webhook > Autenticação). O endpoint valida o header X-HOTMART-HOTTOK enviado pela Hotmart contra este valor — não é header Authorization. Sem hottok, aceita sem validar.'
            : "Se preenchido, o endpoint só aceita requisições com header Authorization igual a este valor. Use o MESMO valor cadastrado no campo 'Token para autenticação' da Wiapy."
        }
      >
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={platform === 'hotmart' ? 'Deixe em branco para aceitar sem validar o hottok' : 'Deixe em branco para aceitar sem token'} />
      </Field>
      <p className="muted">
        A URL de recebimento aparece na lista após salvar: <span className="mono">https://&lt;seu-dominio&gt;/api/webhooks/{platform}</span>
      </p>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" onClick={save}>Salvar</Btn>
      </div>
    </Modal>
  );
}

function PixelForm({ pixel, onClose, onSaved }: { pixel: Pixel | null; onClose: () => void; onSaved: (saved?: { pixel: Pixel; snippet: string; utmScript: string }) => void }) {
  const [f, setF] = useState({
    platform: pixel?.platform ?? 'meta',
    name: pixel?.name ?? '',
    pixelId: pixel?.pixelId ?? '',
    nickname: pixel?.nickname ?? '',
    testEventCode: pixel?.testEventCode ?? '',
    googleIcConversion: pixel?.googleIcConversion ?? '',
    googlePurchaseConversion: pixel?.googlePurchaseConversion ?? '',
    tiktokDomain: pixel?.tiktokDomain ?? '',
    tiktokWebEvents: pixel?.tiktokWebEvents ?? false,
    leadEnabled: pixel?.leadEnabled ?? false,
    addToCartEnabled: pixel?.addToCartEnabled ?? false,
    initiateCheckoutEnabled: pixel?.initiateCheckoutEnabled ?? true,
    icRuleType: pixel?.icRuleType ?? 'contem_texto',
    icRuleText: pixel?.icRuleText ?? 'COMPRAR AGORA',
    keywordEnabled: pixel?.keywordEnabled ?? true,
    purchaseTrigger: pixel?.purchaseTrigger ?? 'aprovadas',
    valueMode: pixel?.valueMode ?? 'total',
    product: pixel?.product ?? 'Qualquer',
    ipMode: pixel?.ipMode ?? 'ipv6_ipv4',
    checkoutDomains: pixel?.checkoutDomains ?? 'pay.wiapy.com'
  });
  const [accessToken, setAccessToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.savePixel({ id: pixel?.id, ...f, ...(accessToken ? { accessToken } : {}) });
      onSaved(r);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggleRow = (label: string, key: 'leadEnabled' | 'addToCartEnabled' | 'initiateCheckoutEnabled' | 'keywordEnabled' | 'tiktokWebEvents') => (
    <div className="row" style={{ justifyContent: 'space-between', padding: '6px 0' }}>
      <span>{label}</span>
      <Toggle checked={!!f[key]} label={label} onChange={(v) => set(key, v)} />
    </div>
  );
  return (
    <Modal title={pixel ? 'Editar Pixel' : 'Adicionar Pixel'} onClose={onClose}>
      {error && <ErrorBox message={error} />}
      <div className="form-grid">
        <Field label="Nome"><input value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="Ex.: Meu Produto" /></Field>
        <Field label="Tipo">
          <select value={f.platform} onChange={(e) => set('platform', e.target.value)}>
            <option value="meta">Meta</option>
            <option value="google">Google</option>
            <option value="kwai">Kwai</option>
            <option value="tiktok">TikTok</option>
            <option value="taboola">Taboola</option>
          </select>
        </Field>
        {f.platform !== 'taboola' && f.platform !== 'google' && (
          <Field label={f.platform === 'meta' ? 'ID do Pixel (Meta, opcional)' : 'ID do Pixel'} hint="Opcional: sem ele, o tracking nosso funciona igual; com ID + token, os eventos também vão para a plataforma (navegador + servidor).">
            <input value={f.pixelId} onChange={(e) => set('pixelId', e.target.value)} placeholder="Ex.: 1701449081574909" />
          </Field>
        )}
        {f.platform !== 'taboola' && (
          <Field label="Apelido"><input value={f.nickname} onChange={(e) => set('nickname', e.target.value)} placeholder="Apelido da credencial" /></Field>
        )}
        {(f.platform === 'meta' || f.platform === 'kwai' || f.platform === 'tiktok') && (
          <Field label="Token (Conversions API)" hint={pixel?.accessTokenSet ? 'Já há um token salvo (oculto). Preencha só para trocar. Nunca vai para a página.' : 'Guardado só no servidor. Nunca vai para a página.'}>
            <input type="password" value={accessToken} onChange={(e) => setAccessToken(e.target.value)} placeholder="Cole o token aqui (nunca exibido)" />
          </Field>
        )}
        {(f.platform === 'kwai' || f.platform === 'tiktok') && (
          <Field label="Código de teste"><input value={f.testEventCode} onChange={(e) => set('testEventCode', e.target.value)} /></Field>
        )}
        {f.platform === 'google' && (
          <>
            <Field label="Conversão InitiateCheckout (Google)"><input value={f.googleIcConversion} onChange={(e) => set('googleIcConversion', e.target.value)} placeholder="AW-.../rótulo" /></Field>
            <Field label="Conversão Compra (Google)"><input value={f.googlePurchaseConversion} onChange={(e) => set('googlePurchaseConversion', e.target.value)} placeholder="AW-.../rótulo" /></Field>
          </>
        )}
        {f.platform === 'tiktok' && (
          <Field label="Domínio (TikTok)"><input value={f.tiktokDomain} onChange={(e) => set('tiktokDomain', e.target.value)} placeholder="Ex.: meuproduto.com.br" /></Field>
        )}
      </div>
      <p className="muted">PageView e ViewContent são automáticos ao abrir a página.</p>
      {(f.platform === 'meta' || f.platform === 'tiktok') && toggleRow('Lead', 'leadEnabled')}
      {toggleRow('AddToCart', 'addToCartEnabled')}
      {toggleRow('InitiateCheckout', 'initiateCheckoutEnabled')}
      {f.initiateCheckoutEnabled && (
        <div className="form-grid">
          <Field label="Regra de Detecção">
            <select value={f.icRuleType} onChange={(e) => set('icRuleType', e.target.value)}>
              <option value="contem">Contém (link)</option>
              <option value="contem_texto">Contém texto (botão)</option>
              <option value="igual">Igual a</option>
              <option value="regex">Regex</option>
            </select>
          </Field>
          <Field label="Texto da regra" hint="Ex.: pay.wiapy.com/ para clique no checkout da Wiapy.">
            <input value={f.icRuleText} onChange={(e) => set('icRuleText', e.target.value)} />
          </Field>
        </div>
      )}
      {toggleRow('Enviar keyword', 'keywordEnabled')}
      {f.platform === 'tiktok' && toggleRow('Eventos web (TikTok)', 'tiktokWebEvents')}
      <div className="form-grid">
        <Field label="Purchase">
          <select value={f.purchaseTrigger} onChange={(e) => set('purchaseTrigger', e.target.value)}>
            <option value="aprovadas">Só aprovadas</option>
            <option value="geradas_aprovadas">Geradas e aprovadas</option>
            <option value="geradas">Só geradas</option>
          </select>
        </Field>
        <Field label="Valor do Envio">
          <select value={f.valueMode} onChange={(e) => set('valueMode', e.target.value)}>
            <option value="total">Valor da venda</option>
            <option value="comissao">Comissão</option>
            <option value="nao_enviar">Não enviar</option>
          </select>
        </Field>
        <Field label="Produto" hint="Qualquer = todos os produtos.">
          <input value={f.product} onChange={(e) => set('product', e.target.value)} placeholder="Qualquer" />
        </Field>
        {f.platform === 'meta' && (
          <Field label="Envio de IP">
            <select value={f.ipMode} onChange={(e) => set('ipMode', e.target.value)}>
              <option value="ipv6_ipv4">IPv6 → IPv4</option>
              <option value="ipv4">Só IPv4</option>
              <option value="ipv6">Só IPv6</option>
              <option value="nao_enviar">Não enviar</option>
            </select>
          </Field>
        )}
        <Field label="Domínios de checkout" hint="Separados por vírgula. O script de UTMs repassa as UTMs a esses links.">
          <input value={f.checkoutDomains} onChange={(e) => set('checkoutDomains', e.target.value)} placeholder="pay.wiapy.com" />
        </Field>
      </div>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" disabled={busy || !f.name} onClick={save}>{busy ? 'Salvando…' : 'Salvar Dados'}</Btn>
      </div>
      <p className="muted">Ao salvar, o Código do Pixel e o script de UTMs são gerados para colar na página.</p>
    </Modal>
  );
}

function UtmGenerator() {
  const [templates, setTemplates] = useState<Record<string, { label: string; template: string }>>({});
  const [utmScript, setUtmScript] = useState('');
  const [base, setBase] = useState('https://meuproduto.com.br/');
  const [utm, setUtm] = useState({ utm_source: '', utm_medium: '', utm_campaign: '', utm_content: '', utm_term: '', src: '', sck: '' });
  const [copied, setCopied] = useState('');
  useEffect(() => {
    api.utmTemplates().then((r) => { setTemplates(r.templates); setUtmScript(r.utmScript); }).catch(() => {});
  }, []);
  const url = (() => {
    try {
      return buildUtmUrl(base, utm);
    } catch {
      return '';
    }
  })();
  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      /* ignore */
    }
  };
  const set = (k: string, v: string) => setUtm((u) => ({ ...u, [k]: v }));
  return (
    <div>
      <Card title="Parâmetros de UTM para os anúncios" subtitle="Cole no campo de parâmetros de URL do anúncio. Nome|ID é o que atribui a venda à campanha, ao conjunto e ao anúncio certos.">
        {Object.entries(templates).map(([key, t]) => (
          <div key={key} style={{ marginBottom: 14 }}>
            <p><strong>{t.label}</strong></p>
            <p className="mono">{t.template}</p>
            <Btn variant="ghost" onClick={() => copy(`Template ${t.label}`, t.template)}>Copiar</Btn>
          </div>
        ))}
        {copied && <p className="muted">Copiado: {copied}</p>}
      </Card>
      <Card title="Script de UTMs para a página" subtitle="Cole no <head> da página de vendas. Ele captura utm_*/src/sck/xcod e os click IDs, guarda e repassa aos links de checkout (pay.wiapy.com) — conectando a página à plataforma de venda.">
        <pre className="code">{utmScript}</pre>
        <Btn onClick={() => copy('Script de UTMs', utmScript)}>Copiar script de UTMs</Btn>
      </Card>
      <Card title="Gerador de UTMs Orgânicas" subtitle="Monte o link da página com as UTMs para postar fora dos anúncios.">
        <div className="form-grid">
          <Field label="URL da página"><input value={base} onChange={(e) => setBase(e.target.value)} /></Field>
          <Field label="utm_source"><input value={utm.utm_source} onChange={(e) => set('utm_source', e.target.value)} placeholder="Ex.: instagram" /></Field>
          <Field label="utm_medium"><input value={utm.utm_medium} onChange={(e) => set('utm_medium', e.target.value)} placeholder="Ex.: bio" /></Field>
          <Field label="utm_campaign"><input value={utm.utm_campaign} onChange={(e) => set('utm_campaign', e.target.value)} /></Field>
          <Field label="utm_content"><input value={utm.utm_content} onChange={(e) => set('utm_content', e.target.value)} /></Field>
          <Field label="utm_term"><input value={utm.utm_term} onChange={(e) => set('utm_term', e.target.value)} /></Field>
          <Field label="src"><input value={utm.src} onChange={(e) => set('src', e.target.value)} /></Field>
          <Field label="sck"><input value={utm.sck} onChange={(e) => set('sck', e.target.value)} /></Field>
        </div>
        <p className="mono">{url || 'URL inválida'}</p>
        <Btn onClick={() => copy('Link com UTMs', url)}>Copiar link</Btn>
        {copied && <span className="muted"> Copiado: {copied}</span>}
      </Card>
    </div>
  );
}

function Testes({ lastPurchase, lastWebhook }: { lastPurchase: { occurredAt: number; status: string; detail: string } | null; lastWebhook: { receivedAt: number; label: string; status: string } | null }) {
  return (
    <Card title="Testes — status dos últimos eventos">
      <div className="grid grid-2">
        <div>
          <p className="muted">Último evento recebido por webhook</p>
          {lastWebhook ? (
            <p>
              <Badge tone={lastWebhook.status === 'ok' ? 'good' : 'bad'}>{lastWebhook.status}</Badge>{' '}
              {lastWebhook.label} · {fmtDateTime(new Date(lastWebhook.receivedAt))}
            </p>
          ) : (
            <Empty>Nenhum evento recebido ainda. Faça uma compra teste no checkout.</Empty>
          )}
        </div>
        <div>
          <p className="muted">Último Purchase enviado ao pixel</p>
          {lastPurchase ? (
            <p>
              <Badge tone={lastPurchase.status === 'ok' ? 'good' : 'bad'}>{lastPurchase.status}</Badge>{' '}
              {lastPurchase.detail} · {fmtDateTime(new Date(lastPurchase.occurredAt))}
            </p>
          ) : (
            <Empty>Nenhum Purchase enviado ainda. O primeiro é enviado quando uma venda for aprovada com o pixel e o token da Conversions API configurados.</Empty>
          )}
        </div>
      </div>
    </Card>
  );
}

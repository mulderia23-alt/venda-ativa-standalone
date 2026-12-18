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

const UTM_SCRIPT = `<!-- Script de passagem de UTMs — cole no <head> da página de vendas.
     Ele guarda as UTMs da URL e as repassa ao checkout, para chegarem no webhook. -->
<script>
(function () {
  var params = new URLSearchParams(location.search);
  var keys = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','src','sck','fbclid'];
  var saved = {};
  keys.forEach(function (k) { var v = params.get(k); if (v) saved[k] = v; });
  if (Object.keys(saved).length) {
    try { sessionStorage.setItem('va_utms', JSON.stringify(saved)); } catch (e) {}
  } else {
    try { saved = JSON.parse(sessionStorage.getItem('va_utms') || '{}'); } catch (e) { saved = {}; }
  }
  document.querySelectorAll('a[href*="pay.wiapy.com"]').forEach(function (a) {
    var u = new URL(a.href);
    Object.keys(saved).forEach(function (k) { u.searchParams.set(k, saved[k]); });
    a.href = u.toString();
  });
})();
</script>`;

export default function Integracoes() {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.integrations>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [snippet, setSnippet] = useState<{ pixel: Pixel; code: string } | null>(null);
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
      setSnippet({ pixel, code: r.snippet });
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

      {tab==='pixel' && <Card title="Pixels" subtitle="O token da Conversions API fica guardado no servidor e nunca é exibido. Prefira a variável de ambiente META_CAPI_TOKEN (veja o README)." actions={<Btn variant="primary" onClick={() => { setEditPixel(null); setShowPixel(true); }}>+ Pixel</Btn>}>
        {data.pixels.length === 0 ? (
          <Empty>Nenhum pixel cadastrado. Clique em “+ Pixel” para conectar o pixel da Meta e enviar o Purchase de cada venda aprovada.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Nome</th><th>Plataforma</th><th>ID do pixel</th><th>Purchase</th><th>Valor</th><th>InitiateCheckout</th><th>Token</th><th></th></tr>
              </thead>
              <tbody>
                {data.pixels.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>{p.platform}</td>
                    <td className="mono">{p.pixelId}</td>
                    <td>{p.purchaseTrigger === 'aprovadas' ? 'Só aprovadas' : 'Pendentes + aprovadas'}</td>
                    <td>{p.valueMode === 'total' ? 'Total' : 'Comissão'}</td>
                    <td>{p.checkoutEvent === 'botao_pagina' ? 'Clique no botão' : p.checkoutEvent === 'pagina_checkout' ? 'Abertura do checkout' : 'Desativado'}</td>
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
          onSaved={() => { setShowPixel(false); load(); }}
        />
      )}
      {snippet && (
        <Modal title={`Código do pixel — ${snippet.pixel.name}`} onClose={() => setSnippet(null)}>
          <p className="muted">Cole no &lt;head&gt; da página de vendas. O token da Conversions API nunca vai no código da página.</p>
          <pre className="code">{snippet.code}</pre>
          <div className="row-end">
            <Btn onClick={() => copy('Código do pixel', snippet.code)}>Copiar código</Btn>
            <Btn variant="primary" onClick={() => setSnippet(null)}>Fechar</Btn>
          </div>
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
      await api.saveWebhook({ platform, name, token });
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
        label="Token para autenticação (opcional)"
        hint="Se preenchido, o endpoint só aceita requisições com header Authorization igual a este valor. Use o MESMO valor cadastrado no campo 'Token para autenticação' da Wiapy."
      >
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Deixe em branco para aceitar sem token" />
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

function PixelForm({ pixel, onClose, onSaved }: { pixel: Pixel | null; onClose: () => void; onSaved: () => void }) {
  const [platform, setPlatform] = useState(pixel?.platform ?? 'meta');
  const [name, setName] = useState(pixel?.name ?? '');
  const [pixelId, setPixelId] = useState(pixel?.pixelId ?? '');
  const [purchaseTrigger, setPurchaseTrigger] = useState(pixel?.purchaseTrigger ?? 'aprovadas');
  const [valueMode, setValueMode] = useState(pixel?.valueMode ?? 'total');
  const [checkoutEvent, setCheckoutEvent] = useState(pixel?.checkoutEvent ?? 'botao_pagina');
  const [accessToken, setAccessToken] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await api.savePixel({
        id: pixel?.id,
        platform,
        name,
        pixelId,
        purchaseTrigger,
        valueMode,
        checkoutEvent,
        ...(accessToken ? { accessToken } : {})
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title={pixel ? 'Editar pixel' : 'Cadastrar pixel'} onClose={onClose}>
      {error && <ErrorBox message={error} />}
      <div className="form-grid">
        <Field label="Plataforma">
          <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
            <option value="meta">Meta</option>
            <option value="tiktok">TikTok</option>
            <option value="kwai">Kwai</option>
          </select>
        </Field>
        <Field label="Nome"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Pixel Meta — Galinheiro" /></Field>
        <Field label="ID do pixel"><input value={pixelId} onChange={(e) => setPixelId(e.target.value)} placeholder="Ex.: 1701449081574909" /></Field>
        <Field label="Enviar Purchase">
          <select value={purchaseTrigger} onChange={(e) => setPurchaseTrigger(e.target.value)}>
            <option value="aprovadas">Só em vendas aprovadas</option>
            <option value="pendentes_aprovadas">Pendentes + aprovadas</option>
          </select>
        </Field>
        <Field label="Valor do Purchase">
          <select value={valueMode} onChange={(e) => setValueMode(e.target.value)}>
            <option value="total">Total da venda</option>
            <option value="comissao">Comissão</option>
          </select>
        </Field>
        <Field label="InitiateCheckout">
          <select value={checkoutEvent} onChange={(e) => setCheckoutEvent(e.target.value)}>
            <option value="botao_pagina">Clique no botão de compra</option>
            <option value="pagina_checkout">Abertura do checkout</option>
            <option value="desativado">Desativado</option>
          </select>
        </Field>
      </div>
      <Field
        label="Token da Conversions API (opcional)"
        hint={pixel?.accessTokenSet ? 'Já há um token salvo (oculto). Preencha só para trocar.' : 'Se vazio, o app usa a variável de ambiente META_CAPI_TOKEN.'}
      >
        <input type="password" value={accessToken} onChange={(e) => setAccessToken(e.target.value)} placeholder="Cole o token aqui para salvar (nunca exibido)" />
      </Field>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" onClick={save}>Salvar</Btn>
      </div>
    </Modal>
  );
}

function UtmGenerator() {
  const [base, setBase] = useState('https://pay.wiapy.com/myi965Q-LJP');
  const [utm, setUtm] = useState({ utm_source: 'facebook', utm_medium: 'cpc', utm_campaign: 'galinheiro', utm_content: '', utm_term: '', src: '' });
  const [copied, setCopied] = useState('');
  const [tab, setTab] = useState('anuncios');
  const [showScript, setShowScript] = useState(false);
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
    <Card title="Gerador de UTMs" subtitle="Monte o link do checkout com as UTMs e o script que leva as UTMs da página até o checkout.">
      <div className="form-grid">
        <Field label="URL base (checkout)"><input value={base} onChange={(e) => setBase(e.target.value)} /></Field>
        <Field label="utm_source"><input value={utm.utm_source} onChange={(e) => set('utm_source', e.target.value)} /></Field>
        <Field label="utm_medium"><input value={utm.utm_medium} onChange={(e) => set('utm_medium', e.target.value)} /></Field>
        <Field label="utm_campaign"><input value={utm.utm_campaign} onChange={(e) => set('utm_campaign', e.target.value)} /></Field>
        <Field label="utm_content"><input value={utm.utm_content} onChange={(e) => set('utm_content', e.target.value)} /></Field>
        <Field label="utm_term"><input value={utm.utm_term} onChange={(e) => set('utm_term', e.target.value)} /></Field>
      </div>
      <p className="mono">{url || 'URL inválida'}</p>
      <div className="row">
        <Btn onClick={() => copy('Link com UTMs', url)}>Copiar link</Btn>
        <Btn variant="ghost" onClick={() => setShowScript(!showScript)}>{showScript ? 'Ocultar script' : 'Ver script de passagem de UTMs'}</Btn>
        {copied && <span className="muted">Copiado: {copied}</span>}
      </div>
      {showScript && (
        <div style={{ marginTop: 12 }}>
          <pre className="code">{UTM_SCRIPT}</pre>
          <Btn onClick={() => copy('Script de UTMs', UTM_SCRIPT)}>Copiar script</Btn>
        </div>
      )}
    </Card>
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

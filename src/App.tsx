import { useEffect, useState } from 'react';
import { api } from './lib/api';
import { monthStartISO, todayISO } from './lib/format';
import { Btn, ErrorBox } from './components/ui';
import Resumo from './sections/Resumo';
import Plataforma from './sections/Plataformas';
import Utms from './sections/Utms';
import Integracoes from './sections/Integracoes';
import Regras from './sections/Regras';
import Taxas from './sections/Taxas';
import Despesas from './sections/Despesas';
import Relatorios from './sections/Relatorios';
import Pedidos from './sections/Pedidos';
import Eventos from './sections/Eventos';
import Notificacoes from './sections/Notificacoes';
import Assinatura from './sections/Assinatura';
import Conta from './sections/Conta';
import Avancado from './sections/Avancado';

type SectionId =
  | 'resumo' | 'meta' | 'tiktok' | 'kwai' | 'utms' | 'integracoes' | 'regras'
  | 'taxas' | 'despesas' | 'relatorios' | 'pedidos' | 'eventos' | 'notificacoes'
  | 'assinatura' | 'conta' | 'avancado';

const NAV: Array<{ group: string; items: Array<{ id: SectionId; label: string }> }> = [
  { group: 'Painel', items: [{ id: 'resumo', label: 'Resumo' }] },
  {
    group: 'Tráfego',
    items: [
      { id: 'meta', label: 'Meta' },
      { id: 'tiktok', label: 'TikTok' },
      { id: 'kwai', label: 'Kwai' }
    ]
  },
  {
    group: 'Vendas',
    items: [
      { id: 'utms', label: 'UTMs' },
      { id: 'pedidos', label: 'Pedidos' },
      { id: 'eventos', label: 'Eventos' },
      { id: 'relatorios', label: 'Relatórios' }
    ]
  },
  {
    group: 'Configuração',
    items: [
      { id: 'integracoes', label: 'Integrações' },
      { id: 'regras', label: 'Regras' },
      { id: 'taxas', label: 'Taxas' },
      { id: 'despesas', label: 'Despesas' },
      { id: 'notificacoes', label: 'Notificações' },
      { id: 'assinatura', label: 'Assinatura' },
      { id: 'conta', label: 'Minha conta' },
      { id: 'avancado', label: 'Avançado' }
    ]
  }
];

const TITLES: Record<SectionId, string> = {
  resumo: 'Resumo',
  meta: 'Meta — Facebook e Instagram',
  tiktok: 'TikTok',
  kwai: 'Kwai',
  utms: 'UTMs',
  integracoes: 'Integrações',
  regras: 'Regras de automação',
  taxas: 'Taxas e custos',
  despesas: 'Despesas',
  relatorios: 'Relatórios',
  pedidos: 'Pedidos',
  eventos: 'Eventos do pixel',
  notificacoes: 'Notificações',
  assinatura: 'Assinatura',
  conta: 'Minha conta',
  avancado: 'Avançado'
};

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [section, setSection] = useState<SectionId>('resumo');
  const [from, setFrom] = useState(monthStartISO());
  const [to, setTo] = useState(todayISO());
  const [hasDemo, setHasDemo] = useState(false);

  useEffect(() => {
    api
      .me()
      .then(() => setAuthed(true))
      .catch(() => setAuthed(false));
  }, []);

  useEffect(() => {
    if (!authed) return;
    api
      .orders(from, to)
      .then((r) => setHasDemo(r.orders.some((o) => o.isDemo)))
      .catch(() => undefined);
  }, [authed, from, to]);

  const clearDemo = async () => {
    await api.clearDemo();
    setHasDemo(false);
    location.reload();
  };

  if (authed === null) return <p className="muted" style={{ padding: 24 }}>Carregando…</p>;
  if (!authed) return <Login onOk={() => setAuthed(true)} />;

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">V$</span>
          <span className="brand-name">Venda Ativa</span>
        </div>
        {NAV.map((g) => (
          <div key={g.group}>
            <div className="nav-section">{g.group}</div>
            {g.items.map((item) => (
              <button
                key={item.id}
                className={`nav-item ${section === item.id ? 'active' : ''}`}
                onClick={() => setSection(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        ))}
        <div className="sidebar-foot">
          <Btn variant="ghost" onClick={async () => { await api.logout(); setAuthed(false); }}>
            Sair
          </Btn>
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          <h2>{TITLES[section]}</h2>
          <div className="period">
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="De" />
            <span className="muted">até</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Até" />
          </div>
        </div>

        {hasDemo && (
          <div className="demo-banner">
            <span>
              <strong>DEMONSTRAÇÃO</strong> — há dados de exemplo neste painel (pedidos, campanhas e
              eventos marcados como DEMO).
            </span>
            <Btn variant="ghost" onClick={clearDemo}>
              Apagar dados de demonstração
            </Btn>
          </div>
        )}

        {section === 'resumo' && <Resumo from={from} to={to} />}
        {section === 'meta' && <Plataforma platform="meta" from={from} to={to} />}
        {section === 'tiktok' && <Plataforma platform="tiktok" from={from} to={to} />}
        {section === 'kwai' && <Plataforma platform="kwai" from={from} to={to} />}
        {section === 'utms' && <Utms from={from} to={to} />}
        {section === 'integracoes' && <Integracoes />}
        {section === 'regras' && <Regras />}
        {section === 'taxas' && <Taxas />}
        {section === 'despesas' && <Despesas from={from} to={to} />}
        {section === 'relatorios' && <Relatorios from={from} to={to} />}
        {section === 'pedidos' && <Pedidos from={from} to={to} />}
        {section === 'eventos' && <Eventos from={from} to={to} />}
        {section === 'notificacoes' && <Notificacoes />}
        {section === 'assinatura' && <Assinatura />}
        {section === 'conta' && <Conta />}
        {section === 'avancado' && <Avancado />}
      </main>
    </div>
  );
}

function Login({ onOk }: { onOk: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.login(password);
      onOk();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const seedDemo = async () => {
    setBusy(true);
    try {
      await api.login(password);
      await api.seedDemo();
      setDemo(true);
      onOk();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="brand">
          <span className="brand-mark">V$</span>
          <span className="brand-name">Venda Ativa</span>
        </div>
        <h1>Entrar no painel</h1>
        <p className="muted">Rastreador próprio de vendas — Meta, TikTok e Kwai.</p>
        {error && <ErrorBox message={error} />}
        {demo && <p className="muted">Dados de demonstração semeados.</p>}
        <label className="field">
          <span className="field-label">Senha do painel</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        </label>
        <Btn variant="primary" type="submit" disabled={busy || !password}>
          {busy ? 'Entrando…' : 'Entrar'}
        </Btn>
        <p className="muted" style={{ marginTop: 14 }}>
          Primeira vez aqui? Entre com a senha e use o botão abaixo para ver o painel com dados de
          exemplo (marcados como DEMONSTRAÇÃO, apagáveis com um clique).
        </p>
        <Btn variant="ghost" type="button" disabled={busy || !password} onClick={seedDemo}>
          Entrar e semear dados de demonstração
        </Btn>
      </form>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { api } from './lib/api';
import { todayISO } from './lib/format';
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
  | 'resumo' | 'meta' | 'google' | 'kwai' | 'tiktok' | 'taboola' | 'utms' | 'integracoes' | 'regras'
  | 'taxas' | 'despesas' | 'relatorios' | 'pedidos' | 'eventos' | 'notificacoes'
  | 'assinatura' | 'conta' | 'avancado' | 'indique' | 'suporte' | 'novidades' | 'aplicativo';

const NAV: Array<{ id: SectionId; label: string; icon: string }> = [
  { id: 'resumo', label: 'Resumo', icon: '▦' },
  { id: 'meta', label: 'Meta', icon: 'ⓕ' },
  { id: 'google', label: 'Google', icon: 'G' },
  { id: 'kwai', label: 'Kwai', icon: 'K' },
  { id: 'tiktok', label: 'TikTok', icon: '♪' },
  { id: 'taboola', label: 'Taboola', icon: 'T' },
  { id: 'utms', label: 'UTMs', icon: '⛓' },
  { id: 'integracoes', label: 'Integrações', icon: '▣' },
  { id: 'regras', label: 'Regras', icon: '⚙' },
  { id: 'taxas', label: 'Taxas', icon: '%' },
  { id: 'despesas', label: 'Despesas', icon: '$' },
  { id: 'relatorios', label: 'Relatórios', icon: '▥' },
  { id: 'pedidos', label: 'Pedidos', icon: '▤' },
  { id: 'eventos', label: 'Eventos', icon: '↯' },
  { id: 'notificacoes', label: 'Notificações', icon: '◔' },
  { id: 'assinatura', label: 'Assinatura', icon: '◆' },
  { id: 'conta', label: 'Minha conta', icon: '◎' },
  { id: 'avancado', label: 'Avançado', icon: '⚙' },
  { id: 'indique', label: 'Indique e Ganhe 10%', icon: '%' },
  { id: 'suporte', label: 'Suporte', icon: '?' },
  { id: 'novidades', label: 'Novidades', icon: '✦' },
  { id: 'aplicativo', label: 'Aplicativo', icon: '▯' }
];

const TITLES: Record<SectionId, string> = {
  resumo: 'Resumo',
  meta: 'Meta',
  google: 'Google',
  taboola: 'Taboola',
  indique: 'Indique e Ganhe 10%',
  suporte: 'Suporte',
  novidades: 'Novidades',
  aplicativo: 'Aplicativo',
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

// Uma frase por tela: o que ela mostra e para que serve.

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [section, setSection] = useState<SectionId>(() => {
    const h = location.hash.replace('#', '') as SectionId;
    return NAV.some((n) => n.id === h) ? h : 'resumo';
  });
  const [from, setFrom] = useState(todayISO());
  const [to, setTo] = useState(todayISO());
  const [refreshKey, setRefreshKey] = useState(0);
  const [me, setMe] = useState<{ email: string; name: string } | null>(null);
  const [syncMsg, setSyncMsg] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('va-menu') === '1');
  const [menuOpen, setMenuOpen] = useState(false);
  const [hideValues, setHideValues] = useState(false);
  const [editSignal, setEditSignal] = useState(0);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!authed) return;
    api
      .me()
      .then((r) => setMe(r.user))
      .catch(() => undefined);
  }, [authed]);

  useEffect(() => {
    api
      .me()
      .then(() => setAuthed(true))
      .catch(() => setAuthed(false));
  }, []);

  // Volta do OAuth do Facebook (?meta=conectado ou ?meta=erro): cai direto
  // na tela Integrações, onde fica o card do Meta Ads.
  useEffect(() => {
    if (!authed) return;
    const meta = new URLSearchParams(location.search).get('meta');
    if (meta === 'conectado' || meta === 'erro') { setSection('integracoes'); history.replaceState(null, '', '#integracoes'); }
  }, [authed]);

  // Atualizar: na tela Meta, sincroniza as campanhas com o Gerenciador antes
  // de recarregar; nas demais telas, só recarrega os dados.
  const refresh = async () => {
    if (section === 'meta') {
      setSyncing(true);
      setSyncMsg('');
      try {
        const r = await api.syncMeta();
        setSyncMsg(
          `Meta sincronizado agora: ${r.accounts} ${r.accounts === 1 ? 'conta' : 'contas'}, ${r.campaigns} campanhas, ${r.adsets} conjuntos, ${r.ads} anúncios — ${r.inserted} linhas novas, ${r.updated} atualizadas${r.errors.length ? ` — ${r.errors.length} ${r.errors.length === 1 ? 'conta' : 'contas'} com erro: ${r.errors.join('; ')}` : ''}.`
        );
      } catch (e) {
        setSyncMsg(`Sincronização do Meta falhou: ${(e as Error).message}`);
      } finally {
        setSyncing(false);
      }
    }
    setRefreshKey((k) => k + 1);
  };

  if (authed === null) return <p className="muted" style={{ padding: 24 }}>Carregando…</p>;
  if (!authed) return <Login onOk={() => setAuthed(true)} />;

  const goSection = (id: SectionId) => {
    setSection(id);
    history.replaceState(null, '', `#${id}`);
    setMenuOpen(false);
    window.scrollTo(0, 0);
    if (['google','taboola'].includes(id)) setToast(`${TITLES[id]} não conectado — sem dados reais ainda. Conecte em Integrações quando houver integração.`);
    else setToast('');
  };

  return (
    <div className={`layout ${hideValues ? 'hide-values' : ''}`}>
      {menuOpen && <div className="sidebar-overlay" onClick={() => setMenuOpen(false)} aria-hidden="true" />}
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''} ${menuOpen ? 'open' : ''}`}>
        <div className="brand-row">
          <span className="brand-mark">V$</span>
          <span className="brand-text"><span className="brand-name" style={{fontSize:18}}>Venda Ativa</span></span>
          <button className="collapse-btn" aria-label="Recolher menu" onClick={() => { setCollapsed(!collapsed); localStorage.setItem('va-menu', collapsed ? '0' : '1'); }}>☰</button>
        </div>
        {NAV.map((item) => (
          <button key={item.id} title={item.label} className={`nav-item ${section === item.id ? 'active' : ''}`} onClick={() => goSection(item.id)}>
            <span className="nav-icon">{item.icon}</span><span className="nav-label">{item.label}</span>
          </button>
        ))}
        <div className="sidebar-foot">
          <Btn variant="ghost" onClick={async () => { await api.logout(); setAuthed(false); }}>{collapsed ? '⏻' : 'Sair'}</Btn>
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          <button className="mobile-menu-btn" aria-label="Abrir menu" onClick={() => setMenuOpen(true)}>☰</button>
          <div className="topbar-title"><h2>Dashboard - Principal</h2></div>
          <button className="icon-btn" title={hideValues ? 'Mostrar valores' : 'Ocultar valores'} onClick={() => setHideValues(!hideValues)}>{hideValues ? '◉' : '◎'}</button>
          {section === 'resumo' && (
            <button className="icon-btn" title="Editar dashboard" aria-label="Editar dashboard" onClick={() => setEditSignal((n) => n + 1)}>✎</button>
          )}
          <span className="muted topbar-lang">PT-BR</span>
          <button className="user-chip" onClick={() => goSection('conta')} title={me?.email ?? 'Minha conta'}>
            <span className="user-avatar">{(me?.name?.trim()?.[0] || 'M').toUpperCase()}</span>
            <span className="user-chip-name">{me?.name || 'Marcos'}<br /><small className="muted">Usuário</small></span>
          </button>
        </div>
        {toast && <div className="toast" onClick={() => setToast('')}>{toast}</div>}
        {syncMsg && (
          <div className="sync-msg" role="status">
            <span>{syncMsg}</span>
            <button className="error-close" onClick={() => setSyncMsg('')} aria-label="Fechar">×</button>
          </div>
        )}

        {section === 'resumo' && <Resumo from={from} to={to} refreshKey={refreshKey} editSignal={editSignal} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} onRefresh={refresh} />}
        {section === 'meta' && <Plataforma platform="meta" from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} onRefresh={refresh} />}
        {section === 'google' && <Plataforma platform="google" from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'taboola' && <Plataforma platform="taboola" from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'tiktok' && <Plataforma platform="tiktok" from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'indique' && <div className="empty-box">Painel pessoal do Marcos — sem programa de indicação. Nada para indicar aqui.</div>}
        {section === 'suporte' && <div className="empty-box">Ajuda rápida: conexões e pixel em <button className="link-btn" onClick={() => goSection('integracoes')}>Integrações</button>; vendas em <button className="link-btn" onClick={() => goSection('pedidos')}>Pedidos</button>; eventos do pixel em <button className="link-btn" onClick={() => goSection('eventos')}>Eventos</button>; automações em <button className="link-btn" onClick={() => goSection('regras')}>Regras</button>.</div>}
        {section === 'novidades' && <div className="card"><div className="card-body"><h3>Novidades</h3><p>22/12/2026 — Varredura completa: só dados reais (teste/demonstração fora de Pedidos e das métricas), IC com a mesma fonte e escopo em Resumo, Eventos e Meta, filtro de período em todas as telas e Eventos com paginação.</p><p>17/12/2026 — Painel no padrão UTMify: menu lateral recolhível, Resumo com filtros e dashboard editável, Meta com colunas personalizáveis, sincronização a cada 20 min, pausar/orçamento reais na Meta.</p></div></div>}
        {section === 'aplicativo' && <div className="empty-box">Sem aplicativo de loja: abra <a href="https://venda-ativa-standalone.vercel.app/" target="_blank" rel="noreferrer">venda-ativa-standalone.vercel.app</a> no navegador do celular e adicione à tela inicial.</div>}
        {section === 'kwai' && <Plataforma platform="kwai" from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'utms' && <Utms from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'integracoes' && <Integracoes />}
        {section === 'regras' && <Regras />}
        {section === 'taxas' && <Taxas />}
        {section === 'despesas' && <Despesas from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'relatorios' && <Relatorios from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'pedidos' && <Pedidos from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'eventos' && <Eventos from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'notificacoes' && <Notificacoes />}
        {section === 'assinatura' && <Assinatura />}
        {section === 'conta' && <Conta />}
        {section === 'avancado' && <Avancado />}
      </main>
    </div>
  );
}

function Login({ onOk }: { onOk: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.login(email, password);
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
          <span className="brand-text">
            <span className="brand-name">Venda Ativa</span>
            <span className="brand-sub">Meta · TikTok · Kwai</span>
          </span>
        </div>
        <h1>Entrar no painel</h1>
        <p className="muted">Rastreador próprio de vendas — Meta, TikTok e Kwai.</p>
        {error && <ErrorBox message={error} />}
        <label className="field">
          <span className="field-label">E-mail</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus placeholder="seu@email.com" />
        </label>
        <label className="field">
          <span className="field-label">Senha</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <Btn variant="primary" type="submit" disabled={busy || !email || !password}>
          {busy ? 'Entrando…' : 'Entrar'}
        </Btn>
      </form>
    </div>
  );
}

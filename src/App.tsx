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
  | 'resumo' | 'meta' | 'google' | 'kwai' | 'tiktok' | 'taboola' | 'utms' | 'integracoes' | 'regras'
  | 'taxas' | 'despesas' | 'relatorios' | 'pedidos' | 'eventos' | 'notificacoes'
  | 'assinatura' | 'conta' | 'avancado' | 'indique' | 'suporte' | 'novidades' | 'aplicativo';

const NAV: Array<{ id: SectionId; label: string; icon: string; dot?: boolean }> = [
  { id: 'resumo', label: 'Resumo', icon: '▦' },
  { id: 'meta', label: 'Meta', icon: 'ⓕ' },
  { id: 'google', label: 'Google', icon: 'G' },
  { id: 'kwai', label: 'Kwai', icon: 'K' },
  { id: 'tiktok', label: 'TikTok', icon: '♪' },
  { id: 'taboola', label: 'Taboola', icon: 'T' },
  { id: 'utms', label: 'UTMs', icon: '🔗' },
  { id: 'integracoes', label: 'Integrações', icon: '🧩' },
  { id: 'regras', label: 'Regras', icon: '⚙' },
  { id: 'taxas', label: 'Taxas', icon: '%' },
  { id: 'despesas', label: 'Despesas', icon: '💸' },
  { id: 'relatorios', label: 'Relatórios', icon: '📊' },
  { id: 'pedidos', label: 'Pedidos', icon: '🧾' },
  { id: 'eventos', label: 'Eventos', icon: '⚡' },
  { id: 'notificacoes', label: 'Notificações', icon: '🔔' },
  { id: 'assinatura', label: 'Assinatura', icon: '👑' },
  { id: 'conta', label: 'Minha conta', icon: '👤', dot: true },
  { id: 'avancado', label: 'Avançado', icon: '🛠' },
  { id: 'indique', label: 'Indique e Ganhe 10%', icon: '🎁' },
  { id: 'suporte', label: 'Suporte', icon: '💬' },
  { id: 'novidades', label: 'Novidades', icon: '✨' },
  { id: 'aplicativo', label: 'Aplicativo', icon: '📱' }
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
const SUBTITLES: Record<SectionId, string> = {
  resumo: 'Visão geral do período: quanto entrou, quanto gastou e quanto lucrou.',
  meta: 'Resultado dos anúncios no Facebook e Instagram, por campanha, conjunto e anúncio.',
  tiktok: 'Resultado dos anúncios no TikTok, por campanha, conjunto e anúncio.',
  kwai: 'Resultado dos anúncios no Kwai, por campanha, conjunto e anúncio.',
  utms: 'De onde veio cada venda: compare campanhas e origens pelo código UTM.',
  integracoes: 'Conecte o pixel, o webhook da Wiapy e o gerador de UTMs.',
  regras: 'Ações automáticas quando uma métrica cruza o limite que você definiu.',
  taxas: 'Impostos, taxas do gateway e custo do produto usados no faturamento líquido.',
  despesas: 'Gastos fora dos anúncios — entram no cálculo do lucro.',
  relatorios: 'Evolução dia a dia (ou hora a hora) e metas diárias de faturamento e lucro.',
  pedidos: 'Todas as vendas do período, com origem, valor bruto e valor líquido.',
  eventos: 'O que o pixel e o webhook registraram: funil, eventos e últimos recebimentos.',
  notificacoes: 'Quando avisar sobre vendas e os horários dos relatórios diários.',
  assinatura: 'Uso do seu painel — sem mensalidade.',
  conta: 'Seus dados e como trocar a senha do painel.',
  avancado: 'Painéis extras e informações técnicas deste deploy.',
  google: 'Resultado dos anúncios no Google.',
  taboola: 'Resultado dos anúncios na Taboola.',
  indique: 'Painel pessoal, sem programa de indicação.',
  suporte: 'Ajuda do seu painel.',
  novidades: 'O que mudou no Venda Ativa.',
  aplicativo: 'Acesse pelo celular.'
};

const shiftISO = (days: number) => {
  const d = new Date(Date.now() + days * 86400000);
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
};

const PRESETS: Array<{ id: string; label: string; from: () => string; to: () => string }> = [
  { id: 'hoje', label: 'Hoje', from: () => todayISO(), to: () => todayISO() },
  { id: 'ontem', label: 'Ontem', from: () => shiftISO(-1), to: () => shiftISO(-1) },
  { id: '7d', label: '7 dias', from: () => shiftISO(-6), to: () => todayISO() },
  { id: '14d', label: '14 dias', from: () => shiftISO(-13), to: () => todayISO() },
  { id: '30d', label: '30 dias', from: () => shiftISO(-29), to: () => todayISO() }
];

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [section, setSection] = useState<SectionId>('resumo');
  const [from, setFrom] = useState(todayISO());
  const [to, setTo] = useState(todayISO());
  const [preset, setPreset] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [hasDemo, setHasDemo] = useState(false);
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

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setPreset(p.id);
    setFrom(p.from());
    setTo(p.to());
  };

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
    if (meta === 'conectado' || meta === 'erro') setSection('integracoes');
  }, [authed]);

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

  // Atualizar: na tela Meta, sincroniza as campanhas com o Gerenciador antes
  // de recarregar; nas demais telas, só recarrega os dados.
  const refresh = async () => {
    if (section === 'meta') {
      setSyncing(true);
      setSyncMsg('');
      try {
        const r = await api.syncMeta();
        setSyncMsg(
          `Meta sincronizado agora: ${r.accounts} conta(s), ${r.campaigns} campanhas, ${r.adsets} conjuntos, ${r.ads} anúncios — ${r.inserted} linhas novas, ${r.updated} atualizadas${r.errors.length ? ` — ${r.errors.length} conta(s) com erro: ${r.errors.join('; ')}` : ''}.`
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
            {item.dot && <span className="nav-dot" />}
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
          <button className="icon-btn" title={hideValues ? 'Mostrar valores' : 'Ocultar valores'} onClick={() => setHideValues(!hideValues)}>{hideValues ? '🙈' : '👁'}</button>
          <button className="icon-btn" title="Tema escuro (padrão)" onClick={() => setToast('Tema escuro azul-marinho é o padrão do painel.')}>🎨</button>
          <button className="icon-btn" title="Editar dashboard" onClick={() => { setSection('resumo'); setEditSignal((n) => n + 1); }}>✏️</button>
          <span className="muted topbar-lang">PT-BR</span>
          <button className="user-chip" onClick={() => setSection('conta')} title={me?.email ?? 'Minha conta'}>
            <span className="user-avatar">{(me?.name?.trim()?.[0] || 'M').toUpperCase()}</span>
            <span className="user-chip-name">{me?.name || 'Marcos'}<br /><small className="muted">Usuário</small></span>
          </button>
        </div>
        {toast && <div className="toast" onClick={() => setToast('')}>{toast}</div>}

        {syncMsg && (
          <p className="muted" style={{ margin: '12px 24px 0' }}>
            {syncMsg}
          </p>
        )}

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

        {section === 'resumo' && <Resumo from={from} to={to} refreshKey={refreshKey} editSignal={editSignal} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} onRefresh={refresh} />}
        {section === 'meta' && <Plataforma platform="meta" from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} onRefresh={refresh} />}
        {section === 'google' && <Plataforma platform="google" from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'taboola' && <Plataforma platform="taboola" from={from} to={to} refreshKey={refreshKey} onPeriod={(f,t)=>{setFrom(f);setTo(t);}} />}
        {section === 'tiktok' && <Plataforma platform="tiktok" from={from} to={to} refreshKey={refreshKey} />}
        {section === 'indique' && <div className="empty-box">Painel pessoal do Marcos — sem programa de indicação. Nada para indicar aqui.</div>}
        {section === 'suporte' && <div className="empty-box">Suporte: fale com o Cérebro neste chat. Integrações em Integrações; regras em Regras; dados em Pedidos/Eventos.</div>}
        {section === 'novidades' && <div className="card"><div className="card-body"><h3>Novidades</h3><p>17/12/2026 — Painel no padrão UTMify: menu lateral recolhível, Resumo com filtros e dashboard editável, Meta com colunas personalizáveis, sincronização a cada 20 min, pausar/orçamento reais na Meta.</p></div></div>}
        {section === 'aplicativo' && <div className="empty-box">Sem aplicativo de loja: abra https://venda-ativa-standalone.vercel.app/ no navegador do celular e adicione à tela inicial.</div>}
        {section === 'kwai' && <Plataforma platform="kwai" from={from} to={to} refreshKey={refreshKey} />}
        {section === 'utms' && <Utms from={from} to={to} refreshKey={refreshKey} />}
        {section === 'integracoes' && <Integracoes />}
        {section === 'regras' && <Regras />}
        {section === 'taxas' && <Taxas />}
        {section === 'despesas' && <Despesas from={from} to={to} refreshKey={refreshKey} />}
        {section === 'relatorios' && <Relatorios from={from} to={to} refreshKey={refreshKey} />}
        {section === 'pedidos' && <Pedidos from={from} to={to} refreshKey={refreshKey} />}
        {section === 'eventos' && <Eventos from={from} to={to} refreshKey={refreshKey} />}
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
  const [demo, setDemo] = useState(false);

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

  const seedDemo = async () => {
    setBusy(true);
    try {
      await api.login(email, password);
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
          <span className="brand-text">
            <span className="brand-name">Venda Ativa</span>
            <span className="brand-sub">Meta · TikTok · Kwai</span>
          </span>
        </div>
        <h1>Entrar no painel</h1>
        <p className="muted">Rastreador próprio de vendas — Meta, TikTok e Kwai.</p>
        {error && <ErrorBox message={error} />}
        {demo && <p className="muted">Dados de demonstração semeados.</p>}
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
        <p className="muted" style={{ marginTop: 14 }}>
          Primeira vez aqui? Entre com seu e-mail e senha e use o botão abaixo para ver o painel
          com dados de exemplo (marcados como DEMONSTRAÇÃO, apagáveis com um clique).
        </p>
        <Btn variant="ghost" type="button" disabled={busy || !email || !password} onClick={seedDemo}>
          Entrar e semear dados de demonstração
        </Btn>
      </form>
    </div>
  );
}

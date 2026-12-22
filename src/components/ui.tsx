// Componentes base do painel.
import { useState, type ReactNode } from 'react';

export function Card({ title, subtitle, children, actions }: { title?: string; subtitle?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <header className="card-head">
          <div>
            {title && <h3>{title}</h3>}
            {subtitle && <p className="muted">{subtitle}</p>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

export function InfoTip({ tip }: { tip: string }) {
  return (
    <span className="info-tip" tabIndex={0} aria-label={tip}>
      ⓘ
      <span className="info-tip-bubble">{tip}</span>
    </span>
  );
}

export function Stat({ label, value, sub, tone, tip }: { label: string; value: string; sub?: string; tone?: 'good' | 'bad' | 'warn'; tip?: string }) {
  return (
    <div className={`stat ${tone ? 'tone-' + tone : ''}`}>
      <span className="stat-label">
        {label}
        {tip && <InfoTip tip={tip} />}
      </span>
      <strong className="stat-value">{value}</strong>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}

export function Btn({ children, onClick, variant, type, disabled }: { children: ReactNode; onClick?: () => void; variant?: 'primary' | 'ghost' | 'danger'; type?: 'button' | 'submit'; disabled?: boolean }) {
  return (
    <button type={type || 'button'} className={`btn ${variant ? 'btn-' + variant : ''}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Badge({ children, tone }: { children: ReactNode; tone?: 'good' | 'bad' | 'warn' | 'muted' }) {
  return <span className={`badge ${tone ? 'badge-' + tone : ''}`}>{children}</span>;
}

// Interruptor (toggle) — modelo UTMify: liga/desliga uma conta ou campanha.
// Quando `disabled`, é só visual (ex.: status da campanha na tela Meta, que
// não pausa nada na Meta por enquanto).
export function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange?: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label ?? 'Ligado'}
      title={label ?? ''}
      className={`switch ${checked ? 'switch-on' : ''}`}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
    >
      <span className="switch-knob" />
    </button>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty-box">{children}</div>;
}

export function ErrorBox({ message, onClose }: { message: string; onClose?: () => void }) {
  return (
    <div className="error-box" role="alert">
      <span>{message}</span>
      {onClose && (
        <button className="error-close" onClick={onClose} aria-label="Fechar">
          ×
        </button>
      )}
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h3>{title}</h3>
          <button className="modal-close" onClick={onClose} aria-label="Fechar">
            ×
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function useConfirm() {
  const [pending, setPending] = useState<{ message: string; run: () => void } | null>(null);
  const ask = (message: string, run: () => void) => setPending({ message, run });
  const node = pending ? (
    <Modal title="Confirmar" onClose={() => setPending(null)}>
      <p>{pending.message}</p>
      <div className="row-end">
        <Btn variant="ghost" onClick={() => setPending(null)}>
          Cancelar
        </Btn>
        <Btn
          variant="danger"
          onClick={() => {
            const run = pending.run;
            setPending(null);
            run();
          }}
        >
          Confirmar
        </Btn>
      </div>
    </Modal>
  ) : null;
  return { ask, node };
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: Array<{ id: T; label: string }>; value: T; onChange: (v: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} className={value === t.id ? 'active' : ''} onClick={() => onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export const PERIODS = [
  { id: 'hoje', label: 'Hoje' }, { id: 'ontem', label: 'Ontem' },
  { id: '7d', label: 'Últimos 7 dias' }, { id: '14d', label: 'Últimos 14 dias' },
  { id: '30d', label: 'Últimos 30 dias' }, { id: 'mes', label: 'Este mês' },
  { id: 'mespassado', label: 'Mês passado' }, { id: 'tudo', label: 'Todo o período' },
  { id: 'custom', label: 'Personalizado' }
];
export function periodRange(id: string): [string, string] | null {
  const iso = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const now = new Date(); const today = iso(now);
  const shift = (n: number) => iso(new Date(Date.now() + n * 86400000));
  switch (id) {
    case 'hoje': return [today, today];
    case 'ontem': return [shift(-1), shift(-1)];
    case '7d': return [shift(-6), today];
    case '14d': return [shift(-13), today];
    case '30d': return [shift(-29), today];
    case 'mes': return [iso(new Date(now.getFullYear(), now.getMonth(), 1)), today];
    case 'mespassado': return [iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), iso(new Date(now.getFullYear(), now.getMonth(), 0))];
    case 'tudo': return ['2020-01-01', today];
    default: return null;
  }
}
export function presetForRange(from: string, to: string): string {
  for (const p of PERIODS) {
    if (p.id === 'custom') continue;
    const r = periodRange(p.id);
    if (r && r[0] === from && r[1] === to) return p.id;
  }
  return 'custom';
}

// Seletor controlado: o rótulo deriva de from/to (estado global do App),
// então trocar de tela nunca mostra "Hoje" com números de outro período.
export function PeriodFilter({ from, to, onPeriod }: { from: string; to: string; onPeriod?: (f: string, t: string) => void }) {
  const [custom, setCustom] = useState(false);
  const derived = presetForRange(from, to);
  const sel = custom || derived === 'custom' ? 'custom' : derived;
  const invalid = sel === 'custom' && from > to;
  return (
    <label className="field period-field"><span className="field-label">Período de Visualização</span>
      <span className="row period-row">
        <select value={sel} onChange={(e) => {
          if (e.target.value === 'custom') { setCustom(true); return; }
          setCustom(false);
          const r = periodRange(e.target.value);
          if (r) onPeriod?.(r[0], r[1]);
        }}>
          {PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        {sel === 'custom' && <>
          <input type="date" value={from} max={to} onChange={(e) => { if (e.target.value && e.target.value <= to) onPeriod?.(e.target.value, to); }} aria-label="De" />
          <input type="date" value={to} min={from} onChange={(e) => { if (e.target.value && e.target.value >= from) onPeriod?.(from, e.target.value); }} aria-label="Até" />
        </>}
      </span>
      {invalid && <span className="field-hint">A data inicial precisa ser anterior à final.</span>}
    </label>
  );
}

export function PageHead({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

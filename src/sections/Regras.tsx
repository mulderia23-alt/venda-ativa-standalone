import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Card, Btn, ErrorBox, Empty, Modal, Field, Badge, Tabs, Toggle, useConfirm } from '../components/ui';

const ACTIONS = [
  { value: 'ativar', label: 'Ativar' },
  { value: 'pausar', label: 'Pausar' },
  { value: 'aumentar_orcamento', label: 'Aumentar orçamento' },
  { value: 'diminuir_orcamento', label: 'Diminuir orçamento' },
  { value: 'definir_orcamento', label: 'Definir orçamento' }
];
const METRICS = [
  { value: 'cpa', label: 'CPA' },
  { value: 'roas', label: 'ROAS' },
  { value: 'lucro', label: 'Lucro' },
  { value: 'vendas', label: 'Vendas' },
  { value: 'gasto', label: 'Gasto' }
];

export default function Regras() {
  const [rules, setRules] = useState<Array<Record<string, any>>>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [plat, setPlat] = useState('meta');
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setLoading(true);
    api
      .rules()
      .then((r) => {
        setRules(r.rules);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  return (
    <div>
      {confirmNode}
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <Card
        title="Regras de automação"
        subtitle="Ações automáticas sobre campanhas, conjuntos ou anúncios quando uma métrica cruza o limite. A execução é registrada e limitada por dia."
        actions={<Btn variant="primary" onClick={() => setShowForm(true)}>Adicionar Regra</Btn>}
      >
        <Tabs tabs={[{id:'meta',label:'Meta'},{id:'google',label:'Google'},{id:'kwai',label:'Kwai'},{id:'tiktok',label:'TikTok'},{id:'taboola',label:'Taboola'}]} value={plat} onChange={setPlat} />
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : rules.filter(r=>(r.platform||'meta')===plat).length === 0 ? (
          <Empty>
            Nenhuma regra. Exemplo: pausar campanhas com CPA acima de R$ 25 nos últimos 7 dias, ou aumentar
            o orçamento de campanhas com ROAS acima de 2.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Nome</th><th>Produto</th><th>Alvo</th><th>Ação</th><th>Condição</th><th>Período</th><th>Ativa</th><th></th></tr>
              </thead>
              <tbody>
                {rules.filter(r=>(r.platform||'meta')===plat).map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}</td>
                    <td>{r.product || '—'}</td>
                    <td>{r.targetType}</td>
                    <td>{ACTIONS.find((a) => a.value === r.action)?.label ?? r.action}</td>
                    <td>
                      {r.metric} {r.operator} {r.threshold}
                    </td>
                    <td>{r.periodDays} dias</td>
                    <td><Toggle checked={!!r.active} label={r.active?'Ativa':'Inativa'} onChange={async(v)=>{ await api.saveRule({...r,active:v}); load(); }} /></td>
                    <td>
                      <Btn
                        variant="ghost"
                        onClick={() => ask(`Excluir a regra "${r.name}"?`, async () => { await api.deleteRule(r.id); load(); })}
                      >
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
      {showForm && <RuleForm onClose={() => setShowForm(false)} onSaved={() => { setShowForm(false); load(); }} />}
    </div>
  );
}

function RuleForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: '',
    product: '',
    platform: 'meta',
    targetType: 'campaign',
    nameFilter: '',
    action: 'pausar',
    actionValueCents: '',
    metric: 'cpa',
    operator: '>',
    threshold: '',
    periodDays: '7',
    frequencyMinutes: '15',
    dailyLimit: '10'
  });
  const [error, setError] = useState('');
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const save = async () => {
    try {
      await api.saveRule({
        ...form,
        actionValueCents: form.actionValueCents ? Math.round(Number(form.actionValueCents.replace(',', '.')) * 100) : 0,
        threshold: Number(form.threshold.replace(',', '.')) || 0,
        periodDays: Number(form.periodDays) || 7,
        frequencyMinutes: Number(form.frequencyMinutes) || 15,
        dailyLimit: Number(form.dailyLimit) || 10
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const needsValue = ['aumentar_orcamento', 'diminuir_orcamento', 'definir_orcamento'].includes(form.action);
  return (
    <Modal title="Criar regra de automação" onClose={onClose}>
      {error && <ErrorBox message={error} />}
      <div className="form-grid">
        <Field label="Nome"><input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Ex.: Pausar CPA alto" /></Field>
        <Field label="Produto (opcional)"><input value={form.product} onChange={(e) => set('product', e.target.value)} /></Field>
        <Field label="Plataforma">
          <select value={form.platform} onChange={(e) => set('platform', e.target.value)}>
            <option value="meta">Meta</option>
            <option value="tiktok">TikTok</option>
            <option value="kwai">Kwai</option>
          </select>
        </Field>
        <Field label="Aplicar em">
          <select value={form.targetType} onChange={(e) => set('targetType', e.target.value)}>
            <option value="campaign">Campanhas</option>
            <option value="adset">Conjuntos</option>
            <option value="ad">Anúncios</option>
          </select>
        </Field>
        <Field label="Filtro por nome (opcional)"><input value={form.nameFilter} onChange={(e) => set('nameFilter', e.target.value)} placeholder="Ex.: galinheiro" /></Field>
        <Field label="Ação">
          <select value={form.action} onChange={(e) => set('action', e.target.value)}>
            {ACTIONS.map((a) => (
              <option key={a.value} value={a.value}>{a.label}</option>
            ))}
          </select>
        </Field>
        {needsValue && (
          <Field label="Valor do orçamento (R$)"><input inputMode="decimal" value={form.actionValueCents} onChange={(e) => set('actionValueCents', e.target.value)} placeholder="0,00" /></Field>
        )}
        <Field label="Métrica">
          <select value={form.metric} onChange={(e) => set('metric', e.target.value)}>
            {METRICS.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </Field>
        <Field label="Operador">
          <select value={form.operator} onChange={(e) => set('operator', e.target.value)}>
            <option value=">">&gt;</option>
            <option value="<">&lt;</option>
            <option value=">=">&gt;=</option>
            <option value="<=">&lt;=</option>
            <option value="=">=</option>
          </select>
        </Field>
        <Field label="Limite"><input inputMode="decimal" value={form.threshold} onChange={(e) => set('threshold', e.target.value)} placeholder="Ex.: 25 (CPA em R$)" /></Field>
        <Field label="Período de cálculo (dias)"><input inputMode="numeric" value={form.periodDays} onChange={(e) => set('periodDays', e.target.value)} /></Field>
        <Field label="Verificar a cada (min)"><input inputMode="numeric" value={form.frequencyMinutes} onChange={(e) => set('frequencyMinutes', e.target.value)} /></Field>
        <Field label="Limite de execuções/dia"><input inputMode="numeric" value={form.dailyLimit} onChange={(e) => set('dailyLimit', e.target.value)} /></Field>
      </div>
      <p className="muted">
        A aplicação automática em contas reais de anúncio depende da conexão com a API da plataforma
        (Meta/TikTok/Kwai) — por enquanto, use a ação em massa nas telas de plataforma para aplicar
        manualmente o que a regra indicar.
      </p>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" onClick={save}>Salvar regra</Btn>
      </div>
    </Modal>
  );
}

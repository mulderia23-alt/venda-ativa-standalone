import { useEffect, useState } from 'react';
import { api, type PlatformRow } from '../lib/api';
import { fmtBRL, fmtDateTime, fmtInt, fmtPct, fmtRatio, todayISO } from '../lib/format';
import { Card, Btn, ErrorBox, Empty, Modal, Field, Tabs, useConfirm, Badge } from '../components/ui';

const LEVELS = [
  { id: 'account', label: 'Contas' },
  { id: 'campaign', label: 'Campanhas' },
  { id: 'adset', label: 'Conjuntos' },
  { id: 'ad', label: 'Anúncios' }
] as const;
type Level = (typeof LEVELS)[number]['id'];

const PLATFORM_LABEL: Record<string, string> = { meta: 'Meta', tiktok: 'TikTok', kwai: 'Kwai' };

export default function Plataforma({ platform, from, to, refreshKey }: { platform: string; from: string; to: string; refreshKey: number }) {
  const [level, setLevel] = useState<Level>('campaign');
  const [rows, setRows] = useState<PlatformRow[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [showSpend, setShowSpend] = useState(false);
  const [bulkValue, setBulkValue] = useState('');
  const [lastSync, setLastSync] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setLoading(true);
    api
      .platform(platform, level, from, to)
      .then((r) => {
        setRows(r.rows);
        setSelected(new Set());
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };

  useEffect(load, [platform, level, from, to, refreshKey]);

  // Última sincronização com o Gerenciador (só Meta tem conexão com a API).
  useEffect(() => {
    if (platform !== 'meta') {
      setLastSync(null);
      return;
    }
    api
      .metaConnection()
      .then((r) => setLastSync(r.connection?.lastSyncAt ?? null))
      .catch(() => undefined);
  }, [platform, refreshKey]);

  const toggle = (id: number) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const bulk = async (action: string) => {
    const ids = [...selected];
    if (ids.length === 0) return;
    const valueCents = bulkValue ? Math.round(Number(bulkValue.replace(',', '.')) * 100) : 0;
    try {
      await api.bulkPlatform(ids, action, valueCents);
      setBulkValue('');
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const removeSelected = () => {
    ask(`Excluir ${selected.size} linha(s) de métrica?`, async () => {
      try {
        await api.deletePlatformRows([...selected]);
        load();
      } catch (e) {
        setError((e as Error).message);
      }
    });
  };

  return (
    <div>
      {confirmNode}
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <Card
        title={PLATFORM_LABEL[platform] ?? platform}
        subtitle="Linhas ordenadas por lucro. O gasto é somado por nível — sem dupla contagem."
        actions={
          <div className="row">
            <Btn variant="primary" onClick={() => setShowSpend(true)}>
              + Gasto manual
            </Btn>
          </div>
        }
      >
        <Tabs tabs={LEVELS.map((l) => ({ id: l.id, label: l.label }))} value={level} onChange={(v) => setLevel(v as Level)} />
        {platform === 'meta' && (
          <p className="muted" style={{ marginTop: 8 }}>
            {lastSync
              ? `Última sincronização com o Gerenciador: ${fmtDateTime(lastSync)}`
              : 'Nunca sincronizado — conecte o Meta Ads em Integrações para trazer as campanhas do gerenciador.'}
          </p>
        )}
        {selected.size > 0 && (
          <div className="row" style={{ marginBottom: 12 }}>
            <span className="muted">{selected.size} selecionada(s)</span>
            <Btn onClick={() => bulk('ativar')}>Ativar</Btn>
            <Btn onClick={() => bulk('pausar')}>Pausar</Btn>
            <input
              style={{ width: 130 }}
              placeholder="Valor R$ (orçamento)"
              value={bulkValue}
              onChange={(e) => setBulkValue(e.target.value)}
            />
            <Btn onClick={() => bulk('aumentar_orcamento')}>+ Orçamento</Btn>
            <Btn onClick={() => bulk('diminuir_orcamento')}>− Orçamento</Btn>
            <Btn onClick={() => bulk('definir_orcamento')}>Definir orçamento</Btn>
            <Btn variant="danger" onClick={removeSelected}>
              Excluir
            </Btn>
          </div>
        )}
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : rows.length === 0 ? (
          <Empty>Nenhuma linha neste nível/período. Cadastre um gasto manual ou importe vendas com UTMs.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>
                    <input type="checkbox" checked={selected.size === rows.length && rows.length > 0} onChange={() => setSelected(selected.size === rows.length ? new Set() : new Set(rows.map((r) => r.id)))} />
                  </th>
                  <th>Nome</th>
                  <th>Status</th>
                  <th className="num" title="Quanto você gastou com anúncios">Gasto</th>
                  <th className="num" title="Vendas com pagamento confirmado">Vendas</th>
                  <th className="num" title="Total das vendas aprovadas, já descontada a taxa do gateway">Faturamento</th>
                  <th className="num" title="Lucro = Faturamento Líquido − Gastos − Despesas">Lucro</th>
                  <th className="num" title="Quantos reais voltam por R$ 1 investido. ROAS = Faturamento Bruto / Gastos">ROAS</th>
                  <th className="num" title="Retorno sobre o investimento. ROI = Faturamento Líquido / Gastos">ROI</th>
                  <th className="num" title="Custo médio por venda. CPA = Gastos / Vendas aprovadas">CPA</th>
                  <th className="num" title="Custo médio por clique. CPC = Gastos / Cliques">CPC</th>
                  <th className="num" title="Taxa de cliques. CTR = Cliques / Impressões">CTR</th>
                  <th className="num" title="Custo por mil impressões">CPM</th>
                  <th className="num" title="Quantas vezes o anúncio foi exibido">Impr.</th>
                  <th className="num" title="Quantos cliques o anúncio recebeu">Cliques</th>
                  <th className="num" title="Quantas pessoas iniciaram o checkout">IC</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                    </td>
                    <td>{r.name}</td>
                    <td>
                      <Badge tone={r.status === 'ativo' ? 'good' : 'muted'}>{r.status}</Badge>
                    </td>
                    <td className="num">{fmtBRL(r.spendCents)}</td>
                    <td className="num">{fmtInt(r.salesApproved)}</td>
                    <td className="num">{fmtBRL(r.grossCents)}</td>
                    <td className="num">{fmtBRL(r.profitCents)}</td>
                    <td className="num">{fmtRatio(r.roas)}</td>
                    <td className="num">{fmtPct(r.roiPct)}</td>
                    <td className="num">{fmtBRL(r.cpaCents)}</td>
                    <td className="num">{fmtBRL(r.cpcCents)}</td>
                    <td className="num">{fmtPct(r.ctrPct)}</td>
                    <td className="num">{fmtBRL(r.cpmCents)}</td>
                    <td className="num">{fmtInt(r.impressions)}</td>
                    <td className="num">{fmtInt(r.clicks)}</td>
                    <td className="num">{fmtInt(r.initiateCheckout)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {showSpend && (
        <SpendForm
          platform={platform}
          level={level}
          onClose={() => setShowSpend(false)}
          onSaved={() => {
            setShowSpend(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function SpendForm({ platform, level, onClose, onSaved }: { platform: string; level: Level; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    accountName: '',
    campaignName: '',
    adsetName: '',
    adName: '',
    date: todayISO(),
    spend: '',
    impressions: '',
    clicks: '',
    initiateCheckout: '',
    status: 'ativo'
  });
  const [error, setError] = useState('');
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    try {
      await api.addSpend({
        platform,
        level,
        accountName: form.accountName,
        campaignName: form.campaignName,
        adsetName: form.adsetName,
        adName: form.adName,
        date: form.date,
        spend: Number(form.spend.replace(',', '.')) || 0,
        impressions: Number(form.impressions) || 0,
        clicks: Number(form.clicks) || 0,
        initiateCheckout: Number(form.initiateCheckout) || 0,
        status: form.status
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Modal title="Cadastrar gasto de campanha" onClose={onClose}>
      {error && <ErrorBox message={error} />}
      <div className="form-grid">
        <Field label="Conta"><input value={form.accountName} onChange={(e) => set('accountName', e.target.value)} placeholder="Ex.: Conta Principal" /></Field>
        <Field label="Campanha"><input value={form.campaignName} onChange={(e) => set('campaignName', e.target.value)} placeholder="Ex.: galinheiro" /></Field>
        <Field label="Conjunto"><input value={form.adsetName} onChange={(e) => set('adsetName', e.target.value)} /></Field>
        <Field label="Anúncio"><input value={form.adName} onChange={(e) => set('adName', e.target.value)} /></Field>
        <Field label="Data"><input type="date" value={form.date} onChange={(e) => set('date', e.target.value)} /></Field>
        <Field label="Gasto (R$)"><input inputMode="decimal" value={form.spend} onChange={(e) => set('spend', e.target.value)} placeholder="0,00" /></Field>
        <Field label="Impressões"><input inputMode="numeric" value={form.impressions} onChange={(e) => set('impressions', e.target.value)} /></Field>
        <Field label="Cliques"><input inputMode="numeric" value={form.clicks} onChange={(e) => set('clicks', e.target.value)} /></Field>
        <Field label="Inícios de checkout"><input inputMode="numeric" value={form.initiateCheckout} onChange={(e) => set('initiateCheckout', e.target.value)} /></Field>
        <Field label="Status">
          <select value={form.status} onChange={(e) => set('status', e.target.value)}>
            <option value="ativo">Ativo</option>
            <option value="pausado">Pausado</option>
          </select>
        </Field>
      </div>
      <p className="muted">O nome da campanha deve ser igual à utm_campaign dos pedidos para cruzar vendas com gasto.</p>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" onClick={save}>Salvar gasto</Btn>
      </div>
    </Modal>
  );
}

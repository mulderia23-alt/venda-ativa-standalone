import { useEffect, useState } from 'react';
import { api, type Order } from '../lib/api';
import { fmtBRL, fmtDate, fmtDateTime, STATUS_LABEL, PAYMENT_LABEL, todayISO, toCSV, downloadText } from '../lib/format';
import { Card, Btn, ErrorBox, Empty, Modal, Field, Badge, useConfirm } from '../components/ui';

export default function Pedidos({ from, to, refreshKey }: { from: string; to: string; refreshKey: number }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [product, setProduct] = useState('');
  const [q, setQ] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  const load = () => {
    setLoading(true);
    const extra = `${status ? `&status=${status}` : ''}${product ? `&product=${encodeURIComponent(product)}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
    api
      .orders(from, to, extra)
      .then((r) => {
        setOrders(r.orders);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };

  useEffect(load, [from, to, status, product, q, refreshKey]);

  const remove = (o: Order) => {
    ask(`Excluir o pedido #${o.id} (${o.product}, ${fmtBRL(o.amountCents)})?`, async () => {
      try {
        await api.deleteOrder(o.id);
        load();
      } catch (e) {
        setError((e as Error).message);
      }
    });
  };

  const exportCsv = () => {
    const rows = orders.map((o) => ({
      data: fmtDate(o.date),
      status: o.status,
      produto: o.product,
      pagamento: o.paymentType,
      valor: (o.amountCents / 100).toFixed(2).replace('.', ','),
      email: o.email,
      utm_source: o.utmSource,
      utm_medium: o.utmMedium,
      utm_campaign: o.utmCampaign,
      utm_content: o.utmContent,
      utm_term: o.utmTerm,
      src: o.src,
      bruto: (o.grossCents / 100).toFixed(2).replace('.', ','),
      liquido: (o.netCents / 100).toFixed(2).replace('.', ',')
    }));
    downloadText(
      `pedidos-${from}-a-${to}.csv`,
      toCSV(rows, ['data', 'status', 'produto', 'pagamento', 'valor', 'email', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'src', 'bruto', 'liquido'])
    );
  };

  return (
    <div>
      {confirmNode}
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <Card
        title="Pedidos"
        subtitle="Vendas do período, com faturamento bruto e líquido calculados por pedido."
        actions={
          <div className="row">
            <Btn onClick={exportCsv}>Exportar CSV</Btn>
            <Btn onClick={() => setShowImport(true)}>Importar CSV</Btn>
            <Btn variant="primary" onClick={() => setShowForm(true)}>
              + Pedido manual
            </Btn>
          </div>
        }
      >
        <div className="filters">
          <label className="field"><span className="field-label">Status</span><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Qualquer</option><option value="aprovada">Aprovada</option><option value="pendente">Pendente</option><option value="reembolsada">Reembolsada</option><option value="chargeback">Chargeback</option></select></label>
          <label className="field"><span className="field-label">Produto</span><input placeholder="Qualquer" value={product} onChange={(e) => setProduct(e.target.value)} /></label>
          <label className="field"><span className="field-label">Buscar</span><input placeholder="E-mail, cliente ou UTM" value={q} onChange={(e) => setQ(e.target.value)} /></label>
          <select style={{ display: "none" }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todos os status</option>
            <option value="aprovada">Aprovada</option>
            <option value="pendente">Pendente</option>
            <option value="reembolsada">Reembolsada</option>
            <option value="chargeback">Chargeback</option>
          </select>
        </div>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : orders.length === 0 ? (
          <Empty>Nenhum pedido no período. Vendas da Wiapy entram sozinhas pelo webhook; ou cadastre manualmente / importe o CSV.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>DATA</th><th>STATUS</th><th>PRODUTO</th><th className="num">FAT. BRUTO</th><th className="num">FAT. LÍQUIDO</th><th>TIPO</th><th>E-MAIL</th><th>UTM_SOURCE</th><th>UTM_MEDIUM</th><th>UTM_CAMPAIGN</th><th>UTM_CONTENT</th><th>UTM_TERM</th><th>SRC</th><th>SCK</th><th></th></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td title={fmtDateTime(o.date)}>{fmtDate(o.date)}</td>
                    <td><Badge tone={o.status === 'aprovada' ? 'good' : o.status === 'pendente' ? 'warn' : 'bad'}>{STATUS_LABEL[o.status] ?? o.status}</Badge></td>
                    <td>{o.product}{o.isDemo && <Badge tone="warn"> DEMO</Badge>}</td>
                    <td className="num">{fmtBRL(o.grossCents)}</td><td className="num">{fmtBRL(o.netCents)}</td>
                    <td>{PAYMENT_LABEL[o.paymentType] ?? o.paymentType}</td><td>{o.email || o.customerName || '—'}</td>
                    <td>{o.utmSource || '—'}</td><td>{o.utmMedium || '—'}</td><td>{o.utmCampaign || '—'}</td>
                    <td>{o.utmContent || '—'}</td><td>{o.utmTerm || '—'}</td><td>{o.src || '—'}</td><td>{(o as unknown as {sck?:string}).sck || '—'}</td>
                    <td><Btn variant="ghost" onClick={() => remove(o)}>Excluir</Btn></td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={3}><strong>Totais ({orders.length})</strong></td><td className="num"><strong>{fmtBRL(orders.reduce((a,o)=>a+o.grossCents,0))}</strong></td><td className="num"><strong>{fmtBRL(orders.reduce((a,o)=>a+o.netCents,0))}</strong></td><td colSpan={10}></td></tr></tfoot>
            </table>
          </div>
        )}
      </Card>

      {showForm && (
        <OrderForm
          onClose={() => setShowForm(false)}
          onSaved={() => {
            setShowForm(false);
            load();
          }}
        />
      )}
      {showImport && (
        <ImportForm
          onClose={() => setShowImport(false)}
          onSaved={() => {
            setShowImport(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function OrderForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    product: '60 Projetos Galinheiro e Viveiro',
    status: 'aprovada',
    paymentType: 'pix',
    amount: '27',
    date: todayISO(),
    email: '',
    customerName: '',
    utmSource: 'facebook',
    utmMedium: 'cpc',
    utmCampaign: 'galinheiro',
    utmContent: '',
    utmTerm: '',
    src: ''
  });
  const [error, setError] = useState('');
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const save = async () => {
    try {
      await api.addOrder({
        product: form.product,
        status: form.status,
        paymentType: form.paymentType,
        amount: Number(form.amount.replace(',', '.')),
        date: form.date,
        email: form.email,
        customerName: form.customerName,
        utmSource: form.utmSource,
        utmMedium: form.utmMedium,
        utmCampaign: form.utmCampaign,
        utmContent: form.utmContent,
        utmTerm: form.utmTerm,
        src: form.src
      });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title="Cadastrar pedido manualmente" onClose={onClose}>
      {error && <ErrorBox message={error} />}
      <div className="form-grid">
        <Field label="Produto"><input value={form.product} onChange={(e) => set('product', e.target.value)} /></Field>
        <Field label="Status">
          <select value={form.status} onChange={(e) => set('status', e.target.value)}>
            <option value="aprovada">Aprovada</option>
            <option value="pendente">Pendente</option>
            <option value="reembolsada">Reembolsada</option>
            <option value="chargeback">Chargeback</option>
          </select>
        </Field>
        <Field label="Pagamento">
          <select value={form.paymentType} onChange={(e) => set('paymentType', e.target.value)}>
            <option value="pix">Pix</option>
            <option value="cartao">Cartão</option>
            <option value="boleto">Boleto</option>
          </select>
        </Field>
        <Field label="Valor (R$)"><input inputMode="decimal" value={form.amount} onChange={(e) => set('amount', e.target.value)} /></Field>
        <Field label="Data"><input type="date" value={form.date} onChange={(e) => set('date', e.target.value)} /></Field>
        <Field label="E-mail"><input value={form.email} onChange={(e) => set('email', e.target.value)} /></Field>
        <Field label="Nome do cliente"><input value={form.customerName} onChange={(e) => set('customerName', e.target.value)} /></Field>
        <Field label="utm_source"><input value={form.utmSource} onChange={(e) => set('utmSource', e.target.value)} /></Field>
        <Field label="utm_medium"><input value={form.utmMedium} onChange={(e) => set('utmMedium', e.target.value)} /></Field>
        <Field label="utm_campaign"><input value={form.utmCampaign} onChange={(e) => set('utmCampaign', e.target.value)} /></Field>
        <Field label="utm_content"><input value={form.utmContent} onChange={(e) => set('utmContent', e.target.value)} /></Field>
        <Field label="utm_term"><input value={form.utmTerm} onChange={(e) => set('utmTerm', e.target.value)} /></Field>
        <Field label="src"><input value={form.src} onChange={(e) => set('src', e.target.value)} /></Field>
      </div>
      <p className="muted">Vendas aprovadas cadastradas aqui também enviam o Purchase à Meta (Conversions API), se houver token configurado.</p>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Cancelar</Btn>
        <Btn variant="primary" onClick={save}>Salvar pedido</Btn>
      </div>
    </Modal>
  );
}

function ImportForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [csv, setCsv] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const run = async () => {
    try {
      const r = await api.importOrders(csv);
      setResult(`${r.imported} pedido(s) importado(s), ${r.skipped} ignorado(s) (duplicado ou inválido).`);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Modal title="Importar pedidos (CSV)" onClose={onClose}>
      {error && <ErrorBox message={error} />}
      {result && <p className="muted">{result}</p>}
      <Field
        label="Cole a planilha (CSV com ponto e vírgula)"
        hint="Cabeçalho: data;status;produto;pagamento;valor;email;utm_source;utm_medium;utm_campaign;utm_content;utm_term;src;sck — valor em R$ (ex.: 27,00). Pedidos duplicados (mesma data + e-mail + produto + valor) são ignorados."
      >
        <textarea rows={10} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'data;status;produto;pagamento;valor;email;utm_source;utm_medium;utm_campaign;utm_content;utm_term;src;sck\n2026-12-08;aprovada;60 Projetos Galinheiro e Viveiro;pix;27,00;cliente@exemplo.com;facebook;cpc;galinheiro;;;'} />
      </Field>
      <div className="row-end">
        <Btn variant="ghost" onClick={onClose}>Fechar</Btn>
        <Btn variant="primary" onClick={run}>Importar</Btn>
      </div>
    </Modal>
  );
}

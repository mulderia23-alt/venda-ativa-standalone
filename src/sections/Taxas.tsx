import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtBRL } from '../lib/format';
import { Card, Btn, ErrorBox, Empty } from '../components/ui';

export default function Taxas() {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.taxes>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [salesTax, setSalesTax] = useState('6');
  const [adSpendTax, setAdSpendTax] = useState('0');
  const [extraTax, setExtraTax] = useState('0');
  const [fees, setFees] = useState<Array<{ paymentType: string; pct: number }>>([]);
  const [costs, setCosts] = useState<Array<{ product: string; costCents: number }>>([]);
  const [newProduct, setNewProduct] = useState('');
  const [newCost, setNewCost] = useState('');
  const [saved, setSaved] = useState('');

  const load = () => {
    setLoading(true);
    api
      .taxes()
      .then((r) => {
        setData(r);
        setSalesTax(String(r.tax.salesTaxPct));
        setAdSpendTax(String(r.tax.adSpendTaxPct));
        setExtraTax(String(r.tax.extraTaxPct));
        setFees(r.paymentFees);
        setCosts(r.productCosts);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const save = async () => {
    try {
      await api.saveTaxes({
        tax: {
          salesTaxPct: Number(salesTax.replace(',', '.')) || 0,
          adSpendTaxPct: Number(adSpendTax.replace(',', '.')) || 0,
          extraTaxPct: Number(extraTax.replace(',', '.')) || 0
        },
        paymentFees: fees,
        productCosts: costs
      });
      setSaved('Taxas salvas.');
      setTimeout(() => setSaved(''), 3000);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (loading) return <p className="muted">Carregando…</p>;
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Empty>Sem dados.</Empty>;

  return (
    <div>
      <Card
        title="Taxas e custos"
        subtitle="Impostos e taxas entram no cálculo do faturamento líquido: Líq = Bruto − Taxas − Impostos − Custo do produto."
        actions={<Btn variant="primary" onClick={save}>Salvar tudo</Btn>}
      >
        {saved && <p className="muted">{saved}</p>}
        <div className="form-grid">
          <label className="field">
            <span className="field-label">Imposto sobre vendas (%)</span>
            <input inputMode="decimal" value={salesTax} onChange={(e) => setSalesTax(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Imposto sobre gasto com anúncios (%)</span>
            <input inputMode="decimal" value={adSpendTax} onChange={(e) => setAdSpendTax(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Taxa extra (%)</span>
            <input inputMode="decimal" value={extraTax} onChange={(e) => setExtraTax(e.target.value)} />
          </label>
        </div>

        <h4>Taxa por forma de pagamento (% sobre o faturamento)</h4>
        <div className="form-grid">
          {fees.map((f, i) => (
            <label className="field" key={f.paymentType}>
              <span className="field-label">{f.paymentType === 'pix' ? 'Pix' : f.paymentType === 'cartao' ? 'Cartão' : 'Boleto'} (%)</span>
              <input
                inputMode="decimal"
                value={String(f.pct)}
                onChange={(e) => {
                  const next = [...fees];
                  next[i] = { ...f, pct: Number(e.target.value.replace(',', '.')) || 0 };
                  setFees(next);
                }}
              />
            </label>
          ))}
        </div>

        <h4>Custo por produto</h4>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Produto</th><th className="num">Custo</th><th></th></tr>
            </thead>
            <tbody>
              {costs.map((c, i) => (
                <tr key={c.product}>
                  <td>{c.product}</td>
                  <td className="num">
                    <input
                      style={{ width: 130, textAlign: 'right' }}
                      inputMode="decimal"
                      value={(c.costCents / 100).toFixed(2).replace('.', ',')}
                      onChange={(e) => {
                        const next = [...costs];
                        next[i] = { ...c, costCents: Math.round(Number(e.target.value.replace(',', '.')) * 100) || 0 };
                        setCosts(next);
                      }}
                    />
                  </td>
                  <td>
                    <Btn variant="ghost" onClick={() => setCosts(costs.filter((_, j) => j !== i))}>Remover</Btn>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          <input style={{ width: 320 }} placeholder="Nome do produto" value={newProduct} onChange={(e) => setNewProduct(e.target.value)} />
          <input style={{ width: 130 }} placeholder="Custo R$" value={newCost} onChange={(e) => setNewCost(e.target.value)} />
          <Btn
            onClick={() => {
              if (!newProduct) return;
              setCosts([...costs, { product: newProduct, costCents: Math.round(Number(newCost.replace(',', '.')) * 100) || 0 }]);
              setNewProduct('');
              setNewCost('');
            }}
          >
            Adicionar produto
          </Btn>
        </div>
        <p className="muted" style={{ marginTop: 12 }}>
          Exemplo: produto de {fmtBRL(2700)} com custo de {fmtBRL(300)} tem líquido reduzido em {fmtBRL(300)} por venda.
        </p>
      </Card>
    </div>
  );
}

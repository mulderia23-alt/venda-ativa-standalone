import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { fmtBRL, fmtInt, fmtRatio, toCSV, downloadText } from '../lib/format';
import { Card, Btn, ErrorBox, Empty } from '../components/ui';

const GROUP_OPTIONS = [
  { value: 'utm_campaign', label: 'Campanha (utm_campaign)' },
  { value: 'utm_medium', label: 'Meio (utm_medium)' },
  { value: 'utm_content', label: 'Conteúdo (utm_content)' },
  { value: 'utm_source', label: 'Fonte (utm_source)' },
  { value: 'utm_term', label: 'Termo (utm_term)' },
  { value: 'src', label: 'src' },
  { value: 'sck', label: 'sck' }
];

export default function Utms({ from, to, refreshKey }: { from: string; to: string; refreshKey: number }) {
  const [groupBy, setGroupBy] = useState('utm_campaign');
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.utms>>['rows']>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [q,setQ]=useState(''); const [fonte,setFonte]=useState('');

  useEffect(() => {
    setLoading(true);
    api
      .utms(groupBy, from, to)
      .then((r) => {
        setRows(r.rows);
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [groupBy, from, to, refreshKey]);

  const exportCsv = () => {
    downloadText(
      `utms-${groupBy}-${from}-a-${to}.csv`,
      toCSV(
        rows.map((r) => ({
          [groupBy]: r.name,
          vendas: r.sales,
          gasto: (r.spendCents / 100).toFixed(2).replace('.', ','),
          bruto: (r.grossCents / 100).toFixed(2).replace('.', ','),
          liquido: (r.netCents / 100).toFixed(2).replace('.', ','),
          lucro: (r.profitCents / 100).toFixed(2).replace('.', ','),
          roas: r.roas == null ? '' : r.roas.toFixed(2).replace('.', ','),
          cpa: r.cpaCents == null ? '' : (r.cpaCents / 100).toFixed(2).replace('.', ','),
          cliques: r.clicks
        })),
        [groupBy, 'vendas', 'gasto', 'bruto', 'liquido', 'lucro', 'roas', 'cpa', 'cliques']
      )
    );
  };

  return (
    <Card
      title="UTMs"
      subtitle="Gasto e cliques do tráfego cruzados com vendas e faturamento dos pedidos, agrupados pelo campo escolhido."
      actions={<Btn onClick={exportCsv}>Exportar CSV</Btn>}
    >
      {error && <ErrorBox message={error} onClose={() => setError('')} />}
      <div className="filters">
        <label className="field" style={{ margin: 0 }}>
          <span className="field-label">Agrupar por</span>
          <select style={{ width: 260 }} value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
            {GROUP_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field"><span className="field-label">Produto / Fonte (filtrar linhas)</span><input placeholder="Qualquer" value={q} onChange={e=>setQ(e.target.value)} /></label>
        <label className="field"><span className="field-label">Plataforma</span><select value={fonte} onChange={e=>setFonte(e.target.value)}><option value="">Qualquer</option><option value="meta">Meta</option><option value="google">Google</option><option value="kwai">Kwai</option><option value="tiktok">TikTok</option><option value="taboola">Taboola</option></select></label>
      </div>
      {loading ? (
        <p className="muted">Carregando…</p>
      ) : rows.length === 0 ? (
        <Empty>Sem dados de UTM no período. Vendas sem UTM aparecem como “(sem utm)”.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{GROUP_OPTIONS.find((o) => o.value === groupBy)?.label}</th>
                <th className="num">VENDAS</th>
                <th className="num">Gasto</th>
                <th className="num">FAT. BRUTO</th>
                <th className="num">FAT. LÍQUIDO</th>
                <th className="num">Lucro</th>
                <th className="num">ROAS</th>
                <th className="num">CPA</th>
                <th className="num">CLIQUES NO LINK</th>
              </tr>
            </thead>
            <tbody>
              {rows.filter(r=>(!q||r.name.toLowerCase().includes(q.toLowerCase()))&&(!fonte||r.name.toLowerCase().includes(fonte))).map((r) => (
                <tr key={r.name}>
                  <td>{r.name}</td>
                  <td className="num">{fmtInt(r.sales)}</td>
                  <td className="num">{fmtBRL(r.spendCents)}</td>
                  <td className="num">{fmtBRL(r.grossCents)}</td>
                  <td className="num">{fmtBRL(r.netCents)}</td>
                  <td className="num">{fmtBRL(r.profitCents)}</td>
                  <td className="num">{fmtRatio(r.roas)}</td>
                  <td className="num">{fmtBRL(r.cpaCents)}</td>
                  <td className="num">{fmtInt(r.clicks)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

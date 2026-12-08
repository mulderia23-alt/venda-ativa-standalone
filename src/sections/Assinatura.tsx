import { Card, Badge } from '../components/ui';

export default function Assinatura() {
  return (
    <Card title="Assinatura" subtitle="O Venda Ativa é seu — não há mensalidade. Esta tela mostra o uso do seu deploy.">
      <p>
        Plano: <Badge tone="good">Profissional (próprio)</Badge>
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Recurso</th><th>Uso</th><th>Limite</th></tr>
          </thead>
          <tbody>
            <tr><td>Dashboards</td><td>1</td><td>Ilimitado</td></tr>
            <tr><td>Contas de anúncio</td><td>—</td><td>Ilimitado</td></tr>
            <tr><td>Webhooks</td><td>—</td><td>Ilimitado</td></tr>
            <tr><td>Pixels</td><td>—</td><td>Ilimitado</td></tr>
            <tr><td>Pedidos</td><td>—</td><td>Ilimitado</td></tr>
          </tbody>
        </table>
      </div>
      <p className="muted">
        Custos que continuam existindo fora do painel: hospedagem do banco (Neon tem plano gratuito) e o
        plano da Vercel (Hobby gratuito cobre este app). Não há mais custo de rastreador.
      </p>
    </Card>
  );
}

import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Card, Btn, ErrorBox, Empty, Field } from '../components/ui';

export default function Conta() {
  const [profile, setProfile] = useState<{ name: string; email: string; plan: string } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState('');

  useEffect(() => {
    api
      .profile()
      .then((r) => {
        setProfile(r.profile ?? { name: '', email: '', plan: 'Profissional' });
        setError('');
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  const save = async () => {
    if (!profile) return;
    try {
      await api.saveProfile({ name: profile.name, email: profile.email });
      setSaved('Perfil salvo.');
      setTimeout(() => setSaved(''), 3000);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (loading) return <p className="muted">Carregando…</p>;
  if (error) return <ErrorBox message={error} />;
  if (!profile) return <Empty>Sem dados.</Empty>;

  return (
    <Card title="Minha conta" actions={<Btn variant="primary" onClick={save}>Salvar</Btn>}>
      {saved && <p className="muted">{saved}</p>}
      <div className="form-grid">
        <Field label="Nome">
          <input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} />
        </Field>
        <Field label="E-mail">
          <input value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} />
        </Field>
        <Field label="Plano">
          <input value={profile.plan} disabled />
        </Field>
      </div>
      <p className="muted">
        A senha do painel é a variável de ambiente DASHBOARD_PASSWORD no Vercel — troque por lá
        (Project → Settings → Environment Variables) e faça novo deploy.
      </p>
    </Card>
  );
}

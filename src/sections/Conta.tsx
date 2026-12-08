import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Card, Btn, ErrorBox, Empty, Field } from '../components/ui';

export default function Conta() {
  const [profile, setProfile] = useState<{ name: string; email: string; plan: string } | null>(null);
  const [loginEmail, setLoginEmail] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwSaved, setPwSaved] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  useEffect(() => {
    Promise.all([api.profile(), api.me()])
      .then(([p, m]) => {
        setProfile(p.profile ?? { name: '', email: '', plan: 'Profissional' });
        setLoginEmail(m.user?.email ?? '');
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

  const changePassword = async () => {
    setPwError('');
    setPwSaved('');
    setPwBusy(true);
    try {
      await api.changePassword({ currentPassword, newPassword, confirmPassword });
      setPwSaved('Senha alterada. Use a nova senha no próximo login.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setTimeout(() => setPwSaved(''), 5000);
    } catch (e) {
      setPwError((e as Error).message);
    } finally {
      setPwBusy(false);
    }
  };

  if (loading) return <p className="muted">Carregando…</p>;
  if (error) return <ErrorBox message={error} />;
  if (!profile) return <Empty>Não foi possível carregar os dados da conta. Atualize a página ou confira a conexão com o banco.</Empty>;

  return (
    <div>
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
          E-mail de acesso ao painel: <strong>{loginEmail || '—'}</strong>
        </p>
      </Card>

      <Card title="Trocar a senha de acesso">
        {pwError && <ErrorBox message={pwError} onClose={() => setPwError('')} />}
        {pwSaved && <p className="muted">{pwSaved}</p>}
        <div className="form-grid">
          <Field label="Senha atual">
            <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label="Nova senha" hint="Mínimo de 8 caracteres.">
            <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="Confirmar nova senha">
            <input type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" />
          </Field>
        </div>
        <div className="row-end">
          <Btn variant="primary" onClick={changePassword} disabled={pwBusy || !currentPassword || !newPassword || !confirmPassword}>
            {pwBusy ? 'Alterando…' : 'Alterar senha'}
          </Btn>
        </div>
        <p className="muted">
          A senha fica guardada só como hash no banco. A variável DASHBOARD_PASSWORD serviu
          apenas para criar a conta inicial — depois da primeira troca, só a senha nova vale.
        </p>
      </Card>
    </div>
  );
}

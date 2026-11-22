import { useEffect, useState } from 'preact/hooks';
import { api } from '../lib/api.js';
import { me, navigate } from '../store.js';
import { Icon, FormError } from './ui.jsx';

function Brand() {
  return <span class="brand"><span class="brand-mark"><Icon name="board" /></span>Pista</span>;
}

function useSubmit(fn) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const onSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await fn(new FormData(e.currentTarget));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, onSubmit };
}

export function Login() {
  const { error, busy, onSubmit } = useSubmit(async (fd) => {
    const { user } = await api.post('/api/auth/login', { email: fd.get('email'), password: fd.get('password') });
    me.value = user;
    navigate('/', { replace: true });
  });
  return (
    <main class="auth">
      <div class="auth-card">
        <Brand />
        <h1>Inicia sesión</h1>
        <form onSubmit={onSubmit}>
          <label class="field"><span>Correo</span><input id="login-email" class="input" name="email" type="email" autocomplete="username" required autofocus /></label>
          <label class="field"><span>Contraseña</span><input id="login-password" class="input" name="password" type="password" autocomplete="current-password" required /></label>
          <FormError error={error} />
          <button class="btn primary" disabled={busy}>{busy ? 'Entrando…' : 'Entrar'}</button>
        </form>
        <p class="form-note">¿No tienes cuenta? Pide una invitación al administrador del equipo.</p>
      </div>
    </main>
  );
}

export function Setup() {
  const { error, busy, onSubmit } = useSubmit(async (fd) => {
    const { user } = await api.post('/api/setup', { name: fd.get('name'), email: fd.get('email'), password: fd.get('password') });
    me.value = user;
    navigate('/', { replace: true });
  });
  return (
    <main class="auth">
      <div class="auth-card">
        <Brand />
        <h1>Configura Pista</h1>
        <p class="muted">Crea la cuenta de administrador. Luego podrás invitar al resto del equipo.</p>
        <form onSubmit={onSubmit}>
          <label class="field"><span>Nombre</span><input id="setup-name" class="input" name="name" required maxLength={80} autofocus /></label>
          <label class="field"><span>Correo</span><input id="setup-email" class="input" name="email" type="email" autocomplete="username" required /></label>
          <label class="field"><span>Contraseña</span><input id="setup-password" class="input" name="password" type="password" autocomplete="new-password" minLength={8} required /></label>
          <p class="form-note">Mínimo 8 caracteres.</p>
          <FormError error={error} />
          <button class="btn primary" disabled={busy}>{busy ? 'Creando…' : 'Crear cuenta de administrador'}</button>
        </form>
      </div>
    </main>
  );
}

export function AcceptInvite({ token }) {
  const [invite, setInvite] = useState(null);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    api.get(`/api/invitations/${encodeURIComponent(token)}`).then(setInvite, (e) => setLoadError(e.message));
  }, [token]);

  const { error, busy, onSubmit } = useSubmit(async (fd) => {
    const { user } = await api.post(`/api/invitations/${encodeURIComponent(token)}/accept`, {
      name: fd.get('name'), password: fd.get('password'),
    });
    me.value = user;
    navigate('/', { replace: true });
  });

  return (
    <main class="auth">
      <div class="auth-card">
        <Brand />
        <h1>Únete al equipo</h1>
        {loadError && <FormError error={loadError} />}
        {invite && (
          <form onSubmit={onSubmit}>
            <p class="muted">Crea tu cuenta para <b>{invite.email}</b>.</p>
            <label class="field"><span>Tu nombre</span><input id="invite-name" class="input" name="name" required maxLength={80} autofocus /></label>
            <label class="field"><span>Contraseña</span><input id="invite-password" class="input" name="password" type="password" autocomplete="new-password" minLength={8} required /></label>
            <p class="form-note">Mínimo 8 caracteres.</p>
            <FormError error={error} />
            <button class="btn primary" disabled={busy}>{busy ? 'Creando…' : 'Crear mi cuenta'}</button>
          </form>
        )}
      </div>
    </main>
  );
}

import { useEffect, useState } from 'preact/hooks';
import { api } from '../lib/api.js';
import { me, toast } from '../store.js';
import { Avatar, FormError, Icon } from './ui.jsx';

export function Users() {
  const [users, setUsers] = useState([]);
  const [invites, setInvites] = useState([]);
  const [link, setLink] = useState(null);
  const [error, setError] = useState('');

  const load = () => Promise.all([api.get('/api/users'), api.get('/api/invitations')])
    .then(([u, i]) => { setUsers(u); setInvites(i); }, (e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const invite = async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    setError('');
    try {
      const inv = await api.post('/api/invitations', { email: fd.get('email'), role: fd.get('role') });
      setLink({ email: inv.email, url: `${location.origin}/invite/${inv.token}` });
      form.reset();
      load();
    } catch (err) {
      setError(err.message);
    }
  };

  const update = async (u, patch) => {
    try {
      await api.patch(`/api/users/${u.id}`, patch);
      load();
    } catch (err) {
      toast(err.message, { kind: 'error' });
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.url);
      toast('Enlace copiado');
    } catch {
      toast('No se pudo copiar. Selecciona el enlace y cópialo a mano.', { kind: 'warn' });
    }
  };

  return (
    <div class="page"><div class="page-inner">
      <div class="page-head"><h1>Usuarios</h1></div>

      <section class="cfg-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '12px' }}>
        <h2>Invitar a alguien</h2>
        <form onSubmit={invite} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label class="field" style={{ flex: '1 1 240px' }}><span>Correo</span><input id="invite-email" class="input" name="email" type="email" required /></label>
          <label class="field"><span>Rol</span>
            <select id="invite-role" class="select" name="role"><option value="member">Miembro</option><option value="admin">Administrador</option></select>
          </label>
          <button class="btn primary">Crear invitación</button>
        </form>
        <FormError error={error} />
        {link && (
          <div class="invite-link">
            <span>Envía este enlace a <b>{link.email}</b> (vence en 7 días):</span>
            <code data-testid="invite-url">{link.url}</code>
            <button class="btn sm" onClick={copy}><Icon name="copy" />Copiar</button>
          </div>
        )}
        <p class="form-note">Pista no envía correos: comparte el enlace por el medio que uses con tu equipo. Los administradores ven todos los tableros y gestionan usuarios.</p>
      </section>

      {invites.length > 0 && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <h2>Invitaciones pendientes</h2>
          <div class="tbl-wrap"><table>
            <thead><tr><th>Correo</th><th>Rol</th><th>Vence</th><th /></tr></thead>
            <tbody>{invites.map((i) => (
              <tr key={i.id}>
                <td>{i.email}</td><td>{i.role === 'admin' ? 'Administrador' : 'Miembro'}</td>
                <td>{new Date(i.expiresAt).toLocaleDateString('es')}</td>
                <td><button class="btn sm danger" onClick={async () => { await api.del(`/api/invitations/${i.id}`); load(); }}>Anular</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        </section>
      )}

      <section style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <h2>Equipo</h2>
        <div class="tbl-wrap"><table>
          <thead><tr><th>Persona</th><th>Correo</th><th>Rol</th><th>Estado</th></tr></thead>
          <tbody>{users.map((u) => (
            <tr key={u.id}>
              <td><span style={{ display: 'inline-flex', gap: '8px', alignItems: 'center' }}><Avatar user={u} />{u.name}{u.id === me.value.id && <span class="muted">(tú)</span>}</span></td>
              <td>{u.email}</td>
              <td>
                <select class="select sm" value={u.role} aria-label={`Rol de ${u.name}`} onChange={(e) => update(u, { role: e.currentTarget.value })}>
                  <option value="member">Miembro</option><option value="admin">Administrador</option>
                </select>
              </td>
              <td>
                {u.active
                  ? <button class="btn sm" disabled={u.id === me.value.id} onClick={() => update(u, { active: false })}>Desactivar</button>
                  : <button class="btn sm" onClick={() => update(u, { active: true })}>Activar</button>}
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      </section>
    </div></div>
  );
}

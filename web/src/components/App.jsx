import { useEffect, useState } from 'preact/hooks';
import { api, setUnauthorizedHandler } from '../lib/api.js';
import { me, path, navigate, theme, applyTheme } from '../store.js';
import { Icon, Link, Avatar, Toasts } from './ui.jsx';
import { Login, Setup, AcceptInvite } from './Auth.jsx';
import { Home } from './Home.jsx';
import { Board } from './Board.jsx';
import { Users } from './Users.jsx';

setUnauthorizedHandler(() => { me.value = null; });

function UserMenu() {
  const [open, setOpen] = useState(false);
  const user = me.value;
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!e.target.closest('.user-menu')) setOpen(false); };
    addEventListener('mousedown', close);
    return () => removeEventListener('mousedown', close);
  }, [open]);
  const logout = async () => {
    await api.post('/api/auth/logout').catch(() => {});
    me.value = null;
    navigate('/login', { replace: true });
  };
  return (
    <div class="user-menu">
      <button class="btn ghost" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} aria-label="Menú de usuario">
        <Avatar user={user} />
      </button>
      {open && (
        <div class="menu" role="menu">
          <div class="who"><b>{user.name}</b><span class="muted">{user.email}</span></div>
          <button role="menuitem" onClick={() => applyTheme(theme.value === 'dark' ? 'light' : theme.value === 'light' ? 'system' : 'dark')}>
            Tema: {{ system: 'Sistema', dark: 'Oscuro', light: 'Claro' }[theme.value]}
          </button>
          <button role="menuitem" onClick={logout}>Cerrar sesión</button>
        </div>
      )}
    </div>
  );
}

function Shell({ children, current }) {
  const user = me.value;
  return (
    <div class="shell">
      <header class="topbar">
        <Link href="/" class="brand"><span class="brand-mark"><Icon name="board" /></span>Pista</Link>
        <nav class="nav">
          <Link href="/" aria-current={current === 'home' ? 'page' : undefined}>Tableros</Link>
          {user.role === 'admin' && <Link href="/users" aria-current={current === 'users' ? 'page' : undefined}>Usuarios</Link>}
        </nav>
        <span class="spacer" />
        <button class="btn ghost icon-btn" aria-label="Cambiar tema"
          onClick={() => applyTheme(document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches) ? 'light' : 'dark')}>
          <Icon name="moon" />
        </button>
        <UserMenu />
      </header>
      {children}
    </div>
  );
}

export function App() {
  const [needsSetup, setNeedsSetup] = useState(null);

  useEffect(() => {
    api.get('/api/setup').then((r) => setNeedsSetup(r.needsSetup), () => setNeedsSetup(false));
    api.get('/api/auth/me').then((r) => { me.value = r.user; }, () => { me.value = null; });
  }, []);

  const p = path.value;
  const invite = p.match(/^\/invite\/([^/]+)$/);
  if (invite) return <><AcceptInvite token={decodeURIComponent(invite[1])} /><Toasts /></>;
  if (needsSetup === null || me.value === undefined) return <div class="loading">Cargando…</div>;
  if (needsSetup && !me.value) return <><Setup /><Toasts /></>;
  if (!me.value) {
    if (p !== '/login') queueMicrotask(() => navigate('/login', { replace: true }));
    return <><Login /><Toasts /></>;
  }
  if (p === '/login' || p === '/setup') queueMicrotask(() => navigate('/', { replace: true }));

  const board = p.match(/^\/b\/(\d+)$/);
  let page;
  let current = 'home';
  if (board) {
    page = <Board key={board[1]} id={board[1]} />;
    current = 'board';
  } else if (p === '/users' && me.value.role === 'admin') {
    page = <Users />;
    current = 'users';
  } else {
    page = <Home />;
  }
  return <><Shell current={current}>{page}</Shell><Toasts /></>;
}

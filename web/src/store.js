import { signal } from '@preact/signals';

// ---------- session ----------
export const me = signal(undefined); // undefined = loading, null = logged out
/** Limits the server reported for this session ({ idleMinutes }). */
export const sessionInfo = signal({ idleMinutes: 30 });

// Why the person was signed out, and where they were, so the login page can explain and return them.
const NOTICE_KEY = 'pista-logout-notice';
const RETURN_KEY = 'pista-return-to';
const readSession = (k) => { try { return sessionStorage.getItem(k); } catch { return null; } };
const writeSession = (k, v) => { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch { /* blocked */ } };
export const logoutNotice = signal(readSession(NOTICE_KEY));
export function setLogoutNotice(value) { logoutNotice.value = value; writeSession(NOTICE_KEY, value); }
export function rememberReturnTo(to) { if (to && to !== '/login') writeSession(RETURN_KEY, to); }
export function takeReturnTo() { const to = readSession(RETURN_KEY); writeSession(RETURN_KEY, null); return to || '/'; }

// ---------- routing ----------
export const path = signal(location.pathname);
export function navigate(to, { replace = false } = {}) {
  if (to === location.pathname) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  path.value = to;
}
addEventListener('popstate', () => { path.value = location.pathname; });

/** Set by a notification click: the board page opens this card once it is loaded. */
export const openCardRequest = signal(null);

// ---------- toasts ----------
export const toasts = signal([]);
let toastId = 1;
export function toast(message, { kind = 'info', ms = 4000 } = {}) {
  const id = toastId++;
  toasts.value = [...toasts.value, { id, message, kind }];
  setTimeout(() => { toasts.value = toasts.value.filter((t) => t.id !== id); }, ms);
}

// ---------- theme ----------
const THEME_KEY = 'pista-theme';
function readTheme() {
  try { return localStorage.getItem(THEME_KEY) || 'system'; } catch { return 'system'; }
}
export const theme = signal(readTheme());
export function applyTheme(value) {
  theme.value = value;
  if (value === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
  try { localStorage.setItem(THEME_KEY, value); } catch { /* storage blocked */ }
}
applyTheme(theme.value);

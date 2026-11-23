import { signal } from '@preact/signals';

/**
 * Signs the person out after a period without using the app (clicks, keys, scroll, touch).
 * Watching the board without touching it counts as inactivity. Activity in any open tab
 * keeps every tab alive (shared through localStorage), and the server is told about it so
 * it can enforce the same limit on its side.
 */
export const WARN_BEFORE_MS = 2 * 60_000;
const SHARED_KEY = 'pista-activity';
const PING_EVERY_MS = 30_000;
const EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];

/** Seconds left before signing out, while the warning is showing; null otherwise. */
export const idleSecondsLeft = signal(null);

let state = null;

const readShared = () => {
  try { return Number(localStorage.getItem(SHARED_KEY)) || 0; } catch { return 0; }
};

/**
 * @param {object} opts
 * @param {number} opts.idleMinutes limit (0 disables)
 * @param {() => Promise<unknown>} opts.ping tells the server someone is active
 * @param {() => void} opts.onExpire sign out (called once)
 * @param {() => number} [opts.now] clock, for tests
 * @param {object} [opts.target] where to listen for activity (window)
 */
export function startIdle({ idleMinutes, ping, onExpire, now = Date.now, target = globalThis, tickMs = 1000 }) {
  stopIdle();
  if (!idleMinutes) return;
  const limit = idleMinutes * 60_000;
  const s = { limit, last: now(), lastPing: now(), lastShared: 0, pingTimer: null, ended: false };
  state = s;

  const sendPing = () => {
    s.pingTimer = null;
    s.lastPing = now();
    ping().catch(() => { /* a failed ping is retried with the next activity */ });
  };
  const activity = () => {
    if (s.ended) return;
    const t = now();
    s.last = t;
    if (t - s.lastShared > 5000) {
      s.lastShared = t;
      try { localStorage.setItem(SHARED_KEY, String(t)); } catch { /* storage blocked */ }
    }
    if (t - s.lastPing >= PING_EVERY_MS) sendPing();
    else if (!s.pingTimer) s.pingTimer = setTimeout(sendPing, PING_EVERY_MS - (t - s.lastPing));
  };
  const onStorage = (e) => {
    if (e.key === SHARED_KEY) s.last = Math.max(s.last, Number(e.newValue) || 0);
  };
  const check = () => {
    if (s.ended) return;
    const last = Math.max(s.last, readShared());
    const left = limit - (now() - last);
    if (left <= 0) {
      s.ended = true;
      idleSecondsLeft.value = null;
      stopIdle();
      onExpire();
      return;
    }
    idleSecondsLeft.value = left <= WARN_BEFORE_MS ? Math.ceil(left / 1000) : null;
  };

  for (const ev of EVENTS) target.addEventListener(ev, activity, { capture: true, passive: true });
  target.addEventListener('storage', onStorage);
  const timer = setInterval(check, tickMs);
  s.stop = () => {
    for (const ev of EVENTS) target.removeEventListener(ev, activity, { capture: true });
    target.removeEventListener('storage', onStorage);
    clearInterval(timer);
    clearTimeout(s.pingTimer);
  };
  s.activity = activity;
  s.check = check;
  s.stayNow = () => { activity(); sendPing(); check(); };
  try { localStorage.setItem(SHARED_KEY, String(s.last)); } catch { /* storage blocked */ }
}

export function stopIdle() {
  state?.stop?.();
  state = null;
  idleSecondsLeft.value = null;
}

/** "Seguir conectado": counts as activity and tells the server right away. */
export function stayActive() {
  state?.stayNow();
}

/** True when the session most likely ended for inactivity (used when the server says 401). */
export function looksIdle(now = Date.now()) {
  if (!state?.limit) return false;
  return now - Math.max(state.last, readShared()) >= state.limit - 90_000;
}

/** For tests: runs one check now. */
export function checkIdle() {
  state?.check();
}

/** "1:54" */
export function formatLeft(seconds) {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

import { buildApp, COOKIE } from '../../server/app.js';

export async function makeApp(opts = {}) {
  return buildApp({ dbPath: ':memory:', loginLimit: { max: 1000, timeWindow: '1 minute' }, ...opts });
}

/** A fake browser: keeps its own session cookie across requests. */
export function client(app) {
  let cookie = null;
  const request = async (method, url, payload) => {
    const res = await app.inject({
      method, url, payload,
      headers: cookie ? { cookie: `${COOKIE}=${cookie}` } : {},
    });
    const set = res.cookies.find((c) => c.name === COOKIE);
    if (set) cookie = set.value || null;
    let json = null;
    try { json = res.json(); } catch { /* not json */ }
    return { status: res.statusCode, body: json, res };
  };
  return {
    get: (url) => request('GET', url),
    post: (url, body = {}) => request('POST', url, body),
    patch: (url, body = {}) => request('PATCH', url, body),
    put: (url, body = {}) => request('PUT', url, body),
    del: (url) => request('DELETE', url),
    get cookie() { return cookie; },
  };
}

export const ADMIN = { name: 'Erick Sánchez', email: 'erick@example.com', password: 'clave-segura-1' };

/** Creates the first admin and returns its logged-in client. */
export async function setupAdmin(app) {
  const c = client(app);
  const r = await c.post('/api/setup', ADMIN);
  if (r.status !== 200) throw new Error(`setup failed: ${JSON.stringify(r.body)}`);
  c.user = r.body.user;
  return c;
}

/** Invites and registers a member; returns its logged-in client. */
export async function addMember(app, admin, { name, email, role = 'member' }) {
  const inv = await admin.post('/api/invitations', { email, role });
  if (inv.status !== 200) throw new Error(`invite failed: ${JSON.stringify(inv.body)}`);
  const c = client(app);
  const r = await c.post(`/api/invitations/${inv.body.token}/accept`, { name, password: 'clave-segura-2' });
  if (r.status !== 200) throw new Error(`accept failed: ${JSON.stringify(r.body)}`);
  c.user = r.body.user;
  return c;
}

export async function createBoard(c, name = 'Portal del Cliente', prefix = 'PC') {
  const r = await c.post('/api/boards', { name, prefix });
  if (r.status !== 200) throw new Error(`board failed: ${JSON.stringify(r.body)}`);
  return r.body;
}

export const colByName = (board, name) => board.columns.find((c) => c.name === name);

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeApp, client, setupAdmin, addMember, ADMIN } from './helpers.js';
import { hashPassword, verifyPassword, initialsFor } from '../../server/auth.js';

describe('password hashing', () => {
  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hashPassword('mi-clave-123');
    expect(hash).toMatch(/^scrypt\$/);
    expect(await verifyPassword('mi-clave-123', hash)).toBe(true);
    expect(await verifyPassword('otra-clave', hash)).toBe(false);
  });

  it('builds initials from names', () => {
    expect(initialsFor('Carla Andrade')).toBe('CA');
    expect(initialsFor('Cristian de la Torre')).toBe('CT');
    expect(initialsFor('erick')).toBe('ER');
  });
});

describe('setup and login', () => {
  let ctx;
  beforeEach(async () => { ctx = await makeApp(); });
  afterEach(async () => { await ctx.app.close(); });

  it('reports setup needed until the first admin exists, then refuses a second setup', async () => {
    const c = client(ctx.app);
    expect((await c.get('/api/setup')).body).toEqual({ needsSetup: true });
    await setupAdmin(ctx.app);
    expect((await c.get('/api/setup')).body).toEqual({ needsSetup: false });
    const again = await c.post('/api/setup', { ...ADMIN, email: 'otro@example.com' });
    expect(again.status).toBe(409);
  });

  it('validates setup input', async () => {
    const c = client(ctx.app);
    expect((await c.post('/api/setup', { ...ADMIN, password: 'corta' })).status).toBe(400);
    expect((await c.post('/api/setup', { ...ADMIN, email: 'no-es-correo' })).status).toBe(400);
    expect((await c.post('/api/setup', { ...ADMIN, name: '   ' })).status).toBe(400);
  });

  it('logs in, reads /me with the session cookie and logs out', async () => {
    await setupAdmin(ctx.app);
    const c = client(ctx.app);
    expect((await c.get('/api/auth/me')).status).toBe(401);
    const bad = await c.post('/api/auth/login', { email: ADMIN.email, password: 'incorrecta' });
    expect(bad.status).toBe(401);
    expect(bad.body.error).toBe('Correo o contraseña incorrectos.');

    const ok = await c.post('/api/auth/login', { email: ADMIN.email.toUpperCase(), password: ADMIN.password });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ name: ADMIN.name, role: 'admin', initials: 'ES' });
    expect(ok.body.user.password_hash).toBeUndefined();

    const cookie = ok.res.cookies.find((x) => x.name === 'pista_sid');
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');

    expect((await c.get('/api/auth/me')).body.user.email).toBe(ADMIN.email);
    await c.post('/api/auth/logout');
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('rejects non-JSON bodies (CSRF protection)', async () => {
    await setupAdmin(ctx.app);
    const res = await ctx.app.inject({
      method: 'POST', url: '/api/auth/login', payload: 'email=x', headers: { 'content-type': 'text/plain' },
    });
    expect(res.statusCode).toBe(415);
  });
});

describe('login rate limit', () => {
  it('blocks after too many attempts', async () => {
    const ctx = await makeApp({ loginLimit: { max: 3, timeWindow: '1 minute' } });
    await setupAdmin(ctx.app);
    const c = client(ctx.app);
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await c.post('/api/auth/login', { email: ADMIN.email, password: 'mala-clave' })).status);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    await ctx.app.close();
  });
});

describe('invitations and users', () => {
  let ctx, admin;
  beforeEach(async () => {
    ctx = await makeApp();
    admin = await setupAdmin(ctx.app);
  });
  afterEach(async () => { await ctx.app.close(); });

  it('lets an admin invite someone who then creates their account', async () => {
    const inv = await admin.post('/api/invitations', { email: 'carla@example.com' });
    expect(inv.status).toBe(200);
    expect(inv.body.token).toBeTruthy();

    const anon = client(ctx.app);
    expect((await anon.get(`/api/invitations/${inv.body.token}`)).body).toEqual({ email: 'carla@example.com', role: 'member' });
    const acc = await anon.post(`/api/invitations/${inv.body.token}/accept`, { name: 'Carla Andrade', password: 'clave-segura-2' });
    expect(acc.status).toBe(200);
    expect(acc.body.user).toMatchObject({ email: 'carla@example.com', role: 'member' });
    expect((await anon.get('/api/auth/me')).status).toBe(200);

    // The token cannot be reused.
    expect((await client(ctx.app).get(`/api/invitations/${inv.body.token}`)).status).toBe(404);
    expect((await admin.get('/api/invitations')).body).toEqual([]);
  });

  it('only admins can invite, and not to an existing email', async () => {
    const member = await addMember(ctx.app, admin, { name: 'Carla Andrade', email: 'carla@example.com' });
    expect((await member.post('/api/invitations', { email: 'x@example.com' })).status).toBe(403);
    expect((await admin.post('/api/invitations', { email: 'carla@example.com' })).status).toBe(409);
  });

  it('rejects an unknown invitation token', async () => {
    const r = await client(ctx.app).post('/api/invitations/token-falso/accept', { name: 'X', password: 'clave-segura-2' });
    expect(r.status).toBe(404);
  });

  it('can revoke a pending invitation', async () => {
    const inv = await admin.post('/api/invitations', { email: 'carla@example.com' });
    await admin.del(`/api/invitations/${inv.body.id}`);
    expect((await client(ctx.app).get(`/api/invitations/${inv.body.token}`)).status).toBe(404);
  });

  it('shows full user data only to admins', async () => {
    const member = await addMember(ctx.app, admin, { name: 'Carla Andrade', email: 'carla@example.com' });
    const asAdmin = (await admin.get('/api/users')).body;
    const asMember = (await member.get('/api/users')).body;
    expect(asAdmin[0]).toHaveProperty('email');
    expect(asMember[0]).not.toHaveProperty('email');
    expect(asMember.map((u) => u.name).sort()).toEqual(['Carla Andrade', 'Erick Sánchez']);
  });

  it('deactivating a user ends their session; the last admin is protected', async () => {
    const member = await addMember(ctx.app, admin, { name: 'Carla Andrade', email: 'carla@example.com' });
    expect((await admin.patch(`/api/users/${member.user.id}`, { active: false })).status).toBe(200);
    expect((await member.get('/api/auth/me')).status).toBe(401);
    const relogin = await client(ctx.app).post('/api/auth/login', { email: 'carla@example.com', password: 'clave-segura-2' });
    expect(relogin.status).toBe(403);

    expect((await admin.patch(`/api/users/${admin.user.id}`, { role: 'member' })).status).toBe(409);
    expect((await admin.patch(`/api/users/${admin.user.id}`, { active: false })).status).toBe(409);
  });
});

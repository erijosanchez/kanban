import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, writeFileSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { makeApp, setupAdmin, addMember, createBoard } from './helpers.js';
import { COOKIE } from '../../server/app.js';
import { openDb, MIGRATIONS } from '../../server/db.js';
import { sniffImage } from '../../server/files.js';
import { backupUploads } from '../../server/scheduler.js';

// Smallest valid headers for each accepted type (the server only looks at the first bytes).
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(64, 3)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(64, 4)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let ctx, uploads, admin, carla, cris, sara, boardId, card;

/** Sends a raw image body like the browser does. */
const upload = (c, cardId, buf, { type = 'image/png', name = 'captura.png' } = {}) => ctx.app.inject({
  method: 'POST', url: `/api/cards/${cardId}/attachments?name=${encodeURIComponent(name)}`, payload: buf,
  headers: { 'content-type': type, cookie: `${COOKIE}=${c.cookie}` },
}).then((r) => ({ status: r.statusCode, body: r.json() }));
const fetchFile = (c, url) => ctx.app.inject({ method: 'GET', url, headers: { cookie: `${COOKIE}=${c.cookie}` } });

beforeEach(async () => {
  uploads = mkdtempSync(join(tmpdir(), 'pista-up-'));
  ctx = await makeApp({ uploadsDir: uploads });
  admin = await setupAdmin(ctx.app);
  carla = await addMember(ctx.app, admin, { name: 'Carla Andrade', email: 'carla@example.com' });
  cris = await addMember(ctx.app, admin, { name: 'Cristian Torres', email: 'cristian@example.com' });
  sara = await addMember(ctx.app, admin, { name: 'Sara Mendoza', email: 'sara@example.com' });
  const board = await createBoard(carla);
  boardId = board.board.id;
  await carla.put(`/api/boards/${boardId}/members/${cris.user.id}`, { role: 'editor' });
  card = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'Registro de pedidos', assigneeId: cris.user.id })).body;
});
afterEach(async () => {
  await ctx.app.close();
  rmSync(uploads, { recursive: true, force: true });
});

describe('images in comments', () => {
  it('detects the real type from the bytes and never accepts SVG', () => {
    expect(sniffImage(PNG)).toBe('image/png');
    expect(sniffImage(JPG)).toBe('image/jpeg');
    expect(sniffImage(GIF)).toBe('image/gif');
    expect(sniffImage(WEBP)).toBe('image/webp');
    expect(sniffImage(SVG)).toBeNull();
    expect(sniffImage(Buffer.from('hola'))).toBeNull();
  });

  it('uploads, posts a comment with only images, and serves them to board members', async () => {
    const a = await upload(carla, card.id, PNG, { name: 'error validación.png' });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ name: 'error validación.png', mime: 'image/png', size: PNG.length, url: `/api/files/${a.body.id}` });
    const b = await upload(carla, card.id, WEBP, { type: 'image/webp', name: 'b.webp' });

    const c = await carla.post(`/api/cards/${card.id}/comments`, { body: '', attachmentIds: [a.body.id, b.body.id] });
    expect(c.status).toBe(200);
    expect(c.body.body).toBe('');
    expect(c.body.attachments.map((x) => x.id)).toEqual([a.body.id, b.body.id]);

    const detail = (await cris.get(`/api/cards/${card.id}/detail`)).body;
    expect(detail.comments[0].attachments).toHaveLength(2);
    expect(detail.card.commentCount).toBe(1);

    const res = await fetchFile(cris, a.body.url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toContain("inline; filename*=UTF-8''error%20validaci%C3%B3n.png");
    expect(res.rawPayload.equals(PNG)).toBe(true);
    expect((await fetchFile(cris, `${a.body.url}?download=1`)).headers['content-disposition']).toMatch(/^attachment/);

    // Not a member of the board → as if it didn't exist.
    expect((await fetchFile(sara, a.body.url)).statusCode).toBe(404);

    // The assignee gets a comment notification describing the images.
    const list = (await cris.get('/api/notifications')).body.items;
    expect(list.find((n) => n.type === 'comment').data.excerpt).toBe('Adjuntó 2 imágenes');
  });

  it('rejects files that are not images, too big, or too many', async () => {
    const fake = await upload(carla, card.id, Buffer.from('no soy una imagen pero digo que sí'));
    expect(fake).toMatchObject({ status: 400, body: { code: 'bad_type' } });
    expect((await upload(carla, card.id, SVG, { type: 'image/svg+xml' })).body.code).toBe('bad_type');
    const pdf = await ctx.app.inject({
      method: 'POST', url: `/api/cards/${card.id}/attachments`, payload: Buffer.from('%PDF-1.4'),
      headers: { 'content-type': 'application/pdf', cookie: `${COOKIE}=${carla.cookie}` },
    });
    expect(pdf.statusCode).toBe(415);
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    expect(await upload(carla, card.id, big)).toMatchObject({ status: 413, body: { code: 'too_large' } });

    const ids = [];
    for (let i = 0; i < 7; i++) ids.push((await upload(carla, card.id, PNG)).body.id);
    expect((await carla.post(`/api/cards/${card.id}/comments`, { body: 'muchas', attachmentIds: ids })).status).toBe(400);
    expect((await carla.post(`/api/cards/${card.id}/comments`, { body: '  ', attachmentIds: [] })).status).toBe(400);
    expect(readdirSync(uploads)).toHaveLength(7); // rejected uploads left nothing on disk
  });

  it("only the uploader can use or see a pending image, and viewers can't upload", async () => {
    const a = (await upload(carla, card.id, PNG)).body;
    expect((await fetchFile(cris, a.url)).statusCode).toBe(404); // not posted yet
    expect((await fetchFile(carla, a.url)).statusCode).toBe(200); // preview in the composer
    const stolen = await cris.post(`/api/cards/${card.id}/comments`, { body: 'mía', attachmentIds: [a.id] });
    expect(stolen).toMatchObject({ status: 400, body: { code: 'attachment_gone' } });
    expect((await cris.del(`/api/attachments/${a.id}`)).status).toBe(404);

    await carla.put(`/api/boards/${boardId}/members/${sara.user.id}`, { role: 'viewer' });
    expect((await upload(sara, card.id, PNG)).status).toBe(403);

    expect((await carla.del(`/api/attachments/${a.id}`)).status).toBe(200);
    expect(readdirSync(uploads)).toEqual([]);
  });

  it('removes the files when the comment or the card is deleted', async () => {
    const a = (await upload(carla, card.id, PNG)).body;
    const c = (await carla.post(`/api/cards/${card.id}/comments`, { body: 'mira', attachmentIds: [a.id] })).body;
    expect(readdirSync(uploads)).toHaveLength(1);
    // Text can be cleared when the comment still has images.
    expect((await carla.patch(`/api/comments/${c.id}`, { body: '' })).body).toMatchObject({ body: '', attachments: [{ id: a.id }] });
    await carla.del(`/api/comments/${c.id}`);
    expect(readdirSync(uploads)).toEqual([]);
    expect((await fetchFile(carla, a.url)).statusCode).toBe(404);

    const b = (await upload(carla, card.id, PNG)).body;
    await carla.post(`/api/cards/${card.id}/comments`, { body: 'otra', attachmentIds: [b.id] });
    await carla.del(`/api/cards/${card.id}`);
    expect(readdirSync(uploads)).toEqual([]);
  });

  it('cleans up images never posted after 24 h and stray files', async () => {
    const a = (await upload(carla, card.id, PNG)).body;
    const kept = (await upload(carla, card.id, PNG)).body;
    ctx.db.prepare('UPDATE attachments SET created_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', a.id);
    const stray = join(uploads, `${'a'.repeat(32)}.png`);
    writeFileSync(stray, PNG);
    utimesSync(stray, new Date(Date.now() - 2 * 3_600_000), new Date(Date.now() - 2 * 3_600_000));
    writeFileSync(join(uploads, 'nota.txt'), 'no es de Pista'); // never touched

    expect(ctx.service.cleanupAttachments()).toBe(2);
    expect(readdirSync(uploads).sort()).toHaveLength(2);
    expect(existsSync(stray)).toBe(false);
    expect((await fetchFile(carla, kept.url)).statusCode).toBe(200);
  });

  it('copies new images to the backup folder once', () => {
    const backups = mkdtempSync(join(tmpdir(), 'pista-bk-'));
    writeFileSync(join(uploads, `${'b'.repeat(32)}.png`), PNG);
    expect(backupUploads(uploads, backups)).toBe(1);
    expect(backupUploads(uploads, backups)).toBe(0);
    expect(readdirSync(join(backups, 'uploads'))).toEqual([`${'b'.repeat(32)}.png`]);
    rmSync(backups, { recursive: true, force: true });
  });

  it('reports that uploads are off when the server has no folder for them', async () => {
    const plain = await makeApp();
    const a = await setupAdmin(plain.app);
    const b = await createBoard(a);
    const k = (await a.post(`/api/boards/${b.board.id}/cards`, { title: 'X' })).body;
    const r = await plain.app.inject({
      method: 'POST', url: `/api/cards/${k.id}/attachments`, payload: PNG,
      headers: { 'content-type': 'image/png', cookie: `${COOKIE}=${a.cookie}` },
    });
    expect(r.statusCode).toBe(400);
    await plain.app.close();
  });
});

describe('sign-out after inactivity', () => {
  const MIN = 60_000;
  const lastSeen = (c) => ctx.db.prepare('SELECT last_seen_at FROM sessions').all().map((r) => r.last_seen_at);
  const age = (ms) => ctx.db.prepare('UPDATE sessions SET last_seen_at = ?').run(Date.now() - ms);

  it('tells the browser the idle limit', async () => {
    expect((await carla.get('/api/auth/me')).body.session).toEqual({ idleMinutes: 30 });
  });

  it('ends a session after 30 minutes (+1 of margin) without activity', async () => {
    age(29 * MIN);
    expect((await carla.get('/api/auth/me')).status).toBe(200);
    age(31.5 * MIN);
    expect((await carla.get('/api/auth/me')).status).toBe(401);
    expect((await carla.get('/api/boards')).status).toBe(401);
  });

  it('activity pings and changes keep it alive; reading alone does not', async () => {
    age(20 * MIN);
    const before = Math.max(...lastSeen());
    await carla.get('/api/boards');
    await carla.get(`/api/cards/${card.id}/detail`);
    expect(Math.max(...lastSeen())).toBe(before);
    expect((await carla.post('/api/auth/activity')).status).toBe(200);
    expect(Math.max(...lastSeen())).toBeGreaterThan(Date.now() - 5000);
    age(20 * MIN);
    await carla.patch(`/api/cards/${card.id}`, { title: 'Registro de pedidos v2' });
    expect(Math.max(...lastSeen())).toBeGreaterThan(Date.now() - 5000);
  });

  it('can be turned off', async () => {
    const off = await makeApp({ sessionIdleMinutes: 0 });
    const a = await setupAdmin(off.app);
    off.db.prepare('UPDATE sessions SET last_seen_at = 0').run();
    expect((await a.get('/api/auth/me')).status).toBe(200);
    expect(off.service.expireSessions()).toEqual([]);
    await off.app.close();
  });

  it("the sweep closes the idle person's live connection, not everyone's", async () => {
    const base = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const host = base.replace('http://', '');
    const open = (c) => {
      const ws = new WebSocket(`ws://${host}/ws`, { headers: { cookie: `pista_sid=${c.cookie}`, origin: base } });
      return { ws, opened: new Promise((r) => ws.on('open', r)), closed: new Promise((r) => ws.on('close', (code) => r(code))) };
    };
    const wc = open(carla);
    const wr = open(cris);
    await Promise.all([wc.opened, wr.opened]);
    const carlaHash = ctx.db.prepare('SELECT token_hash FROM sessions WHERE user_id = ?').get(carla.user.id).token_hash;
    ctx.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(Date.now() - 40 * MIN, carlaHash);

    expect(ctx.scheduler.sweepSessions()).toBe(1);
    expect(await wc.closed).toBe(4401);
    expect(wr.ws.readyState).toBe(WebSocket.OPEN);
    expect((await carla.get('/api/auth/me')).status).toBe(401);
    wr.ws.terminate();
  });
});

describe('migration to v4', () => {
  it('keeps existing sessions valid and moves avatars to the new palette', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    for (const m of MIGRATIONS.slice(0, 3)) db.exec(m);
    db.exec('PRAGMA user_version = 3');
    db.prepare("INSERT INTO users (email, name, initials, color, password_hash, role) VALUES ('a@b.c', 'Ana', 'AN', '#7A5AF8', 'x', 'admin')").run();
    db.prepare("INSERT INTO users (email, name, initials, color, password_hash, role) VALUES ('d@b.c', 'Dan', 'DA', '#123456', 'x', 'member')").run();
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, 1, ?)').run('h', Date.now() + 1e9);
    const dir = mkdtempSync(join(tmpdir(), 'pista-mig-'));
    const file = join(dir, 'v3.db');
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    db.close();

    const up = openDb(file);
    expect(up.prepare('PRAGMA user_version').get().user_version).toBe(MIGRATIONS.length);
    expect(up.prepare('SELECT color FROM users ORDER BY id').all().map((r) => r.color)).toEqual(['#4F5E2A', '#123456']);
    expect(up.prepare('SELECT last_seen_at FROM sessions').get().last_seen_at).toBeGreaterThan(Date.now() - 60_000);
    up.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

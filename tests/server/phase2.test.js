import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { makeApp, setupAdmin, addMember, createBoard, colByName } from './helpers.js';
import { openDb, MIGRATIONS } from '../../server/db.js';
import { backupNow, createScheduler } from '../../server/scheduler.js';

let ctx, admin, carla, cris, board, boardId;
beforeEach(async () => {
  ctx = await makeApp();
  admin = await setupAdmin(ctx.app);
  carla = await addMember(ctx.app, admin, { name: 'Carla Andrade', email: 'carla@example.com' });
  cris = await addMember(ctx.app, admin, { name: 'Cristian Torres', email: 'cristian@example.com' });
  board = await createBoard(carla);
  boardId = board.board.id;
  await carla.put(`/api/boards/${boardId}/members/${cris.user.id}`, { role: 'editor' });
});
afterEach(async () => { await ctx.app.close(); });

const newCard = async (c, body) => (await c.post(`/api/boards/${boardId}/cards`, { title: 'Tarjeta', ...body })).body;
const notes = async (c) => (await c.get('/api/notifications')).body;

describe('database migrations', () => {
  it('upgrades a Phase 1 database without losing data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pista-mig-'));
    const file = join(dir, 'old.db');
    // A Phase 1 database: v1 schema and user_version 0 (Phase 1 never set it).
    const v1 = new DatabaseSync(file);
    v1.exec(MIGRATIONS[0]);
    v1.exec("INSERT INTO users (email, name, initials, color, password_hash, role) VALUES ('a@b.c', 'Ana', 'AN', '#000000', 'x', 'admin')");
    v1.close();
    const db = openDb(file);
    expect(db.prepare('PRAGMA user_version').get().user_version).toBe(MIGRATIONS.length);
    expect(db.prepare('SELECT name FROM users').get().name).toBe('Ana');
    expect(db.prepare("SELECT COUNT(*) n FROM pragma_table_info('cards') WHERE name = 'blocked'").get().n).toBe(1);
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('board calendar and priorities', () => {
  it('saves priority percentages, working days and holidays', async () => {
    const r = await carla.patch(`/api/boards/${boardId}`, {
      priorityPct: { urgent: 40, high: 80, medium: 100, low: 150 },
      workDays: [1, 2, 3, 4, 5, 6],
      holidays: [{ date: '2026-12-25', name: 'Navidad' }, { date: '2026-12-08', name: 'Inmaculada' }],
    });
    expect(r.status).toBe(200);
    expect(r.body.board).toMatchObject({
      priorityPct: { urgent: 40, high: 80, medium: 100, low: 150 },
      workDays: [1, 2, 3, 4, 5, 6],
      holidays: [{ date: '2026-12-08', name: 'Inmaculada' }, { date: '2026-12-25', name: 'Navidad' }],
    });
  });

  it('defaults to Monday–Friday and Urgent = 50 %', () => {
    expect(board.board).toMatchObject({ workDays: [1, 2, 3, 4, 5], holidays: [], priorityPct: { urgent: 50, medium: 100 } });
  });

  it('validates calendar input', async () => {
    const bad = [
      { priorityPct: { urgent: 5 } }, { workDays: [] }, { workDays: [7] },
      { holidays: [{ date: 'mañana' }] }, { holidays: [{ date: '2026-12-25' }, { date: '2026-12-25' }] },
    ];
    for (const body of bad) expect((await carla.patch(`/api/boards/${boardId}`, body)).status, JSON.stringify(body)).toBe(400);
    expect((await cris.patch(`/api/boards/${boardId}`, { workDays: [1] })).status).toBe(403);
  });
});

describe('blocking', () => {
  it('requires a reason, clears it on unblock and notifies requester and assignee', async () => {
    const card = await newCard(carla, { assigneeId: cris.user.id });
    expect((await cris.patch(`/api/cards/${card.id}`, { blocked: true })).status).toBe(400);
    const blocked = await cris.patch(`/api/cards/${card.id}`, { blocked: true, blockedReason: 'Falta definir roles' });
    expect(blocked.body).toMatchObject({ blocked: true, blockedReason: 'Falta definir roles' });
    const n = await notes(carla);
    expect(n.items[0]).toMatchObject({ type: 'blocked', actorId: cris.user.id, data: { reason: 'Falta definir roles', cardCode: 'PC-1' } });

    const open = await cris.patch(`/api/cards/${card.id}`, { blocked: false });
    expect(open.body).toMatchObject({ blocked: false, blockedReason: '' });
    expect((await notes(carla)).items[0].type).toBe('unblocked');
  });
});

describe('history', () => {
  it('records creation, field changes, moves and checklist steps in order', async () => {
    const card = await newCard(carla, { priority: 'medium' });
    await cris.patch(`/api/cards/${card.id}`, { priority: 'urgent', assigneeId: cris.user.id, description: 'Texto largo' });
    await cris.patch(`/api/cards/${card.id}`, { title: 'Tarjeta' }); // no real change → not in history
    await cris.post(`/api/cards/${card.id}/move`, { columnId: colByName(board, 'In Progress').id, index: 0 });
    await cris.post(`/api/cards/${card.id}/checklist`, { text: 'Probar en sede Arequipa' });

    const { history } = (await carla.get(`/api/cards/${card.id}/detail`)).body;
    expect(history.map((h) => h.type)).toEqual(['card.created', 'card.updated', 'card.moved', 'checklist.changed']);
    expect(history[1].changes).toEqual(expect.arrayContaining([
      { field: 'priority', from: 'medium', to: 'urgent' },
      { field: 'assigneeId', from: null, to: cris.user.id },
      { field: 'description' },
    ]));
    expect(history[2]).toMatchObject({ by: cris.user.id, fromColumnId: colByName(board, 'Backlog').id, toColumnId: colByName(board, 'In Progress').id });
    expect(history[3]).toMatchObject({ action: 'added', text: 'Probar en sede Arequipa' });
  });
});

describe('checklist', () => {
  it('adds, checks, reorders and removes steps; the card shows the progress', async () => {
    const card = await newCard(carla);
    const a = (await cris.post(`/api/cards/${card.id}/checklist`, { text: 'Formulario' })).body;
    const b = (await cris.post(`/api/cards/${card.id}/checklist`, { text: 'Validación', assigneeId: cris.user.id })).body;
    await cris.patch(`/api/checklist/${a.id}`, { done: true });
    await cris.patch(`/api/checklist/${b.id}`, { index: 0 });
    const detail = (await carla.get(`/api/cards/${card.id}/detail`)).body;
    expect(detail.checklist.map((i) => [i.text, i.done, i.assigneeId])).toEqual([['Validación', false, cris.user.id], ['Formulario', true, null]]);
    expect(detail.card).toMatchObject({ checklistTotal: 2, checklistDone: 1 });
    await cris.del(`/api/checklist/${a.id}`);
    expect((await carla.get(`/api/cards/${card.id}/detail`)).body.card).toMatchObject({ checklistTotal: 1, checklistDone: 0 });
  });

  it('validates steps and permissions', async () => {
    const card = await newCard(carla);
    expect((await cris.post(`/api/cards/${card.id}/checklist`, { text: '' })).status).toBe(400);
    const outsider = await addMember(ctx.app, admin, { name: 'Sara Mendoza', email: 'sara@example.com' });
    expect((await cris.post(`/api/cards/${card.id}/checklist`, { text: 'x', assigneeId: outsider.user.id })).status).toBe(400);
    expect((await outsider.post(`/api/cards/${card.id}/checklist`, { text: 'x' })).status).toBe(404);
  });
});

describe('comments, mentions and watchers', () => {
  it('notifies mentioned people as a mention and everyone else involved as a comment', async () => {
    const sara = await addMember(ctx.app, admin, { name: 'Sara Mendoza', email: 'sara@example.com' });
    await carla.put(`/api/boards/${boardId}/members/${sara.user.id}`, { role: 'editor' });
    const card = await newCard(carla, { assigneeId: cris.user.id }); // carla = requester, cris = assignee
    const r = await cris.post(`/api/cards/${card.id}/comments`, {
      body: '@Sara Mendoza ¿la validación usa la tabla nueva? @Carla Andrade', mentionIds: [sara.user.id, carla.user.id, 9999],
    });
    expect(r.status).toBe(200);
    expect(r.body.mentionIds.sort()).toEqual([carla.user.id, sara.user.id].sort());

    expect((await notes(sara)).items[0]).toMatchObject({ type: 'mention', data: { excerpt: expect.stringContaining('tabla nueva') } });
    const carlaNotes = (await notes(carla)).items.filter((n) => n.cardId === card.id);
    expect(carlaNotes.map((n) => n.type)).toEqual(['mention']); // not also "comment"
    // The commenter is never notified of their own comment.
    expect((await notes(cris)).items.some((n) => n.type === 'comment' || n.type === 'mention')).toBe(false);
  });

  it('ignores mention ids whose name is not in the text', async () => {
    const card = await newCard(carla);
    const r = await cris.post(`/api/cards/${card.id}/comments`, { body: 'Sin menciones', mentionIds: [carla.user.id] });
    expect(r.body.mentionIds).toEqual([]);
  });

  it('commenters start watching and get later comments', async () => {
    const sara = await addMember(ctx.app, admin, { name: 'Sara Mendoza', email: 'sara@example.com' });
    await carla.put(`/api/boards/${boardId}/members/${sara.user.id}`, { role: 'editor' });
    const card = await newCard(carla);
    await sara.post(`/api/cards/${card.id}/comments`, { body: 'Primero' });
    await cris.post(`/api/cards/${card.id}/comments`, { body: 'Segundo' });
    expect((await notes(sara)).items[0]).toMatchObject({ type: 'comment', actorId: cris.user.id });
    expect((await carla.get(`/api/cards/${card.id}/detail`)).body.watcherIds.sort()).toEqual([cris.user.id, sara.user.id].sort());

    await sara.del(`/api/cards/${card.id}/watch`);
    await cris.post(`/api/cards/${card.id}/comments`, { body: 'Tercero' });
    expect((await notes(sara)).items.filter((n) => n.type === 'comment')).toHaveLength(1);
  });

  it('only the author edits; author or owner deletes; the card counts comments', async () => {
    const card = await newCard(carla);
    const c = (await cris.post(`/api/cards/${card.id}/comments`, { body: 'Hola' })).body;
    expect((await carla.patch(`/api/comments/${c.id}`, { body: 'X' })).status).toBe(403);
    const edited = await cris.patch(`/api/comments/${c.id}`, { body: 'Hola, equipo' });
    expect(edited.body).toMatchObject({ body: 'Hola, equipo', editedAt: expect.any(String) });
    expect((await carla.get(`/api/cards/${card.id}/detail`)).body.card.commentCount).toBe(1);
    expect((await carla.del(`/api/comments/${c.id}`)).status).toBe(200); // carla owns the board
    expect((await carla.get(`/api/cards/${card.id}/detail`)).body).toMatchObject({ comments: [], card: { commentCount: 0 } });
  });

  it('viewers cannot comment', async () => {
    await carla.put(`/api/boards/${boardId}/members/${cris.user.id}`, { role: 'viewer' });
    const card = await newCard(carla);
    expect((await cris.post(`/api/cards/${card.id}/comments`, { body: 'x' })).status).toBe(403);
    expect((await cris.get(`/api/cards/${card.id}/detail`)).status).toBe(200);
  });
});

describe('notifications', () => {
  it('notifies a new assignee, but not when you assign yourself', async () => {
    await newCard(carla, { assigneeId: cris.user.id });
    await newCard(cris, { assigneeId: cris.user.id });
    const n = await notes(cris);
    expect(n.items).toHaveLength(1);
    expect(n.items[0]).toMatchObject({ type: 'assigned', actorId: carla.user.id, read: false, data: { cardCode: 'PC-1', boardName: 'Portal del Cliente', actorName: 'Carla Andrade' } });
    expect(n.unread).toBe(1);
  });

  it('marks some or all as read, only for yourself', async () => {
    await newCard(carla, { assigneeId: cris.user.id });
    await newCard(carla, { assigneeId: cris.user.id });
    const { items } = await notes(cris);
    expect((await carla.post('/api/notifications/read', { ids: [items[0].id] })).body.unread).toBe(0);
    expect((await notes(cris)).unread).toBe(2);
    expect((await cris.post('/api/notifications/read', { ids: [items[0].id] })).body.unread).toBe(1);
    expect((await cris.post('/api/notifications/read', { all: true })).body.unread).toBe(0);
    expect((await cris.post('/api/notifications/read', {})).status).toBe(400);
  });

  it('does not notify people who lost access to the board', async () => {
    await carla.del(`/api/boards/${boardId}/members/${cris.user.id}`);
    const card = await newCard(carla);
    await carla.post(`/api/cards/${card.id}/comments`, { body: '@Cristian Torres hola', mentionIds: [cris.user.id] });
    expect((await notes(cris)).items).toEqual([]);
  });
});

describe('expected-time alerts', () => {
  // Card enters In Progress (5 days) at a fixed time; we run the check at chosen moments.
  async function cardInProgress(over = {}) {
    const card = await newCard(carla, { assigneeId: cris.user.id, ...over });
    await cris.post(`/api/cards/${card.id}/move`, { columnId: colByName(board, 'In Progress').id, index: 0 });
    ctx.db.prepare('UPDATE cards SET entered_column_at = ? WHERE id = ?').run('2026-11-16T15:00:00.000Z', card.id); // lunes
    await cris.post('/api/notifications/read', { all: true });
    return card;
  }
  const at = (iso) => ctx.service.runSlaCheck(new Date(iso));
  const typesFor = async (c, cardId) => (await notes(c)).items.filter((n) => n.cardId === cardId).map((n) => n.type);

  it('warns the assignee once, then reports late to assignee and requester once per day', async () => {
    const card = await cardInProgress();
    at('2026-11-18T15:00:00Z'); // 2 días: ok
    expect(await typesFor(cris, card.id)).not.toContain('due_soon');
    at('2026-11-20T15:00:00Z'); // 4 de 5: por vencer
    at('2026-11-20T18:00:00Z'); // same alert is not repeated
    expect(await typesFor(cris, card.id)).toEqual(expect.arrayContaining(['due_soon']));
    expect((await typesFor(cris, card.id)).filter((t) => t === 'due_soon')).toHaveLength(1);
    expect(await typesFor(carla, card.id)).not.toContain('due_soon');

    at('2026-11-24T15:00:00Z'); // 6 de 5: atrasada
    at('2026-11-24T17:00:00Z');
    expect((await typesFor(cris, card.id)).filter((t) => t === 'late')).toHaveLength(1);
    expect((await typesFor(carla, card.id)).filter((t) => t === 'late')).toHaveLength(1);
    at('2026-11-25T15:00:00Z'); // next day: one reminder
    expect((await typesFor(cris, card.id)).filter((t) => t === 'late')).toHaveLength(2);
    const late = (await notes(cris)).items.find((n) => n.type === 'late');
    expect(late.data).toMatchObject({ reason: 'sla', days: 7, expected: 5, columnName: 'In Progress' });
  });

  it('skips non-working days of the board', async () => {
    const card = await cardInProgress();
    at('2026-11-28T15:00:00Z'); // sábado: would be late on a working day
    expect(await typesFor(cris, card.id)).toEqual(['assigned']);
  });

  it('alerts on due dates even without expected time, and ignores Done', async () => {
    const card = await newCard(carla, { assigneeId: cris.user.id, dueDate: '2026-11-20', columnId: colByName(board, 'Selected').id });
    const done = await newCard(carla, { assigneeId: cris.user.id, dueDate: '2026-11-01', columnId: colByName(board, 'Done').id });
    at('2026-11-19T15:00:00Z');
    expect(await typesFor(cris, card.id)).toContain('due_soon');
    at('2026-11-23T15:00:00Z');
    expect(await typesFor(cris, card.id)).toContain('late');
    expect(await typesFor(cris, done.id)).toEqual(['assigned']);
  });
});

describe('live notifications', () => {
  it('reaches the person on any page, and unsubscribe leaves the board', async () => {
    const base = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const host = base.replace('http://', '');
    const ws = new WebSocket(`ws://${host}/ws`, { headers: { cookie: `pista_sid=${cris.cookie}`, origin: base } });
    const msgs = [];
    ws.on('message', (m) => msgs.push(JSON.parse(m.toString())));
    await new Promise((r) => ws.on('open', r));
    const wait = async (pred) => {
      for (let i = 0; i < 40; i++) { const m = msgs.find(pred); if (m) return m; await new Promise((r) => setTimeout(r, 25)); }
      throw new Error('timeout');
    };
    // Not subscribed to any board, still gets the notification.
    await newCard(carla, { assigneeId: cris.user.id, title: 'Para Cristian' });
    const n = await wait((m) => m.type === 'notification');
    expect(n.notification).toMatchObject({ type: 'assigned', data: { cardTitle: 'Para Cristian' } });

    ws.send(JSON.stringify({ type: 'subscribe', boardId }));
    await wait((m) => m.type === 'presence' && m.users.length === 1);
    ws.send(JSON.stringify({ type: 'unsubscribe' }));
    await new Promise((r) => setTimeout(r, 100));
    msgs.length = 0;
    await newCard(carla, { title: 'Ya no estoy en el tablero' });
    await new Promise((r) => setTimeout(r, 150));
    expect(msgs.some((m) => m.type === 'event')).toBe(false);
    ws.terminate();
  });
});

describe('admin label on the board list', () => {
  it('shows "admin" for boards the admin sees without being a member', async () => {
    const [b] = (await admin.get('/api/boards')).body;
    expect(b.myRole).toBe('admin');
    expect((await carla.get('/api/boards')).body[0].myRole).toBe('owner');
  });
});

describe('daily backup', () => {
  it('writes a consistent copy once per day and keeps only the newest N', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pista-bk-'));
    for (const d of ['2026-11-01', '2026-11-02', '2026-11-03']) writeFileSync(join(dir, `pista-${d}.db`), '');
    writeFileSync(join(dir, 'otro-archivo.txt'), 'no tocar');
    const file = backupNow(ctx.db, { dir, keep: 2, date: '2026-11-22' });
    expect(file).toContain('pista-2026-11-22.db');
    expect(backupNow(ctx.db, { dir, keep: 2, date: '2026-11-22' })).toBeNull();
    expect(readdirSync(dir).sort()).toEqual(['otro-archivo.txt', 'pista-2026-11-03.db', 'pista-2026-11-22.db']);
    const copy = new DatabaseSync(file);
    expect(copy.prepare('SELECT name FROM boards').get().name).toBe('Portal del Cliente');
    copy.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('the scheduler only alerts in working hours and backs up after the set hour', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pista-sch-'));
    let checks = 0;
    const s = createScheduler({
      service: { runSlaCheck: () => { checks++; return 0; } }, db: ctx.db, timeZone: 'America/Lima',
      backup: { dir, keep: 30, hour: 3 },
    });
    expect(s.tick(new Date('2026-11-23T07:00:00Z'))).toMatchObject({ alerts: 0, backup: null }); // 02:00 Lima: nada
    expect(s.tick(new Date('2026-11-23T09:00:00Z')).backup).toContain('pista-2026-11-23.db'); // 04:00: respaldo
    expect(checks).toBe(0);
    expect(s.tick(new Date('2026-11-23T15:00:00Z')).backup).toBeNull(); // 10:00: alertas, respaldo ya hecho
    expect(checks).toBe(1);
    s.tick(new Date('2026-11-24T02:00:00Z')); // 21:00 Lima: fuera de horario
    expect(checks).toBe(1);
    rmSync(dir, { recursive: true, force: true });
  });
});

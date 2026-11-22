import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import WebSocket from 'ws';
import { makeApp, setupAdmin, addMember, createBoard, colByName } from './helpers.js';

let ctx, base, admin, carla, cris, board, boardId;
const sockets = [];

/** Opens a WebSocket as a logged-in client and collects its messages. */
function connect(c, { origin } = {}) {
  const host = base.replace('http://', '');
  const ws = new WebSocket(`ws://${host}/ws`, {
    headers: { cookie: `pista_sid=${c.cookie}`, origin: origin ?? `http://${host}` },
  });
  sockets.push(ws);
  const messages = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    messages.push(msg);
    for (const w of [...waiters]) {
      if (w.pred(msg)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
    }
  });
  const closed = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
  return {
    ws, messages, closed,
    opened: new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); }),
    send: (m) => ws.send(JSON.stringify(m)),
    waitFor(pred, ms = 2000) {
      const found = messages.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error('timeout waiting for message')), ms);
      });
    },
  };
}

async function subscribed(c, lastSeq) {
  const conn = connect(c);
  await conn.opened;
  conn.send({ type: 'subscribe', boardId, lastSeq });
  await conn.waitFor((m) => m.type === 'subscribed');
  return conn;
}

beforeEach(async () => {
  ctx = await makeApp({ heartbeatMs: 60_000 });
  base = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  admin = await setupAdmin(ctx.app);
  carla = await addMember(ctx.app, admin, { name: 'Carla Andrade', email: 'carla@example.com' });
  cris = await addMember(ctx.app, admin, { name: 'Cristian Torres', email: 'cristian@example.com' });
  board = await createBoard(carla);
  boardId = board.board.id;
  await carla.put(`/api/boards/${boardId}/members/${cris.user.id}`, { role: 'editor' });
});
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await ctx.app.close();
});

describe('realtime', () => {
  it('rejects connections without a session or from another origin', async () => {
    const anon = connect({ cookie: 'nada' });
    expect(await anon.closed).toBe(4401);
    const evil = connect(carla, { origin: 'http://evil.example' });
    expect(await evil.closed).toBe(4403);
  });

  it('sends a moved card to everyone on the board, including who moved it', async () => {
    const a = await subscribed(carla);
    const b = await subscribed(cris);
    const card = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'Plantillas' })).body;
    const created = await b.waitFor((m) => m.type === 'event' && m.event.type === 'card.created');
    expect(created.event.data.card).toMatchObject({ id: card.id, code: 'PC-1' });
    expect(created.event.by).toBe(carla.user.id);

    const inProgress = colByName(board, 'In Progress');
    const t0 = Date.now();
    await cris.post(`/api/cards/${card.id}/move`, { columnId: inProgress.id, index: 0 });
    const moved = await a.waitFor((m) => m.type === 'event' && m.event.type === 'card.moved');
    expect(Date.now() - t0).toBeLessThan(500);
    expect(moved.event.data.card.columnId).toBe(inProgress.id);
    expect(moved.event.data.fromColumnId).toBe(colByName(board, 'Backlog').id);
    expect(moved.event.by).toBe(cris.user.id);
    await b.waitFor((m) => m.type === 'event' && m.event.type === 'card.moved');
  });

  it('does not leak events to people on other boards', async () => {
    const other = await createBoard(cris, 'Almacén', 'ALM');
    const spy = connect(cris);
    await spy.opened;
    spy.send({ type: 'subscribe', boardId: other.board.id });
    await spy.waitFor((m) => m.type === 'subscribed');
    await carla.post(`/api/boards/${boardId}/cards`, { title: 'Secreto' });
    await new Promise((r) => setTimeout(r, 150));
    expect(spy.messages.some((m) => m.type === 'event')).toBe(false);
  });

  it('refuses to subscribe to a board without access', async () => {
    const outsider = await addMember(ctx.app, admin, { name: 'Sara Mendoza', email: 'sara@example.com' });
    const conn = connect(outsider);
    await conn.opened;
    conn.send({ type: 'subscribe', boardId });
    expect(await conn.waitFor((m) => m.type === 'access-revoked')).toMatchObject({ boardId });
  });

  it('shows presence and who is dragging which card', async () => {
    const a = await subscribed(carla);
    await subscribed(cris);
    const both = await a.waitFor((m) => m.type === 'presence' && m.users.length === 2);
    expect(both.users.map((u) => u.initials).sort()).toEqual(['CA', 'CT']);

    const card = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'X' })).body;
    a.send({ type: 'drag', cardId: card.id });
    const dragging = await a.waitFor((m) => m.type === 'presence' && m.dragging.length === 1);
    expect(dragging.dragging).toEqual([{ cardId: card.id, userId: carla.user.id }]);
    a.send({ type: 'drag', cardId: null });
    await a.waitFor((m) => m.type === 'presence' && m.dragging.length === 0 && m !== dragging);
  });

  it('updates presence when someone leaves', async () => {
    const a = await subscribed(carla);
    const b = await subscribed(cris);
    await a.waitFor((m) => m.type === 'presence' && m.users.length === 2);
    a.messages.length = 0;
    b.ws.close();
    const after = await a.waitFor((m) => m.type === 'presence' && m.users.length === 1);
    expect(after.users[0].id).toBe(carla.user.id);
  });

  it('replays missed events after a reconnect', async () => {
    const snapshot = (await carla.get(`/api/boards/${boardId}`)).body;
    await cris.post(`/api/boards/${boardId}/cards`, { title: 'Mientras no estaba 1' });
    await cris.post(`/api/boards/${boardId}/cards`, { title: 'Mientras no estaba 2' });
    const conn = await subscribed(carla, snapshot.lastSeq);
    const sub = conn.messages.find((m) => m.type === 'subscribed');
    expect(sub.events.map((e) => e.data.card.title)).toEqual(['Mientras no estaba 1', 'Mientras no estaba 2']);
    expect(sub.events[0].seq).toBeGreaterThan(snapshot.lastSeq);
  });

  it('kicks a member out of the board room when removed', async () => {
    const b = await subscribed(cris);
    await carla.del(`/api/boards/${boardId}/members/${cris.user.id}`);
    await b.waitFor((m) => m.type === 'access-revoked');
    b.messages.length = 0;
    await carla.post(`/api/boards/${boardId}/cards`, { title: 'Ya no lo ves' });
    await new Promise((r) => setTimeout(r, 150));
    expect(b.messages.some((m) => m.type === 'event')).toBe(false);
  });

  it('broadcasts configuration changes (columns) to the board', async () => {
    const b = await subscribed(cris);
    await carla.post(`/api/boards/${boardId}/columns`, { name: 'QA', index: 5 });
    const cfg = await b.waitFor((m) => m.type === 'event' && m.event.type === 'config');
    expect(cfg.event.data.columns.map((c) => c.name)).toContain('QA');
  });

  it('closes the sockets of a deactivated user', async () => {
    const b = await subscribed(cris);
    await admin.patch(`/api/users/${cris.user.id}`, { active: false });
    expect(await b.closed).toBe(4401);
  });

  it('answers ping and rejects malformed messages', async () => {
    const conn = connect(carla);
    await conn.opened;
    conn.send({ type: 'ping' });
    await conn.waitFor((m) => m.type === 'pong');
    conn.ws.send('no es json');
    await conn.waitFor((m) => m.type === 'error');
  });
});

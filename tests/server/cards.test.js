import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeApp, setupAdmin, addMember, createBoard, colByName } from './helpers.js';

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

const titlesIn = async (columnName) => {
  const b = (await carla.get(`/api/boards/${boardId}`)).body;
  const col = colByName(b, columnName);
  return b.cards.filter((c) => c.columnId === col.id).sort((a, b2) => (a.position < b2.position ? -1 : 1)).map((c) => c.title);
};

describe('cards', () => {
  it('creates cards with sequential codes, default type, requester = creator', async () => {
    const a = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'Integración ManyChat' })).body;
    const b = (await cris.post(`/api/boards/${boardId}/cards`, { title: 'Control de acceso', priority: 'urgent' })).body;
    expect(a).toMatchObject({ code: 'PC-1', number: 1, priority: 'medium', requesterId: carla.user.id, assigneeId: null, version: 1 });
    expect(a.typeId).toBe(board.types[0].id);
    expect(a.columnId).toBe(colByName(board, 'Backlog').id);
    expect(b).toMatchObject({ code: 'PC-2', priority: 'urgent', requesterId: cris.user.id });
  });

  it('sets all fields and validates them', async () => {
    const label = (await carla.post(`/api/boards/${boardId}/labels`, { name: 'Pagos', color: '#2F4FE0' })).body;
    const r = await carla.post(`/api/boards/${boardId}/cards`, {
      title: '  Pagos en línea  ', description: 'Evaluar pasarelas', priority: 'high', typeId: board.types[2].id,
      requesterId: carla.user.id, assigneeId: cris.user.id, dueDate: '2026-12-15', labelIds: [label.id, label.id],
      columnId: colByName(board, 'Refinement').id,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      title: 'Pagos en línea', priority: 'high', assigneeId: cris.user.id, dueDate: '2026-12-15', labelIds: [label.id],
    });

    const bad = [
      { title: '' }, { title: 'x', priority: 'altísima' }, { title: 'x', dueDate: '15/12/2026' },
      { title: 'x', typeId: 99999 }, { title: 'x', labelIds: [99999] }, { title: 'x', columnId: 99999 },
      { title: 'x'.repeat(201) },
    ];
    for (const body of bad) expect((await carla.post(`/api/boards/${boardId}/cards`, body)).status, JSON.stringify(body)).toBe(400);
  });

  it('only allows people with board access as requester or assignee', async () => {
    const outsider = await addMember(ctx.app, admin, { name: 'Sara Mendoza', email: 'sara@example.com' });
    const r = await carla.post(`/api/boards/${boardId}/cards`, { title: 'x', assigneeId: outsider.user.id });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('El responsable debe tener acceso al tablero.');
    // Admins have access to every board.
    expect((await carla.post(`/api/boards/${boardId}/cards`, { title: 'x', assigneeId: admin.user.id })).status).toBe(200);
    // "people" lists exactly who can be picked: members + admins, not outsiders.
    const people = (await carla.get(`/api/boards/${boardId}`)).body.people.map((p) => p.name);
    expect(people).toEqual(['Carla Andrade', 'Cristian Torres', 'Erick Sánchez']);
  });

  it('updates a card and bumps its version', async () => {
    const card = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'A' })).body;
    const r = await cris.patch(`/api/cards/${card.id}`, { title: 'B', assigneeId: cris.user.id, dueDate: null });
    expect(r.body).toMatchObject({ title: 'B', assigneeId: cris.user.id, version: 2 });
    expect((await cris.patch(`/api/cards/${card.id}`, { title: '' })).status).toBe(400);
  });

  it('moves cards between columns and reorders inside a column', async () => {
    for (const t of ['A', 'B', 'C']) await carla.post(`/api/boards/${boardId}/cards`, { title: t });
    expect(await titlesIn('Backlog')).toEqual(['A', 'B', 'C']);
    const cards = (await carla.get(`/api/boards/${boardId}`)).body.cards;
    const [a, , c] = ['A', 'B', 'C'].map((t) => cards.find((x) => x.title === t));

    await carla.post(`/api/cards/${c.id}/move`, { columnId: colByName(board, 'Backlog').id, index: 0 });
    expect(await titlesIn('Backlog')).toEqual(['C', 'A', 'B']);

    const moved = await cris.post(`/api/cards/${a.id}/move`, { columnId: colByName(board, 'In Progress').id, index: 0 });
    expect(moved.status).toBe(200);
    expect(moved.body.version).toBe(2);
    expect(moved.body.enteredColumnAt >= a.enteredColumnAt).toBe(true);
    expect(await titlesIn('Backlog')).toEqual(['C', 'B']);
    expect(await titlesIn('In Progress')).toEqual(['A']);

    // Index past the end appends; negative is rejected.
    expect((await cris.post(`/api/cards/${c.id}/move`, { columnId: colByName(board, 'In Progress').id, index: 99 })).status).toBe(200);
    expect(await titlesIn('In Progress')).toEqual(['A', 'C']);
    expect((await cris.post(`/api/cards/${c.id}/move`, { columnId: colByName(board, 'Review').id, index: -1 })).status).toBe(400);
  });

  it('keeps entered-column time when reordering in the same column', async () => {
    const a = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'A' })).body;
    await carla.post(`/api/boards/${boardId}/cards`, { title: 'B' });
    const r = await carla.post(`/api/cards/${a.id}/move`, { columnId: a.columnId, index: 1 });
    expect(r.body.enteredColumnAt).toBe(a.enteredColumnAt);
  });

  it('blocks moves into a full column in block mode, but only warns in warn mode', async () => {
    const review = colByName(board, 'Review');
    await carla.patch(`/api/columns/${review.id}`, { wipLimit: 1, wipMode: 'block' });
    const a = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'A' })).body;
    const b = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'B' })).body;
    expect((await carla.post(`/api/cards/${a.id}/move`, { columnId: review.id, index: 0 })).status).toBe(200);
    const blocked = await carla.post(`/api/cards/${b.id}/move`, { columnId: review.id, index: 0 });
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'wip_limit', error: 'Review llegó a su límite de 1 tarjetas. Termina o mueve una antes de agregar otra.' });
    // Reordering inside the full column is still allowed.
    expect((await carla.post(`/api/cards/${a.id}/move`, { columnId: review.id, index: 0 })).status).toBe(200);
    // Creating directly in it is blocked too.
    expect((await carla.post(`/api/boards/${boardId}/cards`, { title: 'C', columnId: review.id })).status).toBe(409);

    await carla.patch(`/api/columns/${review.id}`, { wipMode: 'warn' });
    expect((await carla.post(`/api/cards/${b.id}/move`, { columnId: review.id, index: 0 })).status).toBe(200);
  });

  it('rejects moving to a column of another board', async () => {
    const other = await createBoard(carla, 'Otro', 'OT');
    const a = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'A' })).body;
    expect((await carla.post(`/api/cards/${a.id}/move`, { columnId: other.columns[0].id, index: 0 })).status).toBe(400);
  });

  it('deletes cards; numbers are not reused', async () => {
    const a = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'A' })).body;
    expect((await cris.del(`/api/cards/${a.id}`)).status).toBe(200);
    expect((await cris.patch(`/api/cards/${a.id}`, { title: 'x' })).status).toBe(404);
    const b = (await carla.post(`/api/boards/${boardId}/cards`, { title: 'B' })).body;
    expect(b.code).toBe('PC-2');
  });

  it('counts cards per stage in the board list', async () => {
    await carla.post(`/api/boards/${boardId}/cards`, { title: 'A' });
    await carla.post(`/api/boards/${boardId}/cards`, { title: 'B', columnId: colByName(board, 'In Progress').id });
    await carla.post(`/api/boards/${boardId}/cards`, { title: 'C', columnId: colByName(board, 'Done').id });
    const [listed] = (await carla.get('/api/boards')).body;
    expect(listed).toMatchObject({ counts: { todo: 1, doing: 1, done: 1 }, total: 3, myRole: 'owner' });
  });
});

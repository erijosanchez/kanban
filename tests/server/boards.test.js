import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeApp, setupAdmin, addMember, createBoard, colByName } from './helpers.js';

let ctx, admin, carla;
beforeEach(async () => {
  ctx = await makeApp();
  admin = await setupAdmin(ctx.app);
  carla = await addMember(ctx.app, admin, { name: 'Carla Andrade', email: 'carla@example.com' });
});
afterEach(async () => { await ctx.app.close(); });

describe('boards', () => {
  it('creates a board with the default English columns and development card types', async () => {
    const board = await createBoard(carla);
    expect(board.board).toMatchObject({ name: 'Portal del Cliente', prefix: 'PC', archived: false });
    expect(board.columns.map((c) => c.name)).toEqual(['Backlog', 'Refinement', 'Selected', 'In Progress', 'Review', 'Done']);
    expect(colByName(board, 'In Progress')).toMatchObject({ wipLimit: 5, countsAs: 'doing', slaDays: 5, wipMode: 'warn' });
    expect(colByName(board, 'Done').countsAs).toBe('done');
    expect(board.types.map((t) => t.name)).toEqual(['Historia', 'Tarea', 'Spike', 'Defecto']);
    expect(board.myRole).toBe('owner');
    expect(board.members).toEqual([expect.objectContaining({ name: 'Carla Andrade', role: 'owner' })]);
  });

  it('validates name and prefix and keeps prefixes unique', async () => {
    expect((await carla.post('/api/boards', { name: '', prefix: 'AB' })).status).toBe(400);
    expect((await carla.post('/api/boards', { name: 'X', prefix: '1A' })).status).toBe(400);
    expect((await carla.post('/api/boards', { name: 'X', prefix: 'A' })).status).toBe(400);
    await createBoard(carla, 'Uno', 'pc');
    expect((await carla.post('/api/boards', { name: 'Dos', prefix: 'PC' })).status).toBe(409);
  });

  it('lists only boards the user belongs to; admins see all', async () => {
    await createBoard(carla, 'Portal', 'PC');
    await createBoard(admin, 'Almacén', 'ALM');
    expect((await carla.get('/api/boards')).body.map((b) => b.prefix)).toEqual(['PC']);
    expect((await admin.get('/api/boards')).body.map((b) => b.prefix).sort()).toEqual(['ALM', 'PC']);
  });

  it('hides boards from non-members', async () => {
    const board = await createBoard(admin, 'Almacén', 'ALM');
    expect((await carla.get(`/api/boards/${board.board.id}`)).status).toBe(404);
  });

  it('owners rename and archive', async () => {
    const { board } = await createBoard(carla);
    const r = await carla.patch(`/api/boards/${board.id}`, { name: 'Portal v2', archived: true });
    expect(r.body.board).toMatchObject({ name: 'Portal v2', archived: true });
  });
});

describe('columns', () => {
  let board;
  beforeEach(async () => { board = await createBoard(carla); });

  it('adds a column at a position, renames it and sets limits', async () => {
    const r = await carla.post(`/api/boards/${board.board.id}/columns`, { name: 'QA', index: 5, wipLimit: 3, wipMode: 'block' });
    expect(r.status).toBe(200);
    const after = (await carla.get(`/api/boards/${board.board.id}`)).body;
    expect(after.columns.map((c) => c.name)).toEqual(['Backlog', 'Refinement', 'Selected', 'In Progress', 'Review', 'QA', 'Done']);
    const upd = await carla.patch(`/api/columns/${r.body.id}`, { name: 'Testing', wipLimit: null, slaDays: 2, countsAs: 'doing' });
    expect(upd.body).toMatchObject({ name: 'Testing', wipLimit: null, slaDays: 2, wipMode: 'block' });
  });

  it('reorders columns by index', async () => {
    const done = colByName(board, 'Done');
    await carla.patch(`/api/columns/${done.id}`, { index: 0 });
    const after = (await carla.get(`/api/boards/${board.board.id}`)).body;
    expect(after.columns.map((c) => c.name)[0]).toBe('Done');
    const backlog = colByName(board, 'Backlog');
    await carla.patch(`/api/columns/${backlog.id}`, { index: 5 });
    const again = (await carla.get(`/api/boards/${board.board.id}`)).body;
    expect(again.columns.map((c) => c.name)).toEqual(['Done', 'Refinement', 'Selected', 'In Progress', 'Review', 'Backlog']);
  });

  it('validates limits', async () => {
    const col = colByName(board, 'Review');
    expect((await carla.patch(`/api/columns/${col.id}`, { wipLimit: 0 })).status).toBe(400);
    expect((await carla.patch(`/api/columns/${col.id}`, { wipLimit: 2.5 })).status).toBe(400);
    expect((await carla.patch(`/api/columns/${col.id}`, { wipMode: 'x' })).status).toBe(400);
    expect((await carla.patch(`/api/columns/${col.id}`, { slaDays: 0 })).status).toBe(400);
  });

  it('deletes an empty column directly, and asks where to move cards otherwise', async () => {
    const selected = colByName(board, 'Selected');
    expect((await carla.del(`/api/columns/${selected.id}`)).status).toBe(200);

    const refinement = colByName(board, 'Refinement');
    const backlog = colByName(board, 'Backlog');
    const card = (await carla.post(`/api/boards/${board.board.id}/cards`, { title: 'A', columnId: refinement.id })).body;
    const noTarget = await carla.del(`/api/columns/${refinement.id}`);
    expect(noTarget.status).toBe(400);
    expect(noTarget.body.code).toBe('move_required');
    expect((await carla.del(`/api/columns/${refinement.id}?moveTo=${backlog.id}`)).status).toBe(200);

    const after = (await carla.get(`/api/boards/${board.board.id}`)).body;
    expect(after.columns.map((c) => c.name)).toEqual(['Backlog', 'In Progress', 'Review', 'Done']);
    expect(after.cards.find((c) => c.id === card.id).columnId).toBe(backlog.id);
  });

  it('never deletes the last column', async () => {
    const cols = board.columns;
    for (const c of cols.slice(1)) await carla.del(`/api/columns/${c.id}`);
    expect((await carla.del(`/api/columns/${cols[0].id}`)).status).toBe(409);
  });
});

describe('types and labels', () => {
  let board;
  beforeEach(async () => { board = await createBoard(carla); });

  it('manages card types; deleting one clears it from cards', async () => {
    const t = await carla.post(`/api/boards/${board.board.id}/types`, { name: 'Mejora', color: '#123456' });
    expect(t.status).toBe(200);
    expect((await carla.post(`/api/boards/${board.board.id}/types`, { name: 'X', color: 'red' })).status).toBe(400);
    expect((await carla.patch(`/api/types/${t.body.id}`, { name: 'Mejora UX' })).body.name).toBe('Mejora UX');
    const card = (await carla.post(`/api/boards/${board.board.id}/cards`, { title: 'A', typeId: t.body.id })).body;
    await carla.del(`/api/types/${t.body.id}`);
    const after = (await carla.get(`/api/boards/${board.board.id}`)).body;
    expect(after.types.map((x) => x.name)).not.toContain('Mejora UX');
    expect(after.cards.find((c) => c.id === card.id).typeId).toBeNull();
  });

  it('manages labels; deleting one removes it from cards', async () => {
    const l = (await carla.post(`/api/boards/${board.board.id}/labels`, { name: 'Pagos', color: '#2F4FE0' })).body;
    const card = (await carla.post(`/api/boards/${board.board.id}/cards`, { title: 'A', labelIds: [l.id] })).body;
    expect(card.labelIds).toEqual([l.id]);
    expect((await carla.patch(`/api/labels/${l.id}`, { color: '#000000' })).body.color).toBe('#000000');
    await carla.del(`/api/labels/${l.id}`);
    const after = (await carla.get(`/api/boards/${board.board.id}`)).body;
    expect(after.labels).toEqual([]);
    expect(after.cards[0].labelIds).toEqual([]);
  });
});

describe('members and permissions', () => {
  let board, cris;
  beforeEach(async () => {
    board = await createBoard(carla);
    cris = await addMember(ctx.app, admin, { name: 'Cristian Torres', email: 'cristian@example.com' });
  });

  it('owners add members with roles; viewers can read but not edit', async () => {
    const id = board.board.id;
    expect((await cris.get(`/api/boards/${id}`)).status).toBe(404);
    const r = await carla.put(`/api/boards/${id}/members/${cris.user.id}`, { role: 'viewer' });
    expect(r.status).toBe(200);
    expect((await cris.get(`/api/boards/${id}`)).body.myRole).toBe('viewer');
    expect((await cris.post(`/api/boards/${id}/cards`, { title: 'X' })).status).toBe(403);

    await carla.put(`/api/boards/${id}/members/${cris.user.id}`, { role: 'editor' });
    expect((await cris.post(`/api/boards/${id}/cards`, { title: 'X' })).status).toBe(200);
    // Editors cannot change configuration.
    expect((await cris.post(`/api/boards/${id}/columns`, { name: 'Y' })).status).toBe(403);
    expect((await cris.put(`/api/boards/${id}/members/${cris.user.id}`, { role: 'owner' })).status).toBe(403);
  });

  it('keeps at least one owner', async () => {
    const id = board.board.id;
    expect((await carla.put(`/api/boards/${id}/members/${carla.user.id}`, { role: 'editor' })).status).toBe(409);
    expect((await carla.del(`/api/boards/${id}/members/${carla.user.id}`)).status).toBe(409);
    await carla.put(`/api/boards/${id}/members/${cris.user.id}`, { role: 'owner' });
    expect((await carla.put(`/api/boards/${id}/members/${carla.user.id}`, { role: 'editor' })).status).toBe(200);
  });

  it('removing a member revokes access', async () => {
    const id = board.board.id;
    await carla.put(`/api/boards/${id}/members/${cris.user.id}`, { role: 'editor' });
    await carla.del(`/api/boards/${id}/members/${cris.user.id}`);
    expect((await cris.get(`/api/boards/${id}`)).status).toBe(404);
  });
});

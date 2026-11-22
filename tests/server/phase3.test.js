import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, setupAdmin, addMember, createBoard, colByName } from './helpers.js';

describe('serving the web app', () => {
  it('serves files built after start, falls back to index.html for app routes, and 404s unknown API routes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pista-web-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Pista</title>');
    const { app } = await makeApp({ staticDir: dir });
    writeFileSync(join(dir, 'nuevo-123.js'), 'console.log(1)'); // a rebuild after start
    expect((await app.inject({ url: '/nuevo-123.js' })).statusCode).toBe(200);
    const page = await app.inject({ url: '/b/7/metricas' });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<title>Pista</title>');
    const api = await app.inject({ url: '/api/no-existe' });
    expect(api.statusCode).toBe(404);
    expect(api.json().code).toBe('not_found');
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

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

describe('board templates', () => {
  async function customize() {
    await carla.post(`/api/boards/${boardId}/columns`, { name: 'QA', index: 5, wipLimit: 2, wipMode: 'block', countsAs: 'doing', slaDays: 1 });
    await carla.del(`/api/columns/${colByName(board, 'Selected').id}`);
    await carla.post(`/api/boards/${boardId}/types`, { name: 'Mejora', color: '#123456' });
    await carla.post(`/api/boards/${boardId}/labels`, { name: 'Pagos', color: '#2F4FE0' });
    await carla.patch(`/api/boards/${boardId}`, { priorityPct: { urgent: 40, high: 100, medium: 100, low: 100 }, workDays: [1, 2, 3, 4, 5, 6], holidays: [{ date: '2026-12-25', name: 'Navidad' }] });
    await carla.post(`/api/boards/${boardId}/cards`, { title: 'No debe copiarse' });
  }

  it('saves a board setup and creates new boards from it, without cards or members', async () => {
    await customize();
    const t = await carla.post(`/api/boards/${boardId}/template`, { name: 'Desarrollo de apps' });
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({
      name: 'Desarrollo de apps',
      columns: ['Backlog', 'Refinement', 'In Progress', 'Review', 'QA', 'Done'],
      types: ['Historia', 'Tarea', 'Spike', 'Defecto', 'Mejora'],
      labels: ['Pagos'],
    });

    // Anyone can use it.
    expect((await cris.get('/api/templates')).body.map((x) => x.name)).toEqual(['Desarrollo de apps']);
    const nb = await cris.post('/api/boards', { name: 'App Almacén', prefix: 'ALM', templateId: t.body.id });
    expect(nb.status).toBe(200);
    expect(nb.body.columns.map((c) => c.name)).toEqual(['Backlog', 'Refinement', 'In Progress', 'Review', 'QA', 'Done']);
    expect(colByName(nb.body, 'QA')).toMatchObject({ wipLimit: 2, wipMode: 'block', countsAs: 'doing', slaDays: 1 });
    expect(nb.body.labels.map((l) => l.name)).toEqual(['Pagos']);
    expect(nb.body.board).toMatchObject({ priorityPct: { urgent: 40 }, workDays: [1, 2, 3, 4, 5, 6], holidays: [{ date: '2026-12-25', name: 'Navidad' }] });
    expect(nb.body.cards).toEqual([]);
    expect(nb.body.members.map((m) => m.name)).toEqual(['Cristian Torres']);
  });

  it('only owners save templates; names are unique; creator or admin deletes', async () => {
    expect((await cris.post(`/api/boards/${boardId}/template`, { name: 'X' })).status).toBe(403);
    const t = (await carla.post(`/api/boards/${boardId}/template`, { name: 'Base' })).body;
    expect((await carla.post(`/api/boards/${boardId}/template`, { name: 'base' })).status).toBe(409);
    expect((await carla.post(`/api/boards/${boardId}/template`, { name: ' ' })).status).toBe(400);
    expect((await cris.del(`/api/templates/${t.id}`)).status).toBe(403);
    expect((await admin.del(`/api/templates/${t.id}`)).status).toBe(200);
    expect((await carla.get('/api/templates')).body).toEqual([]);
    expect((await carla.post('/api/boards', { name: 'Y', prefix: 'YY', templateId: t.id })).status).toBe(400);
  });
});

describe('metrics', () => {
  const NOW = new Date('2026-11-25T17:00:00Z'); // miércoles, 12:00 en Lima
  const ts = (iso) => new Date(iso).toISOString();

  /** Creates a card and replays a timeline: [[columnName, isoTime], ...] (first = creation). */
  async function cardWithTimeline(title, steps) {
    const [first, ...moves] = steps;
    const card = (await carla.post(`/api/boards/${boardId}/cards`, { title, columnId: colByName(board, first[0]).id })).body;
    ctx.db.prepare('UPDATE cards SET created_at = ?, entered_column_at = ? WHERE id = ?').run(ts(first[1]), ts(first[1]), card.id);
    ctx.db.prepare("UPDATE activity SET created_at = ? WHERE card_id = ? AND type = 'card.created'").run(ts(first[1]), card.id);
    for (const [col, at] of moves) {
      await carla.post(`/api/cards/${card.id}/move`, { columnId: colByName(board, col).id, index: 0 });
      ctx.db.prepare("UPDATE activity SET created_at = ? WHERE seq = (SELECT MAX(seq) FROM activity WHERE card_id = ? AND type = 'card.moved')").run(ts(at), card.id);
      ctx.db.prepare('UPDATE cards SET entered_column_at = ? WHERE id = ?').run(ts(at), card.id);
    }
    return card;
  }

  it('computes WIP, throughput, lead and cycle time and weekly counts', async () => {
    // Finished: lead 10 d, cycle 4 d (done this week)
    await cardWithTimeline('A', [['Backlog', '2026-11-14T15:00:00Z'], ['In Progress', '2026-11-20T15:00:00Z'], ['Done', '2026-11-24T15:00:00Z']]);
    // Finished: lead 6 d, cycle 2 d (done last week)
    await cardWithTimeline('B', [['Backlog', '2026-11-12T15:00:00Z'], ['Review', '2026-11-16T15:00:00Z'], ['Done', '2026-11-18T15:00:00Z']]);
    // Finished straight from Backlog: lead 3 d, no cycle time (40 days ago → outside 30-day throughput)
    await cardWithTimeline('C', [['Backlog', '2026-10-13T15:00:00Z'], ['Done', '2026-10-16T15:00:00Z']]);
    // Open work
    await cardWithTimeline('D', [['Backlog', '2026-11-10T15:00:00Z'], ['In Progress', '2026-11-23T15:00:00Z']]);
    const e = await cardWithTimeline('E', [['Review', '2026-11-18T15:00:00Z']]);
    await carla.patch(`/api/cards/${e.id}`, { blocked: true, blockedReason: 'Esperando datos' });
    await cardWithTimeline('F', [['Backlog', '2026-11-24T15:00:00Z']]);

    const m = ctx.service.getMetrics({ ...carla.user, role: 'member' }, boardId, { at: NOW, weeks: 8 });
    expect(m).toMatchObject({ wip: 2, blocked: 1, throughput7: 1, throughput30: 2, finishedTotal: 3, sample: 3 });
    expect(m.leadMedian).toBe(6);
    expect(m.cycleMedian).toBe(2); // [2, 4] → nearest-rank median = 2
    expect(m.cycleP85).toBe(4);
    // E: 5 working days in Review (2 expected) → late.
    expect(m.late).toBe(1);

    expect(m.weekly).toHaveLength(8);
    expect(m.weekly.at(-1)).toEqual({ week: '2026-11-23', count: 1 });
    expect(m.weekly.at(-2)).toEqual({ week: '2026-11-16', count: 1 });
    // C finished 6 weeks ago: inside the 8-week chart, outside the 30-day throughput.
    expect(m.weekly.find((w) => w.week === '2026-10-12')).toEqual({ week: '2026-10-12', count: 1 });
    expect(m.weekly.reduce((s, w) => s + w.count, 0)).toBe(3);
  });

  it('reports how long cards have been waiting in each open column', async () => {
    await cardWithTimeline('D', [['In Progress', '2026-11-23T15:00:00Z']]); // 2 días hábiles
    await cardWithTimeline('G', [['In Progress', '2026-11-19T15:00:00Z']]); // jue → mié: 4 días hábiles
    const m = ctx.service.getMetrics(carla.user, boardId, { at: NOW });
    const ip = m.columns.find((c) => c.name === 'In Progress');
    expect(ip).toMatchObject({ count: 2, avgDays: 3, maxDays: 4, wipLimit: 5 });
    expect(m.columns.map((c) => c.name)).not.toContain('Done');
  });

  it('lists the latest finished cards and is available over the API to members only', async () => {
    await cardWithTimeline('A', [['Backlog', '2026-11-14T15:00:00Z'], ['Done', '2026-11-24T15:00:00Z']]);
    const r = await cris.get(`/api/boards/${boardId}/metrics`);
    expect(r.status).toBe(200);
    expect(r.body.recentFinished[0]).toMatchObject({ code: 'PC-1', title: 'A', lead: 10, cycle: null });
    const outsider = await addMember(ctx.app, admin, { name: 'Sara Mendoza', email: 'sara@example.com' });
    expect((await outsider.get(`/api/boards/${boardId}/metrics`)).status).toBe(404);
  });

  it('returns empty stats for a new board', async () => {
    const m = ctx.service.getMetrics(carla.user, boardId, { at: NOW });
    expect(m).toMatchObject({ wip: 0, throughput7: 0, leadMedian: null, cycleMedian: null, cycleP85: null, sample: 0, recentFinished: [] });
  });
});

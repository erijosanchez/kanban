import { describe, it, expect } from 'vitest';
import { generateKeyBetween } from 'fractional-indexing';
import {
  fromSnapshot, cardsInColumn, applyEvent, upsertCard, dropIndex, moveCardLocal, makeFilter,
  wipStatus, dueStatus, shortDate, suggestPrefix, localToday,
} from '../../web/src/lib/board-state.js';

const keys = (() => {
  const out = [];
  let k = null;
  for (let i = 0; i < 5; i++) { k = generateKeyBetween(k, null); out.push(k); }
  return out;
})();

const card = (id, columnId, position, extra = {}) => ({
  id, columnId, position, version: 1, title: `Card ${id}`, code: `PC-${id}`, typeId: 1,
  assigneeId: null, requesterId: 10, enteredColumnAt: '2026-11-01T00:00:00.000Z', ...extra,
});

const base = () => fromSnapshot({
  board: { id: 1, name: 'Portal', prefix: 'PC' },
  columns: [{ id: 100, name: 'Backlog' }, { id: 200, name: 'In Progress' }],
  types: [], labels: [], members: [], myRole: 'owner', lastSeq: 10,
  cards: [card(1, 100, keys[1]), card(2, 100, keys[0]), card(3, 100, keys[2]), card(4, 200, keys[0])],
});

describe('board state', () => {
  it('lists a column sorted by position', () => {
    expect(cardsInColumn(base(), 100).map((c) => c.id)).toEqual([2, 1, 3]);
    expect(cardsInColumn(base(), 100, (c) => c.id !== 1).map((c) => c.id)).toEqual([2, 3]);
  });

  it('applies card events and advances lastSeq', () => {
    let s = base();
    s = applyEvent(s, { seq: 11, type: 'card.moved', data: { card: card(1, 200, keys[1], { version: 2 }) } });
    expect(s.lastSeq).toBe(11);
    expect(cardsInColumn(s, 200).map((c) => c.id)).toEqual([4, 1]);
    s = applyEvent(s, { seq: 12, type: 'card.created', data: { card: card(5, 100, keys[3]) } });
    expect(s.cards).toHaveLength(5);
    s = applyEvent(s, { seq: 13, type: 'card.deleted', data: { id: 2 } });
    expect(s.cards.map((c) => c.id)).not.toContain(2);
  });

  it('ignores events already applied (duplicates or replays)', () => {
    const s = base();
    const same = applyEvent(s, { seq: 10, type: 'card.deleted', data: { id: 1 } });
    expect(same).toBe(s);
  });

  it('never replaces a card with an older version', () => {
    let s = upsertCard(base(), card(1, 200, keys[0], { version: 3 }));
    s = upsertCard(s, card(1, 100, keys[0], { version: 2 }));
    expect(s.cards.find((c) => c.id === 1)).toMatchObject({ columnId: 200, version: 3 });
  });

  it('applies config events', () => {
    const s = applyEvent(base(), {
      seq: 11, type: 'config',
      data: { board: { id: 1, name: 'Nuevo' }, columns: [{ id: 100, name: 'Backlog' }], types: [{ id: 9 }], labels: [], members: [] },
    });
    expect(s.board.name).toBe('Nuevo');
    expect(s.columns).toHaveLength(1);
    expect(s.types).toEqual([{ id: 9 }]);
    expect(s.cards).toHaveLength(4);
  });

  it('computes drop index from the previous visible card', () => {
    const s = base();
    expect(dropIndex(s, 4, 100, null)).toBe(0);
    expect(dropIndex(s, 4, 100, 2)).toBe(1);
    expect(dropIndex(s, 4, 100, 3)).toBe(3);
    // Reordering within the same column ignores the moved card itself.
    expect(dropIndex(s, 2, 100, 3)).toBe(2);
  });

  it('moves a card locally to the right spot (optimistic)', () => {
    let s = moveCardLocal(base(), 4, 100, 1);
    expect(cardsInColumn(s, 100).map((c) => c.id)).toEqual([2, 4, 1, 3]);
    expect(s.cards.find((c) => c.id === 4).version).toBe(1);
    expect(s.cards.find((c) => c.id === 4).enteredColumnAt).not.toBe('2026-11-01T00:00:00.000Z');
    s = moveCardLocal(s, 2, 100, 3);
    expect(cardsInColumn(s, 100).map((c) => c.id)).toEqual([4, 1, 3, 2]);
    expect(cardsInColumn(s, 200)).toEqual([]);
  });

  it('keeps entered-column time when reordering in place', () => {
    const s = moveCardLocal(base(), 2, 100, 2);
    expect(s.cards.find((c) => c.id === 2).enteredColumnAt).toBe('2026-11-01T00:00:00.000Z');
  });
});

describe('filters', () => {
  const cards = [
    card(1, 100, 'a0', { typeId: 1, assigneeId: 7, title: 'Pagos en línea' }),
    card(2, 100, 'a1', { typeId: 2, requesterId: 7, title: 'Control de acceso' }),
    card(3, 100, 'a2', { typeId: 2, title: 'Portada' }),
  ];
  const run = (f) => cards.filter(makeFilter(f)).map((c) => c.id);

  it('returns null when nothing is filtered', () => {
    expect(makeFilter({})).toBeNull();
  });
  it('filters by type, by "my cards" and by text or code', () => {
    expect(run({ typeIds: [2] })).toEqual([2, 3]);
    expect(run({ mine: true, userId: 7 })).toEqual([1, 2]);
    expect(run({ text: 'PAGOS' })).toEqual([1]);
    expect(run({ text: 'pc-3' })).toEqual([3]);
    expect(run({ typeIds: [2], mine: true, userId: 7 })).toEqual([2]);
  });
  it('filters by assignee (0 = unassigned) and by label', () => {
    const withLabels = cards.map((c, i) => ({ ...c, labelIds: i === 2 ? [9] : [] }));
    const r = (f) => withLabels.filter(makeFilter(f)).map((c) => c.id);
    expect(r({ assigneeId: 7 })).toEqual([1]);
    expect(r({ assigneeId: 0 })).toEqual([2, 3]);
    expect(r({ labelId: 9 })).toEqual([3]);
    expect(r({ labelId: 9, assigneeId: 7 })).toEqual([]);
  });
});

describe('helpers', () => {
  it('reports WIP status', () => {
    expect(wipStatus(3, null)).toBeNull();
    expect(wipStatus(3, 5)).toBeNull();
    expect(wipStatus(5, 5)).toBe('full');
    expect(wipStatus(6, 5)).toBe('over');
  });
  it('reports due date status', () => {
    expect(dueStatus(null, '2026-11-22')).toBeNull();
    expect(dueStatus('2026-11-21', '2026-11-22')).toBe('overdue');
    expect(dueStatus('2026-11-22', '2026-11-22')).toBe('today');
    expect(dueStatus('2026-11-23', '2026-11-22')).toBe('soon');
    expect(dueStatus('2026-12-01', '2026-11-30')).toBe('soon');
    expect(dueStatus('2026-11-30', '2026-11-22')).toBeNull();
  });
  it('formats dates in Spanish', () => {
    expect(shortDate('2026-10-23')).toBe('23 oct');
    expect(localToday(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
  it('suggests board prefixes', () => {
    expect(suggestPrefix('Portal del Cliente')).toBe('PC');
    expect(suggestPrefix('App Almacén')).toBe('ALM');
    expect(suggestPrefix('Facturación electrónica')).toBe('FE');
    expect(suggestPrefix('')).toBe('');
  });
});

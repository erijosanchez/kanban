import { generateKeyBetween } from 'fractional-indexing';

/** Board state is an immutable plain object; every change returns a new one. */
export function fromSnapshot(snap) {
  return {
    board: snap.board,
    columns: snap.columns,
    types: snap.types,
    labels: snap.labels,
    members: snap.members,
    people: snap.people ?? [],
    cards: snap.cards,
    myRole: snap.myRole,
    lastSeq: snap.lastSeq,
  };
}

// Fractional keys sort by plain code-unit comparison (same as SQLite's BINARY collation).
const byPosition = (a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id - b.id);

export function cardsInColumn(state, columnId, predicate) {
  const list = state.cards.filter((c) => c.columnId === columnId && (!predicate || predicate(c)));
  return list.sort(byPosition);
}

/** Inserts or replaces a card unless we already hold a newer version. */
export function upsertCard(state, card) {
  const i = state.cards.findIndex((c) => c.id === card.id);
  if (i === -1) return { ...state, cards: [...state.cards, card] };
  if (state.cards[i].version > card.version) return state;
  const cards = state.cards.slice();
  cards[i] = card;
  return { ...state, cards };
}

export function removeCard(state, cardId) {
  return { ...state, cards: state.cards.filter((c) => c.id !== cardId) };
}

/** Applies a server event. Events at or below lastSeq were already applied and are ignored. */
export function applyEvent(state, event) {
  if (event.seq <= state.lastSeq) return state;
  let next = state;
  switch (event.type) {
    case 'card.created':
    case 'card.updated':
    case 'card.moved':
      next = upsertCard(state, event.data.card);
      break;
    case 'card.deleted':
      next = removeCard(state, event.data.id);
      break;
    case 'config': {
      const { board, columns, types, labels, members, people = state.people } = event.data;
      next = { ...state, board, columns, types, labels, members, people };
      break;
    }
    default:
      break;
  }
  return { ...next, lastSeq: event.seq };
}

/**
 * Index the server expects for a drop: right after `prevCardId` among the
 * target column's cards (excluding the moved card), or 0 when dropped first.
 */
export function dropIndex(state, cardId, columnId, prevCardId) {
  const others = cardsInColumn(state, columnId).filter((c) => c.id !== cardId);
  if (prevCardId == null) return 0;
  const i = others.findIndex((c) => c.id === prevCardId);
  return i === -1 ? others.length : i + 1;
}

/** Optimistic local move, mirroring the server's positioning. Version is unchanged. */
export function moveCardLocal(state, cardId, columnId, index) {
  const card = state.cards.find((c) => c.id === cardId);
  if (!card) return state;
  const others = cardsInColumn(state, columnId).filter((c) => c.id !== cardId);
  const i = Math.max(0, Math.min(index, others.length));
  const position = generateKeyBetween(others[i - 1]?.position ?? null, others[i]?.position ?? null);
  const moved = {
    ...card, columnId, position,
    enteredColumnAt: columnId === card.columnId ? card.enteredColumnAt : new Date().toISOString(),
  };
  return { ...state, cards: state.cards.map((c) => (c.id === cardId ? moved : c)) };
}

export function makeFilter({ typeIds = [], mine = false, userId = null, text = '', assigneeId = null, labelId = null } = {}) {
  const needle = text.trim().toLowerCase();
  const types = new Set(typeIds);
  if (!types.size && !mine && !needle && assigneeId === null && labelId === null) return null;
  return (card) => {
    if (types.size && !types.has(card.typeId)) return false;
    if (mine && card.assigneeId !== userId && card.requesterId !== userId) return false;
    if (assigneeId === 0 && card.assigneeId !== null) return false; // 0 = sin asignar
    if (assigneeId && card.assigneeId !== assigneeId) return false;
    if (labelId !== null && !card.labelIds.includes(labelId)) return false;
    if (needle && !card.title.toLowerCase().includes(needle) && !card.code.toLowerCase().includes(needle)) return false;
    return true;
  };
}

/** 'over' when above the limit, 'full' when exactly at it, null otherwise. */
export function wipStatus(count, limit) {
  if (!limit) return null;
  if (count > limit) return 'over';
  if (count === limit) return 'full';
  return null;
}

/** Due date state relative to `today` (YYYY-MM-DD): overdue, today, soon (tomorrow), or null. */
export function dueStatus(dueDate, today) {
  if (!dueDate) return null;
  if (dueDate < today) return 'overdue';
  if (dueDate === today) return 'today';
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  if (dueDate === t.toISOString().slice(0, 10)) return 'soon';
  return null;
}

export function localToday(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export function shortDate(iso) {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

/** Suggests a board prefix from its name: "Portal del Cliente" → "PC". */
export function suggestPrefix(name) {
  const stop = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'y', 'en', 'para', 'app']);
  const words = name
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .split(/[^A-Za-z0-9]+/).filter((w) => w && !stop.has(w.toLowerCase()));
  if (!words.length) return '';
  let p = words.length === 1 ? words[0].slice(0, 3) : words.map((w) => w[0]).join('').slice(0, 4);
  p = p.toUpperCase();
  if (!/^[A-Z]/.test(p)) p = `P${p}`;
  return p.length < 2 ? (p + 'X') : p.slice(0, 6);
}

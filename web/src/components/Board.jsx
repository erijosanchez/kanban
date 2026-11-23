import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import Sortable from 'sortablejs';
import { api } from '../lib/api.js';
import { live, liveStatus } from '../lib/live.js';
import {
  fromSnapshot, applyEvent, upsertCard, cardsInColumn, dropIndex, moveCardLocal, makeFilter, wipStatus,
  dueStatus, localToday, shortDate,
} from '../lib/board-state.js';
import { cardTiming } from '../../../shared/sla.js';
import { me, toast, navigate, openCardRequest } from '../store.js';
import { Icon, Avatar, Priority, Link, FormError, Overlay } from './ui.jsx';
import { CardDrawer } from './CardDrawer.jsx';
import { SettingsDrawer } from './Settings.jsx';

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const num = (n) => String(n).replace('.', ',');

const FILTER_KEY = (boardId) => `pista-filtros-${boardId}`;
const EMPTY_FILTER = { typeIds: [], mine: false, text: '', late: false, assigneeId: null, labelId: null };
function readFilter(boardId) {
  try { return { ...EMPTY_FILTER, ...JSON.parse(localStorage.getItem(FILTER_KEY(boardId)) || '{}'), text: '' }; } catch { return EMPTY_FILTER; }
}
function saveFilter(boardId, f) {
  try { localStorage.setItem(FILTER_KEY(boardId), JSON.stringify({ ...f, text: '' })); } catch { /* storage blocked */ }
}

const SHORTCUTS = [
  ['N', 'Nueva tarjeta'], ['/', 'Buscar'], ['?', 'Ver estos atajos'],
  ['↑ ↓ ← →', 'Moverse entre tarjetas'], ['Enter', 'Abrir la tarjeta'],
  ['Shift + ← →', 'Mover la tarjeta a la columna anterior o siguiente'], ['Shift + ↑ ↓', 'Subir o bajar la tarjeta en su columna'],
  ['Esc', 'Cerrar paneles'],
];

function ShortcutsDialog({ onClose }) {
  return (
    <Overlay onClose={onClose} center label="Atajos de teclado">
      <div class="dialog" data-testid="shortcuts">
        <h2>Atajos de teclado</h2>
        <dl class="shortcuts">{SHORTCUTS.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
        <div class="actions"><button class="btn" onClick={onClose}>Cerrar</button></div>
      </div>
    </Overlay>
  );
}

/** Bottom sheet to move a card without dragging (phones, or anyone who prefers it). */
function MoveSheet({ card, state, onMove, onClose }) {
  return (
    <Overlay onClose={onClose} label={`Mover ${card.code}`}>
      <div class="sheet" data-testid="move-sheet">
        <div class="grab" />
        <h2>Mover {card.code}</h2>
        {state.columns.map((c) => {
          const count = cardsInColumn(state, c.id).length;
          const current = c.id === card.columnId;
          const full = c.wipMode === 'block' && c.wipLimit && count >= c.wipLimit && !current;
          return (
            <button key={c.id} class={`opt ${current ? 'cur' : ''}`} disabled={current || full} onClick={() => onMove(c.id)}>
              {c.name}{current ? ' (actual)' : ''}{full ? ' · llena' : ''}
              <span>{c.wipLimit ? `${count} / ${c.wipLimit}` : count}</span>
            </button>
          );
        })}
        <button class="btn" onClick={onClose}>Cancelar</button>
      </div>
    </Overlay>
  );
}

function CardItem({ card, state, column, people, draggedBy, canEdit, onOpen, onMoveMenu, today }) {
  const type = state.types.find((t) => t.id === card.typeId);
  const labels = card.labelIds.map((id) => state.labels.find((l) => l.id === id)).filter(Boolean);
  const due = dueStatus(card.dueDate, today);
  const timing = cardTiming(card, column, state.board, today);
  const requester = people.get(card.requesterId);
  const assignee = people.get(card.assigneeId);
  const slaClass = { ok: 'ok', warn: 'warn', late: 'bad' }[timing.sla];
  return (
    <div class={`card ${draggedBy ? 'remote-drag' : ''} ${canEdit ? '' : 'readonly'} ${card.blocked ? 'blocked' : ''}`}
      style={type ? { '--type': type.color } : undefined} data-id={card.id} data-card-id={card.id} role="button" tabIndex={0} aria-label={`${card.code} ${card.title}`}
      onClick={() => onOpen(card.id)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(card.id); }}>
      {draggedBy && <span class="moving-by">{draggedBy.initials} moviendo</span>}
      <div class="card-top">
        {type && <span class="type"><i class="sq" style={{ background: type.color }} />{type.name}</span>}
        <code>{card.code}</code>
      </div>
      <div class="card-title">{card.title}</div>
      {card.blocked && <div class="blocked-tag"><Icon name="lock" />Bloqueada{card.blockedReason ? `: ${card.blockedReason}` : ''}</div>}
      {labels.length > 0 && (
        <div class="labels">{labels.map((l) => <span key={l.id} class="lbl"><i style={{ background: l.color }} />{l.name}</span>)}</div>
      )}
      {card.checklistTotal > 0 && (
        <div class="chk-bar" title={`Checklist: ${card.checklistDone} de ${card.checklistTotal}`}>
          <span class="chk"><Icon name="checkbox" />{card.checklistDone}/{card.checklistTotal}</span>
          <span class="progress"><i style={{ width: `${(card.checklistDone / card.checklistTotal) * 100}%` }} /></span>
        </div>
      )}
      <div class="card-foot">
        <Priority level={card.priority} />
        {timing.sla && (
          <span class={`age ${slaClass}`} data-testid="age" title={`${num(timing.days)} de ${num(timing.expected)} días hábiles esperados en ${column.name}`}>
            <Icon name="clock" />{timing.days} d
          </span>
        )}
        {card.dueDate && (
          <span class={`due ${due ?? ''}`} title={`Fecha límite ${card.dueDate}`}>
            {due === 'overdue' ? `Vencida ${shortDate(card.dueDate)}` : due === 'today' ? 'Vence hoy' : due === 'soon' ? 'Vence mañana' : shortDate(card.dueDate)}
          </span>
        )}
        {card.commentCount > 0 && <span class="cmts" title={`${card.commentCount} comentarios`}><Icon name="chat" />{card.commentCount}</span>}
        <span class="people" title={`Solicitante: ${requester?.name ?? '—'} · Responsable: ${assignee?.name ?? 'sin asignar'}`}>
          <Avatar user={requester} size="sm" title={`Solicitante: ${requester?.name ?? '—'}`} />
          <Icon name="arrow" />
          <Avatar user={assignee} size="sm" title={assignee ? `Responsable: ${assignee.name}` : 'Sin responsable'} />
        </span>
        {canEdit && (
          <button class="move-btn" aria-label={`Mover ${card.code}`} data-testid="move-btn"
            onClick={(e) => { e.stopPropagation(); onMoveMenu(card.id); }}><Icon name="arrow" /></button>
        )}
      </div>
    </div>
  );
}

function Column({ column, lane, total, canEdit, onDrop, onDragState, onAdd, children }) {
  const listRef = useRef();
  const dropRef = useRef(onDrop);
  const dragRef = useRef(onDragState);
  dropRef.current = onDrop;
  dragRef.current = onDragState;

  useEffect(() => {
    if (!canEdit) return undefined;
    const sortable = Sortable.create(listRef.current, {
      group: 'cards',
      draggable: '.card',
      animation: reduceMotion() ? 0 : 160,
      forceFallback: true,
      fallbackOnBody: true,
      fallbackTolerance: 4,
      delay: 180,
      delayOnTouchOnly: true,
      ghostClass: 'card-ghost',
      dragClass: 'card-drag',
      scroll: true,
      bubbleScroll: true,
      onStart: (e) => dragRef.current(Number(e.item.dataset.id)),
      onEnd: (e) => {
        dragRef.current(null);
        const { item, from, to, oldIndex, newIndex } = e;
        const cardId = Number(item.dataset.id);
        const toColumnId = Number(to.dataset.columnId);
        let prev = item.previousElementSibling;
        while (prev && !prev.classList.contains('card')) prev = prev.previousElementSibling;
        const prevId = prev ? Number(prev.dataset.id) : null;
        // Put the DOM back where Preact left it; the state change re-renders it in place.
        item.remove();
        from.insertBefore(item, from.children[oldIndex] ?? null);
        if (from === to && oldIndex === newIndex) return;
        dropRef.current(cardId, toColumnId, prevId);
      },
    });
    return () => sortable.destroy();
  }, [canEdit]);

  const status = wipStatus(total, column.wipLimit);
  return (
    <section class={`col ${status ?? ''}`} aria-label={column.name} data-column={column.name}>
      <header class="col-head">
        <span class="lane" aria-hidden="true">{String(lane).padStart(2, '0')}</span>
        <h2>{column.name}</h2>
        <span class={`wip ${status ?? ''}`} title={column.wipLimit ? `Límite WIP: ${column.wipLimit}` : 'Sin límite'}>
          {column.wipLimit ? `${total} / ${column.wipLimit}` : total}
        </span>
      </header>
      {status === 'over' && <div class="col-note">Límite superado: termina tarjetas antes de empezar otras.</div>}
      <div class="col-list" ref={listRef} data-column-id={column.id}>{children}</div>
      {canEdit && <button class="btn ghost sm col-add" onClick={() => onAdd(column.id)}><Icon name="plus" />Agregar tarjeta</button>}
    </section>
  );
}

export function Board({ id }) {
  const boardId = Number(id);
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [presence, setPresence] = useState({ users: [], dragging: [] });
  const [openCard, setOpenCard] = useState(null); // {id} | {newInColumn}
  const [detailTick, setDetailTick] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filter, setFilterState] = useState(() => readFilter(boardId));
  const setFilter = (fn) => setFilterState((f) => { const next = typeof fn === 'function' ? fn(f) : fn; saveFilter(boardId, next); return next; });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [moveCardId, setMoveCardId] = useState(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [activeCol, setActiveCol] = useState(0);
  const columnsRef = useRef();
  const focusAfter = useRef(null);
  const [today, setToday] = useState(localToday());
  const stateRef = useRef(null);
  stateRef.current = state;
  const openRef = useRef(null);
  openRef.current = openCard;
  const flips = useRef(new Map());
  const searchRef = useRef();
  const status = liveStatus.value;

  const load = async () => {
    try {
      const snap = await api.get(`/api/boards/${boardId}`);
      setState(fromSnapshot(snap));
      setError('');
      return snap;
    } catch (e) {
      setError(e.message);
      return null;
    }
  };

  // "Today" moves forward while the board stays open (day counters and due dates).
  useEffect(() => {
    const t = setInterval(() => setToday(localToday()), 60_000);
    return () => clearInterval(t);
  }, []);

  /** Remember where a card is so it can glide to its new spot after a remote change. */
  const rememberPosition = (cardId) => {
    const el = document.querySelector(`[data-card-id="${cardId}"]`);
    if (el) flips.current.set(cardId, el.getBoundingClientRect());
  };

  useLayoutEffect(() => {
    if (!flips.current.size) return;
    for (const [cardId, first] of flips.current) {
      const el = document.querySelector(`[data-card-id="${cardId}"]`);
      if (!el) continue;
      const last = el.getBoundingClientRect();
      const dx = first.left - last.left;
      const dy = first.top - last.top;
      if (!reduceMotion() && (dx || dy)) {
        el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
    }
    flips.current.clear();
  });

  const handleEvent = (event) => {
    const cur = stateRef.current;
    if (!cur) return;
    const mine = event.by === me.value.id;
    if (event.type === 'card.moved' && !mine) {
      rememberPosition(event.data.card.id);
      const prev = cur.cards.find((c) => c.id === event.data.card.id);
      if (prev && prev.columnId !== event.data.card.columnId) {
        const who = cur.people.find((p) => p.id === event.by)?.initials ?? 'Alguien';
        const col = cur.columns.find((c) => c.id === event.data.card.columnId)?.name ?? '';
        toast(<span><b>{who}</b> movió <code>{event.data.card.code}</code> a {col}</span>);
      }
    }
    if (event.type === 'card.created' && !mine) rememberPosition(event.data.card.id);
    // The open card's comments, checklist or history changed: the drawer refetches them.
    const cardId = event.data?.cardId ?? event.data?.card?.id;
    const historyChanged = event.type !== 'card.updated' || event.data.changes?.length;
    if (openRef.current?.id && cardId === openRef.current.id && historyChanged) setDetailTick((t) => t + 1);
    setState((s) => (s ? applyEvent(s, event) : s));
  };

  // While the user drags, re-rendering would fight SortableJS over the DOM, so
  // incoming events and presence wait in a queue and are applied right after the drop.
  const localDrag = useRef(false);
  const queued = useRef([]);
  const processRef = useRef(null);
  const onDragState = (cardId) => {
    localDrag.current = cardId != null;
    live.drag(cardId);
    if (cardId == null && queued.current.length) {
      setTimeout(() => {
        const msgs = queued.current.splice(0);
        for (const m of msgs) processRef.current?.(m);
      }, 0);
    }
  };

  useEffect(() => {
    let alive = true;
    const process = (msg) => {
      if (!alive) return;
      if (msg.type === 'subscribed' && msg.boardId !== boardId) return;
      if (localDrag.current && (msg.type === 'event' || msg.type === 'presence')) {
        queued.current.push(msg);
        return;
      }
      if (msg.type === 'subscribed') {
        if (msg.resync) load();
        else if (msg.events?.length) setState((s) => msg.events.reduce(applyEvent, s));
      } else if (msg.type === 'event' && msg.event.boardId === boardId) {
        handleEvent(msg.event);
      } else if (msg.type === 'presence' && msg.boardId === boardId) {
        setPresence({ users: msg.users, dragging: msg.dragging });
      } else if (msg.type === 'access-revoked' && msg.boardId === boardId) {
        toast('Ya no tienes acceso a este tablero.', { kind: 'error' });
        navigate('/');
      }
    };
    processRef.current = process;
    const off = live.listen(process);
    load().then((snap) => {
      if (!alive || !snap) return;
      live.subscribe(boardId, () => stateRef.current?.lastSeq ?? snap.lastSeq);
    });
    return () => { alive = false; off(); live.unsubscribe(); };
  }, [boardId]);

  // Open a card requested from a notification.
  const req = openCardRequest.value;
  useEffect(() => {
    if (!req || req.boardId !== boardId || !state) return;
    openCardRequest.value = null;
    if (state.cards.some((c) => c.id === req.cardId)) setOpenCard({ id: req.cardId });
    else toast('Esa tarjeta ya no existe.', { kind: 'warn' });
  }, [req, state != null]);

  // Keyboard: N new card, / search, ? help; on a focused card: arrows move focus,
  // Shift+arrows move the card (between columns or within one).
  const keyRef = useRef(null);
  useEffect(() => {
    const onKey = (e) => keyRef.current?.(e);
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  // Keep keyboard focus on a card after it moved and re-rendered.
  useLayoutEffect(() => {
    if (!focusAfter.current) return;
    document.querySelector(`[data-card-id="${focusAfter.current}"]`)?.focus();
    focusAfter.current = null;
  });

  const people = useMemo(() => new Map((state?.people ?? []).map((p) => [p.id, p])), [state?.people]);
  const columnsById = useMemo(() => new Map((state?.columns ?? []).map((c) => [c.id, c])), [state?.columns]);
  const draggers = useMemo(() => {
    const m = new Map();
    for (const d of presence.dragging) {
      if (d.userId !== me.value.id) m.set(d.cardId, presence.users.find((u) => u.id === d.userId));
    }
    return m;
  }, [presence]);

  if (error && !state) {
    return <div class="page"><div class="page-inner"><FormError error={error} /><Link href="/">Volver a tableros</Link></div></div>;
  }
  if (!state) return <div class="loading">Cargando tablero…</div>;

  const canEdit = state.myRole !== 'viewer';
  const isOwner = state.myRole === 'owner';
  const timingOf = (c) => cardTiming(c, columnsById.get(c.columnId), state.board, today);
  const lateCount = state.cards.filter((c) => timingOf(c).status === 'late').length;
  const basic = makeFilter({ ...filter, userId: me.value.id });
  const predicate = filter.late
    ? (c) => timingOf(c).status === 'late' && (!basic || basic(c))
    : basic;
  const activeFilters = filter.typeIds.length + (filter.mine ? 1 : 0) + (filter.text.trim() ? 1 : 0) + (filter.late ? 1 : 0)
    + (filter.assigneeId !== null ? 1 : 0) + (filter.labelId !== null ? 1 : 0);

  const onDrop = (cardId, columnId, prevId) => moveTo(cardId, columnId, dropIndex(stateRef.current, cardId, columnId, prevId));

  /** Moves a card from the keyboard or the move sheet (optimistic, like a drop). */
  const moveTo = async (cardId, columnId, index) => {
    const cur = stateRef.current;
    const column = cur.columns.find((c) => c.id === columnId);
    const before = cur.cards.find((c) => c.id === cardId);
    const optimistic = moveCardLocal(cur, cardId, columnId, index);
    setState(optimistic);
    if (before.columnId !== columnId && column.wipLimit && column.wipMode === 'warn') {
      const count = cardsInColumn(optimistic, columnId).length;
      if (count > column.wipLimit) toast(`${column.name} superó su límite (${count}/${column.wipLimit}).`, { kind: 'warn' });
    }
    try {
      const card = await api.post(`/api/cards/${cardId}/move`, { columnId, index });
      setState((s) => upsertCard(s, card));
    } catch (e) {
      toast(e.message, { kind: 'error', ms: 6000 });
      await load();
    }
  };

  const visibleIn = (columnId) => {
    const all = cardsInColumn(state, columnId);
    return predicate ? all.filter(predicate) : all;
  };

  keyRef.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const cardEl = e.target.closest?.('.card');
    if (!cardEl && e.target.closest('input, textarea, select, [role=dialog], button, a')) return;
    if (e.target.closest('[role=dialog]')) return;
    if (!cardEl) {
      if (e.key === '/') { e.preventDefault(); setFiltersOpen(true); setTimeout(() => searchRef.current?.focus(), 0); }
      if (e.key === '?') { e.preventDefault(); setHelpOpen(true); }
      if ((e.key === 'n' || e.key === 'N') && canEdit) { e.preventDefault(); setOpenCard({ newInColumn: state.columns[0]?.id }); }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        const first = document.querySelector('.col-list .card');
        if (first) { e.preventDefault(); first.focus(); }
      }
      return;
    }
    if (e.key === '?') { e.preventDefault(); setHelpOpen(true); return; }
    const cardId = Number(cardEl.dataset.cardId);
    const card = state.cards.find((c) => c.id === cardId);
    if (!card) return;
    const colIdx = state.columns.findIndex((c) => c.id === card.columnId);
    const list = visibleIn(card.columnId);
    const i = list.findIndex((c) => c.id === cardId);
    const focusCard = (id) => document.querySelector(`[data-card-id="${id}"]`)?.focus();
    const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    if (!arrows.includes(e.key)) return;
    e.preventDefault();

    if (!e.shiftKey) {
      if (e.key === 'ArrowUp' && i > 0) focusCard(list[i - 1].id);
      if (e.key === 'ArrowDown' && i < list.length - 1) focusCard(list[i + 1].id);
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const step = e.key === 'ArrowLeft' ? -1 : 1;
        for (let j = colIdx + step; j >= 0 && j < state.columns.length; j += step) {
          const other = visibleIn(state.columns[j].id);
          if (other.length) { focusCard(other[Math.min(i, other.length - 1)].id); break; }
        }
      }
      return;
    }
    if (!canEdit) return;
    focusAfter.current = cardId;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const target = state.columns[colIdx + (e.key === 'ArrowLeft' ? -1 : 1)];
      if (target) moveTo(cardId, target.id, 0);
    } else {
      const full = cardsInColumn(state, card.columnId);
      const pos = full.findIndex((c) => c.id === cardId);
      const next = e.key === 'ArrowUp' ? pos - 1 : pos + 1;
      if (next >= 0 && next < full.length) moveTo(cardId, card.columnId, next);
    }
  };

  const onColumnsScroll = (e) => {
    const el = e.currentTarget;
    const first = el.querySelector('.col');
    if (!first) return;
    const w = first.getBoundingClientRect().width + 12;
    setActiveCol(Math.min(state.columns.length - 1, Math.round(el.scrollLeft / w)));
  };
  const goToColumn = (i) => {
    const col = columnsRef.current?.querySelectorAll('.col')[i];
    col?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', inline: 'start', block: 'nearest' });
    setActiveCol(i);
  };

  const toggleType = (typeId) => setFilter((f) => ({
    ...f, typeIds: f.typeIds.includes(typeId) ? f.typeIds.filter((x) => x !== typeId) : [...f.typeIds, typeId],
  }));

  const liveLabel = { live: 'En vivo', connecting: 'Conectando…', offline: 'Reconectando…' }[status];

  return (
    <div class="board-page">
      <div class="boardbar">
        <Link href="/" class="btn ghost icon-btn sm" aria-label="Volver a tableros"><Icon name="back" /></Link>
        <h1>{state.board.name}</h1>
        {state.board.archived && <span class="role-tag">Archivado</span>}
        <span class={`live ${status}`} data-testid="live-status"><i />{liveLabel}</span>
        <span class="presence" data-testid="presence" title={presence.users.map((u) => u.name).join(', ')}>
          <span class="stack">{presence.users.map((u) => <Avatar key={u.id} user={u} size="sm" />)}</span>
          <span class="hide-sm">{presence.users.length} en el tablero</span>
        </span>
        <span class="spacer" />
        <button class="btn show-sm" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)} data-testid="filters-toggle">
          <Icon name="filter" />Filtros{activeFilters ? ` (${activeFilters})` : ''}
        </button>
        <div class={`filters ${filtersOpen ? 'open' : ''}`}>
          <label class="search"><Icon name="search" /><span class="sr-only">Buscar</span>
            <input ref={searchRef} id="board-search" placeholder="Buscar título o código ( / )" value={filter.text}
              onInput={(e) => setFilter((f) => ({ ...f, text: e.currentTarget.value }))} />
          </label>
          {state.types.map((t) => (
            <button key={t.id} class="chip" aria-pressed={filter.typeIds.includes(t.id)} onClick={() => toggleType(t.id)}>
              <i class="sq" style={{ background: t.color }} />{t.name}
            </button>
          ))}
          <button class="chip" aria-pressed={filter.mine} onClick={() => setFilter((f) => ({ ...f, mine: !f.mine }))}>
            <Icon name="user" />Mis tarjetas
          </button>
          <button class={`chip ${lateCount ? 'late' : ''}`} aria-pressed={filter.late} data-testid="late-filter"
            onClick={() => setFilter((f) => ({ ...f, late: !f.late }))}>
            <Icon name="clock" />Atrasadas {lateCount}
          </button>
          <select id="filter-assignee" class={`select sm chip-select ${filter.assigneeId !== null ? 'on' : ''}`} aria-label="Filtrar por responsable"
            value={filter.assigneeId ?? ''} onChange={(e) => setFilter((f) => ({ ...f, assigneeId: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) }))}>
            <option value="">Responsable: todos</option>
            <option value="0">Sin asignar</option>
            {state.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {state.labels.length > 0 && (
            <select id="filter-label" class={`select sm chip-select ${filter.labelId !== null ? 'on' : ''}`} aria-label="Filtrar por etiqueta"
              value={filter.labelId ?? ''} onChange={(e) => setFilter((f) => ({ ...f, labelId: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) }))}>
              <option value="">Etiqueta: todas</option>
              {state.labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          )}
          {activeFilters > 0 && (
            <button class="btn sm ghost" onClick={() => setFilter(EMPTY_FILTER)}>Quitar filtros</button>
          )}
        </div>
        <Link href={`/b/${boardId}/metricas`} class="btn" aria-label="Métricas"><Icon name="chart" /><span class="hide-sm">Métricas</span></Link>
        <button class="btn ghost icon-btn hide-sm" aria-label="Atajos de teclado" onClick={() => setHelpOpen(true)}>?</button>
        {isOwner && <button class="btn" onClick={() => setSettingsOpen(true)}><Icon name="gear" /><span class="hide-sm">Configurar</span></button>}
        {canEdit && (
          <button class="btn primary" onClick={() => setOpenCard({ newInColumn: state.columns[0]?.id })} aria-label="Nueva tarjeta">
            <Icon name="plus" /><span class="hide-sm">Nueva tarjeta</span>
          </button>
        )}
      </div>

      <nav class="col-tabs show-sm-flex" aria-label="Columnas" data-testid="col-tabs">
        {state.columns.map((col, i) => (
          <button key={col.id} class="col-tab" aria-current={activeCol === i ? 'true' : undefined} onClick={() => goToColumn(i)}>
            {col.name} <span>{cardsInColumn(state, col.id).length}</span>
          </button>
        ))}
      </nav>

      <div class="columns" ref={columnsRef} onScroll={onColumnsScroll}>
        {state.columns.map((col, i) => {
          const all = cardsInColumn(state, col.id);
          const visible = predicate ? all.filter(predicate) : all;
          return (
            <Column key={col.id} column={col} lane={i + 1} total={all.length} canEdit={canEdit}
              onDrop={onDrop} onDragState={onDragState}
              onAdd={(columnId) => setOpenCard({ newInColumn: columnId })}>
              {visible.map((c) => (
                <CardItem key={c.id} card={c} state={state} column={col} people={people} draggedBy={draggers.get(c.id)}
                  canEdit={canEdit} today={today} onOpen={(cardId) => setOpenCard({ id: cardId })} onMoveMenu={setMoveCardId} />
              ))}
            </Column>
          );
        })}
      </div>

      {openCard && (
        <CardDrawer
          key={openCard.id ?? 'new'}
          state={state}
          cardId={openCard.id}
          newInColumn={openCard.newInColumn}
          canEdit={canEdit}
          detailTick={detailTick}
          today={today}
          onSaved={(card) => setState((s) => upsertCard(s, card))}
          onDeleted={(cardId) => setState((s) => ({ ...s, cards: s.cards.filter((c) => c.id !== cardId) }))}
          onClose={() => setOpenCard(null)}
        />
      )}
      {settingsOpen && <SettingsDrawer state={state} onClose={() => setSettingsOpen(false)} reload={load} />}
      {helpOpen && <ShortcutsDialog onClose={() => setHelpOpen(false)} />}
      {moveCardId && state.cards.some((c) => c.id === moveCardId) && (
        <MoveSheet card={state.cards.find((c) => c.id === moveCardId)} state={state} onClose={() => setMoveCardId(null)}
          onMove={(columnId) => {
            const index = cardsInColumn(state, columnId).length;
            setMoveCardId(null);
            moveTo(moveCardId, columnId, index);
            const col = state.columns.find((c) => c.id === columnId);
            toast(`Movida a ${col.name}`);
          }} />
      )}
    </div>
  );
}

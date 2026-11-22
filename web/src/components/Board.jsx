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
import { Icon, Avatar, Priority, Link, FormError } from './ui.jsx';
import { CardDrawer } from './CardDrawer.jsx';
import { SettingsDrawer } from './Settings.jsx';

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const num = (n) => String(n).replace('.', ',');

function CardItem({ card, state, column, people, draggedBy, canEdit, onOpen, today }) {
  const type = state.types.find((t) => t.id === card.typeId);
  const labels = card.labelIds.map((id) => state.labels.find((l) => l.id === id)).filter(Boolean);
  const due = dueStatus(card.dueDate, today);
  const timing = cardTiming(card, column, state.board, today);
  const requester = people.get(card.requesterId);
  const assignee = people.get(card.assigneeId);
  const slaClass = { ok: 'ok', warn: 'warn', late: 'bad' }[timing.sla];
  return (
    <div class={`card ${draggedBy ? 'remote-drag' : ''} ${canEdit ? '' : 'readonly'} ${card.blocked ? 'blocked' : ''}`}
      data-id={card.id} data-card-id={card.id} role="button" tabIndex={0} aria-label={`${card.code} ${card.title}`}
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
      </div>
    </div>
  );
}

function Column({ column, total, canEdit, onDrop, onDragState, onAdd, children }) {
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
    <section class={`col ${status === 'over' ? 'over' : ''}`} aria-label={column.name} data-column={column.name}>
      <header class="col-head">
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
  const [filter, setFilter] = useState({ typeIds: [], mine: false, text: '', late: false });
  const [filtersOpen, setFiltersOpen] = useState(false);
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

  // Keyboard: N = new card, / = search.
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest('input, textarea, select, [role=dialog]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); setFiltersOpen(true); setTimeout(() => searchRef.current?.focus(), 0); }
      if ((e.key === 'n' || e.key === 'N') && stateRef.current && stateRef.current.myRole !== 'viewer') {
        e.preventDefault();
        setOpenCard({ newInColumn: stateRef.current.columns[0]?.id });
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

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
  const activeFilters = filter.typeIds.length + (filter.mine ? 1 : 0) + (filter.text.trim() ? 1 : 0) + (filter.late ? 1 : 0);

  const onDrop = async (cardId, columnId, prevId) => {
    const cur = stateRef.current;
    const index = dropIndex(cur, cardId, columnId, prevId);
    const before = cur.cards.find((c) => c.id === cardId);
    const column = cur.columns.find((c) => c.id === columnId);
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
        </div>
        {isOwner && <button class="btn" onClick={() => setSettingsOpen(true)}><Icon name="gear" /><span class="hide-sm">Configurar</span></button>}
        {canEdit && (
          <button class="btn primary" onClick={() => setOpenCard({ newInColumn: state.columns[0]?.id })} aria-label="Nueva tarjeta">
            <Icon name="plus" /><span class="hide-sm">Nueva tarjeta</span>
          </button>
        )}
      </div>

      <div class="columns">
        {state.columns.map((col) => {
          const all = cardsInColumn(state, col.id);
          const visible = predicate ? all.filter(predicate) : all;
          return (
            <Column key={col.id} column={col} total={all.length} canEdit={canEdit}
              onDrop={onDrop} onDragState={onDragState}
              onAdd={(columnId) => setOpenCard({ newInColumn: columnId })}>
              {visible.map((c) => (
                <CardItem key={c.id} card={c} state={state} column={col} people={people} draggedBy={draggers.get(c.id)}
                  canEdit={canEdit} today={today} onOpen={(cardId) => setOpenCard({ id: cardId })} />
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
    </div>
  );
}

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import Sortable from 'sortablejs';
import { api } from '../lib/api.js';
import { createSocket } from '../lib/socket.js';
import {
  fromSnapshot, applyEvent, upsertCard, cardsInColumn, dropIndex, moveCardLocal, makeFilter, wipStatus,
  dueStatus, localToday, shortDate,
} from '../lib/board-state.js';
import { me, toast, navigate } from '../store.js';
import { Icon, Avatar, Priority, Link, FormError } from './ui.jsx';
import { CardDrawer } from './CardDrawer.jsx';
import { SettingsDrawer } from './Settings.jsx';

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function CardItem({ card, state, people, draggedBy, canEdit, onOpen, today }) {
  const type = state.types.find((t) => t.id === card.typeId);
  const labels = card.labelIds.map((id) => state.labels.find((l) => l.id === id)).filter(Boolean);
  const due = dueStatus(card.dueDate, today);
  const requester = people.get(card.requesterId);
  const assignee = people.get(card.assigneeId);
  return (
    <div class={`card ${draggedBy ? 'remote-drag' : ''} ${canEdit ? '' : 'readonly'}`} data-id={card.id} data-card-id={card.id}
      role="button" tabIndex={0} aria-label={`${card.code} ${card.title}`}
      onClick={() => onOpen(card.id)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(card.id); }}>
      {draggedBy && <span class="moving-by">{draggedBy.initials} moviendo</span>}
      <div class="card-top">
        {type && <span class="type"><i class="sq" style={{ background: type.color }} />{type.name}</span>}
        <code>{card.code}</code>
      </div>
      <div class="card-title">{card.title}</div>
      {labels.length > 0 && (
        <div class="labels">{labels.map((l) => <span key={l.id} class="lbl"><i style={{ background: l.color }} />{l.name}</span>)}</div>
      )}
      <div class="card-foot">
        <Priority level={card.priority} />
        {card.dueDate && (
          <span class={`due ${due ?? ''}`} title={`Fecha límite ${card.dueDate}`}>
            <Icon name="clock" />{due === 'overdue' ? `Vencida ${shortDate(card.dueDate)}` : due === 'today' ? 'Vence hoy' : due === 'soon' ? 'Vence mañana' : shortDate(card.dueDate)}
          </span>
        )}
        <span class="people" title={`Solicitante: ${requester?.name ?? '—'} · Responsable: ${assignee?.name ?? 'sin asignar'}`}>
          <Avatar user={requester} size="sm" title={`Solicitante: ${requester?.name ?? '—'}`} />
          <Icon name="arrow" />
          <Avatar user={assignee} size="sm" title={assignee ? `Responsable: ${assignee.name}` : 'Sin responsable'} />
        </span>
      </div>
    </div>
  );
}

function Column({ column, cards, total, canEdit, onDrop, onDragState, onAdd, children }) {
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
  const [status, setStatus] = useState('connecting');
  const [presence, setPresence] = useState({ users: [], dragging: [] });
  const [openCard, setOpenCard] = useState(null); // {id} | {newInColumn}
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filter, setFilter] = useState({ typeIds: [], mine: false, text: '' });
  const stateRef = useRef(null);
  stateRef.current = state;
  const socketRef = useRef(null);
  const flips = useRef(new Map());
  const searchRef = useRef();
  const today = localToday();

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
    setState((s) => (s ? applyEvent(s, event) : s));
  };

  // While the user drags, re-rendering would fight SortableJS over the DOM, so
  // incoming events and presence wait in a queue and are applied right after the drop.
  const localDrag = useRef(false);
  const queued = useRef([]);
  const processRef = useRef(null);
  const onDragState = (cardId) => {
    localDrag.current = cardId != null;
    socketRef.current?.drag(cardId);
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
      if (localDrag.current && (msg.type === 'event' || msg.type === 'presence')) {
        queued.current.push(msg);
        return;
      }
      if (msg.type === 'subscribed') {
        if (msg.resync) load();
        else if (msg.events?.length) setState((s) => msg.events.reduce(applyEvent, s));
      } else if (msg.type === 'event') {
        handleEvent(msg.event);
      } else if (msg.type === 'presence') {
        setPresence({ users: msg.users, dragging: msg.dragging });
      } else if (msg.type === 'access-revoked') {
        toast('Ya no tienes acceso a este tablero.', { kind: 'error' });
        navigate('/');
      }
    };
    processRef.current = process;
    const socket = createSocket({
      onStatus: (s) => alive && setStatus(s),
      onUnauthorized: () => { me.value = null; },
      onMessage: process,
    });
    socketRef.current = socket;
    load().then((snap) => {
      if (!alive || !snap) return;
      socket.start();
      socket.subscribe(boardId, () => stateRef.current?.lastSeq ?? snap.lastSeq);
    });
    return () => { alive = false; socket.stop(); };
  }, [boardId]);

  // Keyboard: N = new card, / = search.
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest('input, textarea, select, [role=dialog]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      if ((e.key === 'n' || e.key === 'N') && stateRef.current && stateRef.current.myRole !== 'viewer') {
        e.preventDefault();
        setOpenCard({ newInColumn: stateRef.current.columns[0]?.id });
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const people = useMemo(() => new Map((state?.people ?? []).map((p) => [p.id, p])), [state?.people]);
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
  const predicate = makeFilter({ ...filter, userId: me.value.id });
  const filtering = !!predicate;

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
        <div class="filters">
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
        </div>
        {isOwner && <button class="btn" onClick={() => setSettingsOpen(true)}><Icon name="gear" /><span class="hide-sm">Configurar</span></button>}
        {canEdit && (
          <button class="btn primary" onClick={() => setOpenCard({ newInColumn: state.columns[0]?.id })}>
            <Icon name="plus" /><span class="hide-sm">Nueva tarjeta</span>
          </button>
        )}
      </div>

      <div class="columns">
        {state.columns.map((col) => {
          const all = cardsInColumn(state, col.id);
          const visible = filtering ? all.filter(predicate) : all;
          return (
            <Column key={col.id} column={col} cards={visible} total={all.length} canEdit={canEdit}
              onDrop={onDrop} onDragState={onDragState}
              onAdd={(columnId) => setOpenCard({ newInColumn: columnId })}>
              {visible.map((c) => (
                <CardItem key={c.id} card={c} state={state} people={people} draggedBy={draggers.get(c.id)}
                  canEdit={canEdit} today={today} onOpen={(cardId) => setOpenCard({ id: cardId })} />
              ))}
            </Column>
          );
        })}
      </div>

      {openCard && (
        <CardDrawer
          state={state}
          cardId={openCard.id}
          newInColumn={openCard.newInColumn}
          canEdit={canEdit}
          onSaved={(card) => setState((s) => upsertCard(s, card))}
          onDeleted={(cardId) => setState((s) => ({ ...s, cards: s.cards.filter((c) => c.id !== cardId) }))}
          onClose={() => setOpenCard(null)}
        />
      )}
      {settingsOpen && <SettingsDrawer state={state} onClose={() => setSettingsOpen(false)} reload={load} />}
    </div>
  );
}

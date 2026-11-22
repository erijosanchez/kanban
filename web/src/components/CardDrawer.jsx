import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { api } from '../lib/api.js';
import { cardsInColumn } from '../lib/board-state.js';
import { describeHistory, timeAgo, splitMentions, mentionQuery, groupHistory, describeGroupedChecklist } from '../lib/describe.js';
import { cardTiming } from '../../../shared/sla.js';
import { me, toast } from '../store.js';
import { Icon, Overlay, FormError, Avatar, PRIORITY, PriorityIcon } from './ui.jsx';

const num = (n) => String(n).replace('.', ',');

const toForm = (card, defaults) => ({
  title: card?.title ?? '',
  description: card?.description ?? '',
  typeId: card?.typeId ?? defaults.typeId,
  priority: card?.priority ?? 'medium',
  columnId: card?.columnId ?? defaults.columnId,
  requesterId: card?.requesterId ?? defaults.requesterId,
  assigneeId: card?.assigneeId ?? null,
  dueDate: card?.dueDate ?? '',
  labelIds: card?.labelIds ?? [],
});

const sameIds = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

// ---------- checklist ----------
function Checklist({ cardId, items, people, canEdit, onChanged }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState(null);
  const run = async (fn) => {
    try { await fn(); onChanged(); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  // Clear right away so the next step can be typed while this one saves.
  const add = async (e) => {
    e.preventDefault();
    const value = text;
    if (!value.trim()) return;
    setText('');
    try {
      await api.post(`/api/cards/${cardId}/checklist`, { text: value });
      onChanged();
    } catch (err) {
      setText(value);
      toast(err.message, { kind: 'error' });
    }
  };
  const done = items.filter((i) => i.done).length;
  return (
    <section class="field" data-testid="checklist">
      <span>Checklist{items.length ? ` · ${done} de ${items.length}` : ''}</span>
      {items.length > 0 && <span class="progress"><i style={{ width: `${(done / items.length) * 100}%` }} /></span>}
      <div class="checklist">
        {items.map((i) => (
          <div key={i.id} class={`ci ${i.done ? 'done' : ''}`}>
            <button type="button" class="box" role="checkbox" aria-checked={i.done} aria-label={i.text} disabled={!canEdit}
              onClick={() => run(() => api.patch(`/api/checklist/${i.id}`, { done: !i.done }))}>
              {i.done && <Icon name="check" />}
            </button>
            {editing === i.id ? (
              <input class="input sm" defaultValue={i.text} autoFocus maxLength={300}
                onBlur={(e) => { const v = e.currentTarget.value.trim(); setEditing(null); if (v && v !== i.text) run(() => api.patch(`/api/checklist/${i.id}`, { text: v })); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); } }} />
            ) : (
              <span class="ci-text" onDblClick={() => canEdit && setEditing(i.id)}>{i.text}</span>
            )}
            {canEdit ? (
              <select class="ci-who" value={i.assigneeId ?? ''} aria-label={`Responsable de ${i.text}`}
                onChange={(e) => run(() => api.patch(`/api/checklist/${i.id}`, { assigneeId: e.currentTarget.value ? Number(e.currentTarget.value) : null }))}>
                <option value="">—</option>
                {[...people.values()].map((p) => <option key={p.id} value={p.id}>{p.initials}</option>)}
              </select>
            ) : (i.assigneeId && <Avatar user={people.get(i.assigneeId)} size="sm" />)}
            {canEdit && (
              <span class="ci-actions">
                <button type="button" class="btn ghost icon-btn sm" aria-label={`Editar ${i.text}`} onClick={() => setEditing(i.id)}><Icon name="edit" /></button>
                <button type="button" class="btn ghost icon-btn sm danger" aria-label={`Quitar ${i.text}`} onClick={() => run(() => api.del(`/api/checklist/${i.id}`))}><Icon name="trash" /></button>
              </span>
            )}
          </div>
        ))}
      </div>
      {canEdit && (
        <div class="ci-add">
          <input id="checklist-new" class="input sm" placeholder="Agregar paso y presionar Enter" value={text} maxLength={300}
            onInput={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(e); }} />
          <button type="button" class="btn sm" onClick={add} disabled={!text.trim()}><Icon name="plus" />Agregar</button>
        </div>
      )}
    </section>
  );
}

// ---------- comment composer with @mentions ----------
function Composer({ cardId, people, onSent }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState(null);
  const [active, setActive] = useState(0);
  const [mentioned, setMentioned] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const ref = useRef();

  const matches = useMemo(() => {
    if (query === null) return [];
    const q = query.toLowerCase();
    return [...people.values()].filter((p) => p.name.toLowerCase().includes(q)).slice(0, 6);
  }, [query, people]);

  const onInput = (e) => {
    const v = e.currentTarget.value;
    setText(v);
    setQuery(mentionQuery(v, e.currentTarget.selectionStart));
    setActive(0);
  };

  const pick = (p) => {
    const el = ref.current;
    const caret = el.selectionStart;
    const start = text.slice(0, caret).lastIndexOf('@');
    const next = `${text.slice(0, start)}@${p.name} ${text.slice(caret)}`;
    setText(next);
    setMentioned(new Set([...mentioned, p.id]));
    setQuery(null);
    requestAnimationFrame(() => { el.focus(); const pos = start + p.name.length + 2; el.setSelectionRange(pos, pos); });
  };

  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    const mentionIds = [...mentioned].filter((id) => text.includes(`@${people.get(id)?.name}`));
    try {
      await api.post(`/api/cards/${cardId}/comments`, { body: text, mentionIds });
      setText('');
      setMentioned(new Set());
      onSent();
    } catch (e) {
      toast(e.message, { kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e) => {
    if (matches.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((active + 1) % matches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((active - 1 + matches.length) % matches.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(matches[active]); return; }
      if (e.key === 'Escape') { e.stopPropagation(); setQuery(null); return; }
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
  };

  return (
    <div class="composer">
      <textarea ref={ref} id="comment-input" class="textarea" rows={3} value={text} onInput={onInput} onKeyDown={onKeyDown}
        onClick={(e) => setQuery(mentionQuery(text, e.currentTarget.selectionStart))}
        placeholder="Escribe un comentario. Usa @ para mencionar. Ctrl+Enter para enviar." maxLength={5000} />
      {matches.length > 0 && (
        <div class="mention-list" role="listbox" aria-label="Mencionar a">
          {matches.map((p, i) => (
            <button type="button" key={p.id} role="option" aria-selected={i === active} onMouseDown={(e) => { e.preventDefault(); pick(p); }}>
              <Avatar user={p} size="sm" />{p.name}
            </button>
          ))}
        </div>
      )}
      <div class="composer-foot">
        <span class="spacer" />
        <button type="button" class="btn primary sm" onClick={send} disabled={!text.trim() || busy}>Comentar</button>
      </div>
    </div>
  );
}

function CommentBody({ comment, people }) {
  const names = comment.mentionIds.map((id) => people.get(id)?.name);
  return <div class="cm-body">{splitMentions(comment.body, names).map((p, i) => (p.mention ? <span key={i} class="mention">{p.text}</span> : p.text))}</div>;
}

function Comment({ c, people, canEdit, isOwner, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.body);
  const [confirm, setConfirm] = useState(false);
  const author = people.get(c.userId);
  const mine = c.userId === me.value.id;
  const save = async () => {
    try { await api.patch(`/api/comments/${c.id}`, { body: text }); setEditing(false); onChanged(); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  const remove = async () => {
    try { await api.del(`/api/comments/${c.id}`); onChanged(); } catch (e) { toast(e.message, { kind: 'error' }); }
  };
  return (
    <div class="cm" data-testid="comment">
      <Avatar user={author} size="lg" />
      <div class="cm-main">
        <div class="cm-meta"><b>{author?.name ?? 'Usuario inactivo'}</b><span class="muted">{timeAgo(c.createdAt)}{c.editedAt ? ' · editado' : ''}</span></div>
        {editing ? (
          <div class="cm-edit">
            <textarea class="textarea" rows={3} value={text} onInput={(e) => setText(e.currentTarget.value)} maxLength={5000} />
            <div class="composer-foot"><span class="spacer" />
              <button type="button" class="btn sm ghost" onClick={() => { setEditing(false); setText(c.body); }}>Cancelar</button>
              <button type="button" class="btn sm primary" onClick={save} disabled={!text.trim()}>Guardar</button>
            </div>
          </div>
        ) : <CommentBody comment={c} people={people} />}
        {canEdit && !editing && (mine || isOwner) && (
          <div class="cm-actions">
            {mine && <button type="button" class="link-btn" onClick={() => setEditing(true)}>Editar</button>}
            {!confirm && <button type="button" class="link-btn" onClick={() => setConfirm(true)}>Eliminar</button>}
            {confirm && <>¿Eliminar? <button type="button" class="link-btn danger" onClick={remove}>Sí</button><button type="button" class="link-btn" onClick={() => setConfirm(false)}>No</button></>}
          </div>
        )}
      </div>
    </div>
  );
}

function Timeline({ detail, state, people, canEdit, onChanged }) {
  const ctx = useMemo(() => ({
    people, columns: new Map(state.columns.map((c) => [c.id, c])), types: new Map(state.types.map((t) => [t.id, t])),
  }), [people, state.columns, state.types]);
  const entries = [
    ...detail.comments.map((c) => ({ kind: 'comment', at: c.createdAt, key: `c${c.id}`, c })),
    ...groupHistory(detail.history).map((h) => ({ kind: 'event', at: h.at, key: `h${h.seq}`, h })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return (
    <div class="timeline" data-testid="timeline">
      {entries.map((e) => (e.kind === 'comment'
        ? <Comment key={e.key} c={e.c} people={people} canEdit={canEdit} isOwner={state.myRole === 'owner'} onChanged={onChanged} />
        : (
          <div key={e.key} class="ev" data-testid="history-item">
            <span class="ev-dot" />
            <span><b>{people.get(e.h.by)?.name ?? 'Alguien'}</b> {e.h.count > 1 ? describeGroupedChecklist(e.h) : describeHistory(e.h, ctx)}</span>
            <span class="muted"> · {timeAgo(e.h.at)}</span>
          </div>
        )))}
    </div>
  );
}

// ---------- drawer ----------
export function CardDrawer({ state, cardId, newInColumn, canEdit, detailTick, today, onSaved, onDeleted, onClose }) {
  const isNew = !cardId;
  const live = isNew ? null : state.cards.find((c) => c.id === cardId);
  const defaults = { typeId: state.types[0]?.id ?? null, columnId: newInColumn ?? state.columns[0]?.id, requesterId: me.value.id };
  const [form, setForm] = useState(() => toForm(live, defaults));
  const [base, setBase] = useState(live);
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [reason, setReason] = useState('');
  const titleRef = useRef();
  const people = useMemo(() => new Map(state.people.map((p) => [p.id, p])), [state.people]);

  const loadDetail = () => {
    if (isNew) return;
    api.get(`/api/cards/${cardId}/detail`).then(setDetail, () => {});
  };
  useEffect(loadDetail, [cardId, detailTick]);

  const dirty = isNew
    ? form.title.trim() !== ''
    : !!base && (form.title !== base.title || form.description !== base.description || form.typeId !== base.typeId
      || form.priority !== base.priority || form.columnId !== base.columnId || form.requesterId !== base.requesterId
      || form.assigneeId !== base.assigneeId || (form.dueDate || null) !== (base.dueDate || null) || !sameIds(form.labelIds, base.labelIds));

  // Someone else changed the card: follow along if we have no edits, otherwise warn.
  const changedRemotely = !isNew && live && base && live.version > base.version;
  useEffect(() => {
    if (changedRemotely && !dirty) { setForm(toForm(live, defaults)); setBase(live); }
  }, [live?.version]);

  useEffect(() => {
    if (!isNew && !live) { toast('Esta tarjeta fue eliminada.', { kind: 'warn' }); onClose(); }
  }, [live]);

  useEffect(() => { if (isNew) titleRef.current?.focus(); }, []);

  if (!isNew && !live) return null;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.currentTarget.value }));
  const setNum = (k) => (e) => setForm((f) => ({ ...f, [k]: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) }));
  const toggleLabel = (id) => setForm((f) => ({ ...f, labelIds: f.labelIds.includes(id) ? f.labelIds.filter((x) => x !== id) : [...f.labelIds, id] }));

  const save = async (e) => {
    e?.preventDefault();
    if (!canEdit) return;
    setBusy(true);
    setError('');
    const fields = {
      title: form.title, description: form.description, typeId: form.typeId, priority: form.priority,
      requesterId: form.requesterId, assigneeId: form.assigneeId, dueDate: form.dueDate || null, labelIds: form.labelIds,
    };
    try {
      if (isNew) {
        const card = await api.post(`/api/boards/${state.board.id}/cards`, { ...fields, columnId: form.columnId });
        onSaved(card);
        toast(<span>Tarjeta <code>{card.code}</code> creada</span>);
      } else {
        let card = await api.patch(`/api/cards/${cardId}`, fields);
        if (form.columnId !== base.columnId) {
          const index = cardsInColumn(state, form.columnId).filter((c) => c.id !== cardId).length;
          card = await api.post(`/api/cards/${cardId}/move`, { columnId: form.columnId, index });
        }
        onSaved(card);
      }
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  /** Immediate actions (block, watch) keep any unsaved field edits. */
  const patchNow = async (body) => {
    try {
      const card = await api.patch(`/api/cards/${cardId}`, body);
      onSaved(card);
      setBase((b) => ({ ...b, version: card.version, blocked: card.blocked, blockedReason: card.blockedReason }));
      return true;
    } catch (err) {
      toast(err.message, { kind: 'error' });
      return false;
    }
  };

  const blockNow = async () => {
    if (!reason.trim()) return;
    if (await patchNow({ blocked: true, blockedReason: reason })) { setBlocking(false); setReason(''); }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.del(`/api/cards/${cardId}`);
      onDeleted(cardId);
      toast(<span>Tarjeta <code>{live.code}</code> eliminada</span>);
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const watching = detail?.watcherIds.includes(me.value.id);
  const toggleWatch = async () => {
    try {
      const r = watching ? await api.del(`/api/cards/${cardId}/watch`) : await api.put(`/api/cards/${cardId}/watch`);
      setDetail((d) => ({ ...d, watcherIds: r.watcherIds }));
    } catch (err) { toast(err.message, { kind: 'error' }); }
  };

  const type = state.types.find((t) => t.id === form.typeId);
  const column = state.columns.find((c) => c.id === (live?.columnId ?? form.columnId));
  const timing = live ? cardTiming(live, column, state.board, today) : null;
  const ro = !canEdit;

  return (
    <Overlay onClose={onClose} label={isNew ? 'Nueva tarjeta' : `Tarjeta ${live.code}`}>
      <form class={`drawer ${isNew ? '' : 'wide'}`} onSubmit={save} data-testid="card-drawer">
        <div class="drawer-head">
          {type && <span class="type"><i class="sq" style={{ background: type.color }} />{type.name}</span>}
          <code class="muted">{isNew ? 'Nueva tarjeta' : live.code}</code>
          <span class="spacer" />
          {!isNew && detail && (
            <button type="button" class={`btn sm ${watching ? 'watching' : ''}`} aria-pressed={watching} onClick={toggleWatch}
              title="Recibe avisos de los comentarios de esta tarjeta">
              <Icon name="eye" />{watching ? 'Siguiendo' : 'Seguir'}
            </button>
          )}
          <button type="button" class="btn ghost icon-btn" aria-label="Cerrar" onClick={onClose}><Icon name="close" /></button>
        </div>
        <div class="drawer-body">
          {changedRemotely && dirty && (
            <div class="banner" role="alert">
              <Icon name="alert" size={16} />Alguien cambió esta tarjeta mientras la editabas. Si guardas, tus cambios reemplazan los suyos.
              <button type="button" class="btn sm" onClick={() => { setForm(toForm(live, defaults)); setBase(live); }}>Descartar los míos y ver los suyos</button>
            </div>
          )}
          <div class={isNew ? 'card-layout single' : 'card-layout'}>
            <div class="card-main">
              <label class="field"><span>Título</span>
                <textarea ref={titleRef} id="card-title" class="input title-input" rows={2} value={form.title} onInput={set('title')}
                  required maxLength={200} readOnly={ro} placeholder="¿Qué hay que hacer?"
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } }} />
              </label>
              {live?.blocked && (
                <div class="blocked-box" role="status">
                  <Icon name="lock" size={16} /><span><b>Bloqueada:</b> {live.blockedReason}</span>
                  {canEdit && <button type="button" class="btn sm" onClick={() => patchNow({ blocked: false })}><Icon name="unlock" />Desbloquear</button>}
                </div>
              )}
              <label class="field"><span>Descripción</span>
                <textarea id="card-description" class="textarea" rows={isNew ? 6 : 4} value={form.description} onInput={set('description')} readOnly={ro}
                  placeholder="Contexto, criterios de aceptación, enlaces…" />
              </label>
              {isNew && <p class="form-note">Podrás agregar checklist y comentarios después de crear la tarjeta.</p>}
              {!isNew && detail && <Checklist cardId={cardId} items={detail.checklist} people={people} canEdit={canEdit} onChanged={loadDetail} />}
              {!isNew && detail && (
                <section class="field">
                  <span>Actividad y comentarios</span>
                  <Timeline detail={detail} state={state} people={people} canEdit={canEdit} onChanged={loadDetail} />
                  {canEdit && <Composer cardId={cardId} people={people} onSent={loadDetail} />}
                </section>
              )}
            </div>

            <aside class="card-side">
              <label class="field"><span>Tipo</span>
                <select id="card-type" class="select" value={form.typeId ?? ''} onChange={setNum('typeId')} disabled={ro}>
                  <option value="">Sin tipo</option>
                  {state.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
              <label class="field"><span>Columna</span>
                <select id="card-column" class="select" value={form.columnId} onChange={setNum('columnId')} disabled={ro}>
                  {state.columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              {timing?.sla && (
                <div class="field" data-testid="timing">
                  <span>Tiempo en {column.name}</span>
                  <span class={`age ${{ ok: 'ok', warn: 'warn', late: 'bad' }[timing.sla]}`}><Icon name="clock" />{num(timing.days)} de {num(timing.expected)} días hábiles</span>
                  <span class="progress"><i class={`p-${timing.sla}`} style={{ width: `${Math.min(100, (timing.days / timing.expected) * 100)}%` }} /></span>
                </div>
              )}
              <div class="field"><span>Prioridad</span>
                <div class="seg" role="group" aria-label="Prioridad">
                  {Object.entries(PRIORITY).map(([key, p]) => (
                    <button type="button" key={key} aria-pressed={form.priority === key} disabled={ro}
                      onClick={() => setForm((f) => ({ ...f, priority: key }))}>
                      <span class={`prio p-${key}`}><PriorityIcon level={key} /></span>{p.label}
                    </button>
                  ))}
                </div>
              </div>
              <label class="field"><span>Solicitante</span>
                <select id="card-requester" class="select" value={form.requesterId ?? ''} onChange={setNum('requesterId')} disabled={ro}>
                  <option value="">Sin solicitante</option>
                  {state.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label class="field"><span>Responsable</span>
                <select id="card-assignee" class="select" value={form.assigneeId ?? ''} onChange={setNum('assigneeId')} disabled={ro}>
                  <option value="">Sin asignar</option>
                  {state.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label class="field"><span>Fecha límite</span>
                <input id="card-due" class="input" type="date" value={form.dueDate} onInput={set('dueDate')} readOnly={ro} />
              </label>
              <div class="field"><span>Etiquetas</span>
                {state.labels.length === 0
                  ? <p class="form-note">Este tablero no tiene etiquetas. El dueño puede crearlas en Configurar.</p>
                  : (
                    <div class="label-pick">
                      {state.labels.map((l) => (
                        <button type="button" key={l.id} class="chip" aria-pressed={form.labelIds.includes(l.id)} disabled={ro} onClick={() => toggleLabel(l.id)}>
                          <i class="sq" style={{ background: l.color, borderRadius: '50%' }} />{l.name}
                        </button>
                      ))}
                    </div>
                  )}
              </div>
              {!isNew && canEdit && !live.blocked && (
                <div class="field">
                  {!blocking && <button type="button" class="btn danger" onClick={() => setBlocking(true)}><Icon name="lock" />Bloquear</button>}
                  {blocking && (
                    <div class="block-form">
                      <label class="field"><span>Motivo del bloqueo</span>
                        <input id="block-reason" class="input" value={reason} maxLength={300} autoFocus placeholder="Ej. falta definir roles"
                          onInput={(e) => setReason(e.currentTarget.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); blockNow(); } }} />
                      </label>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button type="button" class="btn sm danger solid" disabled={!reason.trim()} onClick={blockNow}>Bloquear tarjeta</button>
                        <button type="button" class="btn sm" onClick={() => { setBlocking(false); setReason(''); }}>Cancelar</button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </aside>
          </div>
          <FormError error={error} />
        </div>

        {canEdit && (
          <div class="drawer-foot">
            {!isNew && !confirmDelete && <button type="button" class="btn ghost danger" onClick={() => setConfirmDelete(true)}><Icon name="trash" />Eliminar</button>}
            {confirmDelete && (
              <div class="confirm-row">
                ¿Eliminar {live.code}? No se puede deshacer.
                <button type="button" class="btn sm danger solid" onClick={remove} disabled={busy}>Sí, eliminar</button>
                <button type="button" class="btn sm" onClick={() => setConfirmDelete(false)}>No</button>
              </div>
            )}
            <span class="spacer" />
            {!isNew && dirty && <span class="form-note">Cambios sin guardar</span>}
            <button type="button" class="btn ghost" onClick={onClose}>{isNew || dirty ? 'Cancelar' : 'Cerrar'}</button>
            <button class="btn primary" disabled={busy || !form.title.trim() || (!isNew && !dirty)}>
              {isNew ? 'Crear tarjeta' : 'Guardar'}
            </button>
          </div>
        )}
      </form>
    </Overlay>
  );
}

import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../lib/api.js';
import { cardsInColumn } from '../lib/board-state.js';
import { me, toast } from '../store.js';
import { Icon, Overlay, FormError, PRIORITY, PriorityIcon } from './ui.jsx';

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

export function CardDrawer({ state, cardId, newInColumn, canEdit, onSaved, onDeleted, onClose }) {
  const isNew = !cardId;
  const live = isNew ? null : state.cards.find((c) => c.id === cardId);
  const defaults = { typeId: state.types[0]?.id ?? null, columnId: newInColumn ?? state.columns[0]?.id, requesterId: me.value.id };
  const [form, setForm] = useState(() => toForm(live, defaults));
  const [base, setBase] = useState(live);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleRef = useRef();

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

  // The card was deleted by someone else.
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

  const type = state.types.find((t) => t.id === form.typeId);
  const ro = !canEdit;

  return (
    <Overlay onClose={onClose} label={isNew ? 'Nueva tarjeta' : `Tarjeta ${live.code}`}>
      <form class="drawer" onSubmit={save} data-testid="card-drawer">
        <div class="drawer-head">
          {type && <span class="type"><i class="sq" style={{ background: type.color }} />{type.name}</span>}
          <code class="muted">{isNew ? 'Nueva tarjeta' : live.code}</code>
          <span class="spacer" />
          <button type="button" class="btn ghost icon-btn" aria-label="Cerrar" onClick={onClose}><Icon name="close" /></button>
        </div>
        <div class="drawer-body">
          {changedRemotely && dirty && (
            <div class="banner" role="alert">
              <Icon name="alert" size={16} />Alguien cambió esta tarjeta mientras la editabas. Si guardas, tus cambios reemplazan los suyos.
              <button type="button" class="btn sm" onClick={() => { setForm(toForm(live, defaults)); setBase(live); }}>Descartar los míos y ver los suyos</button>
            </div>
          )}
          <label class="field"><span>Título</span>
            <textarea ref={titleRef} id="card-title" class="input title-input" rows={2} value={form.title} onInput={set('title')}
              required maxLength={200} readOnly={ro} placeholder="¿Qué hay que hacer?"
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } }} />
          </label>

          <div class="grid-2">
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
          </div>

          <div class="field"><span>Prioridad</span>
            <div class="seg" role="group" aria-label="Prioridad">
              {Object.entries(PRIORITY).map(([key, p]) => (
                <button type="button" key={key} aria-pressed={form.priority === key} disabled={ro} class={`p-${key}`}
                  onClick={() => setForm((f) => ({ ...f, priority: key }))}>
                  <span class={`prio p-${key}`}><PriorityIcon level={key} /></span>{p.label}
                </button>
              ))}
            </div>
          </div>

          <div class="grid-2">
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
          </div>

          <label class="field" style={{ maxWidth: '220px' }}><span>Fecha límite</span>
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

          <label class="field"><span>Descripción</span>
            <textarea id="card-description" class="textarea" rows={6} value={form.description} onInput={set('description')} readOnly={ro}
              placeholder="Contexto, criterios de aceptación, enlaces…" />
          </label>
          <FormError error={error} />
        </div>

        {canEdit && (
          <div class="drawer-foot">
            {!isNew && !confirmDelete && <button type="button" class="btn danger" onClick={() => setConfirmDelete(true)}><Icon name="trash" />Eliminar</button>}
            {confirmDelete && (
              <div class="confirm-row">
                ¿Eliminar {live.code}? No se puede deshacer.
                <button type="button" class="btn sm danger solid" onClick={remove} disabled={busy}>Sí, eliminar</button>
                <button type="button" class="btn sm" onClick={() => setConfirmDelete(false)}>No</button>
              </div>
            )}
            <span class="spacer" />
            <button type="button" class="btn ghost" onClick={onClose}>Cancelar</button>
            <button class="btn primary" disabled={busy || !form.title.trim() || (!isNew && !dirty)}>
              {isNew ? 'Crear tarjeta' : 'Guardar'}
            </button>
          </div>
        )}
      </form>
    </Overlay>
  );
}

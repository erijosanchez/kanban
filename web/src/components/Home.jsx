import { useEffect, useState } from 'preact/hooks';
import { api } from '../lib/api.js';
import { suggestPrefix } from '../lib/board-state.js';
import { navigate } from '../store.js';
import { Icon, Link, Avatar, Overlay, FormError } from './ui.jsx';

const ROLE_LABEL = { owner: 'Dueño', editor: 'Editor', viewer: 'Lector', admin: 'Admin' };

function NewBoardDialog({ onClose }) {
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('');
  const [prefixTouched, setPrefixTouched] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState([]);
  const [templateId, setTemplateId] = useState('');
  useEffect(() => { api.get('/api/templates').then(setTemplates, () => {}); }, []);
  const chosen = templates.find((t) => String(t.id) === templateId);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const board = await api.post('/api/boards', { name, prefix, templateId: templateId ? Number(templateId) : null });
      navigate(`/b/${board.board.id}`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Overlay onClose={onClose} center label="Nuevo tablero">
      <div class="dialog">
        <h2>Nuevo tablero</h2>
        <form onSubmit={submit}>
          <label class="field"><span>Nombre</span>
            <input id="board-name" class="input" value={name} required maxLength={80} autofocus placeholder="Ej. Portal del Cliente"
              onInput={(e) => { setName(e.currentTarget.value); if (!prefixTouched) setPrefix(suggestPrefix(e.currentTarget.value)); }} />
          </label>
          <label class="field"><span>Prefijo de las tarjetas</span>
            <input id="board-prefix" class="input code" value={prefix} required maxLength={6} placeholder="PC"
              onInput={(e) => { setPrefixTouched(true); setPrefix(e.currentTarget.value.toUpperCase()); }} />
          </label>
          <label class="field"><span>Empezar con</span>
            <select id="board-template" class="select" value={templateId} onChange={(e) => setTemplateId(e.currentTarget.value)}>
              <option value="">Columnas por defecto</option>
              {templates.map((t) => <option key={t.id} value={t.id}>Plantilla: {t.name}</option>)}
            </select>
          </label>
          <p class="form-note">
            Las tarjetas se numeran {prefix || 'PC'}-1, {prefix || 'PC'}-2…{' '}
            {chosen
              ? `Columnas: ${chosen.columns.join(', ')}.`
              : 'Arranca con Backlog, Refinement, Selected, In Progress, Review y Done; puedes cambiarlas después.'}
          </p>
          <FormError error={error} />
          <div class="actions">
            <button type="button" class="btn ghost" onClick={onClose}>Cancelar</button>
            <button class="btn primary" disabled={busy}>Crear tablero</button>
          </div>
        </form>
      </div>
    </Overlay>
  );
}

function BoardCard({ b }) {
  const total = b.total || 1;
  return (
    <Link href={`/b/${b.id}`} class="bcard" data-board={b.prefix}>
      <div class="row"><code>{b.prefix}</code><span class="spacer" /><span class="role-tag">{ROLE_LABEL[b.myRole]}</span></div>
      <h3>{b.name}</h3>
      <div class="flow" title={`${b.counts.todo} por empezar · ${b.counts.doing} en trabajo · ${b.counts.done} terminadas`}>
        {b.total > 0 && <>
          <i class="f-todo" style={{ flex: b.counts.todo / total }} />
          <i class="f-doing" style={{ flex: b.counts.doing / total }} />
          <i class="f-done" style={{ flex: b.counts.done / total }} />
        </>}
      </div>
      <div class="row">
        <div class="stack">{b.members.slice(0, 5).map((m) => <Avatar key={m.id} user={m} size="sm" />)}</div>
        <span class="spacer" />
        <span>{b.total} {b.total === 1 ? 'tarjeta' : 'tarjetas'}</span>
      </div>
    </Link>
  );
}

export function Home() {
  const [boards, setBoards] = useState(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  useEffect(() => { api.get('/api/boards').then(setBoards, (e) => setError(e.message)); }, []);

  const active = boards?.filter((b) => !b.archived) ?? [];
  const archived = boards?.filter((b) => b.archived) ?? [];

  return (
    <div class="page"><div class="page-inner">
      <div class="page-head">
        <h1>Tableros</h1>
        <span class="spacer" />
        <button class="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />Nuevo tablero</button>
      </div>
      <FormError error={error} />
      {boards && active.length === 0 && (
        <div class="empty">
          <h2>Aún no tienes tableros</h2>
          <p>Crea uno por cada app o proyecto. Si esperas ver uno, pide al dueño que te agregue.</p>
          <button class="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />Crear el primero</button>
        </div>
      )}
      {active.length > 0 && (
        <div class="boards-grid">
          {active.map((b) => <BoardCard key={b.id} b={b} />)}
          <button class="bcard new" onClick={() => setCreating(true)}><Icon name="plus" size={16} /> Nuevo tablero</button>
        </div>
      )}
      {archived.length > 0 && (
        <details>
          <summary class="muted">Archivados ({archived.length})</summary>
          <div class="boards-grid" style={{ marginTop: '12px' }}>{archived.map((b) => <BoardCard key={b.id} b={b} />)}</div>
        </details>
      )}
      {creating && <NewBoardDialog onClose={() => setCreating(false)} />}
    </div></div>
  );
}

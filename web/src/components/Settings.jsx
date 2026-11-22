import { useEffect, useState } from 'preact/hooks';
import { api } from '../lib/api.js';
import { cardsInColumn } from '../lib/board-state.js';
import { me, toast, navigate } from '../store.js';
import { Icon, Overlay, Avatar } from './ui.jsx';

const COUNTS_AS = { todo: 'Por empezar', doing: 'En trabajo', done: 'Terminado' };
const ROLES = { owner: 'Dueño', editor: 'Editor', viewer: 'Lector' };
const PALETTE = ['#0E8FB3', '#1E9A5E', '#B0459E', '#D93A2E', '#2F4FE0', '#B4561B', '#7C8294', '#C2306A'];

/** Runs a settings mutation, reports errors and refreshes the board. */
function useAction(reload) {
  return async (fn, okMessage) => {
    try {
      await fn();
      if (okMessage) toast(okMessage);
      await reload();
      return true;
    } catch (e) {
      toast(e.message, { kind: 'error', ms: 6000 });
      await reload();
      return false;
    }
  };
}

const numOrNull = (v) => (v === '' ? null : Number(v));

function ColumnRow({ col, index, count, columns, run }) {
  const [name, setName] = useState(col.name);
  const [deleting, setDeleting] = useState(false);
  const [moveTo, setMoveTo] = useState(columns.find((c) => c.id !== col.id)?.id);
  useEffect(() => setName(col.name), [col.name]);

  const patch = (body) => run(() => api.patch(`/api/columns/${col.id}`, body));
  const saveName = () => { if (name.trim() && name !== col.name) patch({ name }); else setName(col.name); };

  return (
    <div class={`cfg-row ${deleting ? 'danger-zone' : ''}`} data-testid={`column-row-${col.name}`}>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <button class="btn ghost icon-btn sm" aria-label={`Subir ${col.name}`} disabled={index === 0} onClick={() => patch({ index: index - 1 })}><Icon name="up" /></button>
        <button class="btn ghost icon-btn sm" aria-label={`Bajar ${col.name}`} disabled={index === columns.length - 1} onClick={() => patch({ index: index + 1 })}><Icon name="down" /></button>
      </div>
      <label class="mini grow"><span>Nombre</span>
        <input class="input sm" value={name} maxLength={60} aria-label="Nombre de la columna"
          onInput={(e) => setName(e.currentTarget.value)} onBlur={saveName} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      </label>
      <label class="mini"><span>Límite WIP</span>
        <input class="input sm num" type="number" min="1" max="999" placeholder="—" defaultValue={col.wipLimit ?? ''} key={`w${col.wipLimit}`}
          aria-label={`Límite WIP de ${col.name}`}
          onChange={(e) => patch({ wipLimit: numOrNull(e.currentTarget.value) })} />
      </label>
      <label class="mini"><span>Al superarlo</span>
        <select class="select sm" value={col.wipMode} aria-label={`Modo WIP de ${col.name}`} onChange={(e) => patch({ wipMode: e.currentTarget.value })}>
          <option value="warn">Solo avisar</option><option value="block">Bloquear</option>
        </select>
      </label>
      <label class="mini"><span>Días esperados</span>
        <input class="input sm num" type="number" min="1" max="365" placeholder="—" defaultValue={col.slaDays ?? ''} key={`s${col.slaDays}`}
          aria-label={`Días esperados en ${col.name}`}
          onChange={(e) => patch({ slaDays: numOrNull(e.currentTarget.value) })} />
      </label>
      <label class="mini"><span>Cuenta como</span>
        <select class="select sm" value={col.countsAs} onChange={(e) => patch({ countsAs: e.currentTarget.value })}>
          {Object.entries(COUNTS_AS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      {!deleting && <button class="btn ghost icon-btn sm danger" aria-label={`Quitar ${col.name}`} onClick={() => setDeleting(true)} disabled={columns.length <= 1}><Icon name="trash" /></button>}
      {deleting && (
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', flexBasis: '100%' }}>
          {count > 0 ? (
            <>
              <span>Tiene {count} {count === 1 ? 'tarjeta' : 'tarjetas'}. Moverlas a</span>
              <select class="select sm" value={moveTo} onChange={(e) => setMoveTo(Number(e.currentTarget.value))} style={{ width: 'auto' }}>
                {columns.filter((c) => c.id !== col.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </>
          ) : <span>¿Quitar la columna {col.name}?</span>}
          <button class="btn sm danger solid" onClick={() => run(() => api.del(`/api/columns/${col.id}${count ? `?moveTo=${moveTo}` : ''}`), `Columna ${col.name} quitada`)}>Quitar</button>
          <button class="btn sm" onClick={() => setDeleting(false)}>Cancelar</button>
        </div>
      )}
    </div>
  );
}

function ColumnsTab({ state, run }) {
  const [name, setName] = useState('');
  const add = async (e) => {
    e.preventDefault();
    if (await run(() => api.post(`/api/boards/${state.board.id}/columns`, { name, index: Math.max(0, state.columns.length - 1) }), `Columna ${name} agregada`)) setName('');
  };
  return (
    <>
      <p class="form-note">El límite WIP marca la columna en rojo al superarse; con "Bloquear" no deja soltar más tarjetas. Los días esperados son días hábiles: al llegar al 75 % la tarjeta se marca en ámbar y al superarlos, en rojo. Ajusta prioridades y feriados en la pestaña Tiempos.</p>
      <div class="cfg-list">
        {state.columns.map((c, i) => (
          <ColumnRow key={c.id} col={c} index={i} columns={state.columns} run={run} count={cardsInColumn(state, c.id).length} />
        ))}
      </div>
      <form onSubmit={add} style={{ display: 'flex', gap: '8px' }}>
        <input id="new-column-name" class="input" placeholder="Nombre de la nueva columna" value={name} required maxLength={60} onInput={(e) => setName(e.currentTarget.value)} />
        <button class="btn"><Icon name="plus" />Agregar columna</button>
      </form>
    </>
  );
}

function NamedColorTab({ items, kind, state, run }) {
  const base = kind === 'types' ? 'types' : 'labels';
  const noun = kind === 'types' ? 'tipo' : 'etiqueta';
  const [name, setName] = useState('');
  const [color, setColor] = useState(PALETTE[items.length % PALETTE.length]);
  const add = async (e) => {
    e.preventDefault();
    if (await run(() => api.post(`/api/boards/${state.board.id}/${base}`, { name, color }))) {
      setName('');
      setColor(PALETTE[(items.length + 1) % PALETTE.length]);
    }
  };
  return (
    <>
      <div class="cfg-list">
        {items.length === 0 && <p class="form-note">Aún no hay {kind === 'types' ? 'tipos' : 'etiquetas'}.</p>}
        {items.map((it) => (
          <div class="cfg-row" key={it.id}>
            <input type="color" class="color-input" value={it.color} aria-label={`Color de ${it.name}`}
              onChange={(e) => run(() => api.patch(`/api/${base}/${it.id}`, { color: e.currentTarget.value }))} />
            <input class="input sm grow" defaultValue={it.name} key={it.name} maxLength={40} aria-label={`Nombre de ${it.name}`}
              onBlur={(e) => { const v = e.currentTarget.value.trim(); if (v && v !== it.name) run(() => api.patch(`/api/${base}/${it.id}`, { name: v })); }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
            <button class="btn ghost icon-btn sm danger" aria-label={`Eliminar ${it.name}`}
              onClick={() => run(() => api.del(`/api/${base}/${it.id}`), `${noun[0].toUpperCase() + noun.slice(1)} ${it.name} eliminad${kind === 'types' ? 'o' : 'a'}`)}>
              <Icon name="trash" />
            </button>
          </div>
        ))}
      </div>
      <form onSubmit={add} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        <input type="color" class="color-input" value={color} onInput={(e) => setColor(e.currentTarget.value)} aria-label="Color" />
        <input id={`new-${base}-name`} class="input" placeholder={`Nombre del nuevo ${noun === 'tipo' ? 'tipo' : 'etiqueta'}`} value={name} required maxLength={40} onInput={(e) => setName(e.currentTarget.value)} />
        <button class="btn"><Icon name="plus" />Agregar</button>
      </form>
      {kind === 'types' && <p class="form-note">Si eliminas un tipo, sus tarjetas quedan "sin tipo".</p>}
    </>
  );
}

function MembersTab({ state, run }) {
  const [users, setUsers] = useState([]);
  const [pick, setPick] = useState('');
  const [role, setRole] = useState('editor');
  useEffect(() => { api.get('/api/users').then(setUsers, () => {}); }, []);
  const memberIds = new Set(state.members.map((m) => m.id));
  const candidates = users.filter((u) => !memberIds.has(u.id) && u.active !== false);

  return (
    <>
      <p class="form-note">Dueño: configura el tablero. Editor: crea y mueve tarjetas. Lector: solo ve. Los administradores ven todos los tableros.</p>
      <div class="cfg-list">
        {state.members.map((m) => (
          <div class="cfg-row" key={m.id}>
            <Avatar user={m} /><span class="grow">{m.name}{m.id === me.value.id && <span class="muted"> (tú)</span>}</span>
            <select class="select sm" style={{ width: 'auto' }} value={m.role} aria-label={`Rol de ${m.name}`}
              onChange={(e) => run(() => api.put(`/api/boards/${state.board.id}/members/${m.id}`, { role: e.currentTarget.value }))}>
              {Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button class="btn ghost sm danger" onClick={() => run(() => api.del(`/api/boards/${state.board.id}/members/${m.id}`), `${m.name} ya no es miembro`)}>Quitar</button>
          </div>
        ))}
      </div>
      <form style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }} onSubmit={async (e) => {
        e.preventDefault();
        if (pick && await run(() => api.put(`/api/boards/${state.board.id}/members/${pick}`, { role }))) setPick('');
      }}>
        <select id="add-member" class="select" style={{ flex: '1 1 200px', width: 'auto' }} value={pick} onChange={(e) => setPick(e.currentTarget.value)}>
          <option value="">{candidates.length ? 'Elegir persona…' : 'Todos ya son miembros'}</option>
          {candidates.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <select id="add-member-role" class="select" style={{ width: 'auto' }} value={role} onChange={(e) => setRole(e.currentTarget.value)}>
          {Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button class="btn" disabled={!pick}><Icon name="plus" />Agregar miembro</button>
      </form>
    </>
  );
}

const DAYS = [[1, 'Lun'], [2, 'Mar'], [3, 'Mié'], [4, 'Jue'], [5, 'Vie'], [6, 'Sáb'], [0, 'Dom']];
const PRIO = [['urgent', 'Urgente'], ['high', 'Alta'], ['medium', 'Media'], ['low', 'Baja']];

function TimesTab({ state, run }) {
  const b = state.board;
  const [pct, setPct] = useState({ ...b.priorityPct });
  const [days, setDays] = useState(b.workDays);
  const [holidays, setHolidays] = useState(b.holidays);
  const [hDate, setHDate] = useState('');
  const [hName, setHName] = useState('');
  const dirty = JSON.stringify(pct) !== JSON.stringify(b.priorityPct) || days.join() !== b.workDays.join()
    || JSON.stringify(holidays) !== JSON.stringify(b.holidays);
  const toggleDay = (d) => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort());
  const addHoliday = () => {
    if (!hDate || holidays.some((h) => h.date === hDate)) return;
    setHolidays([...holidays, { date: hDate, name: hName.trim() }].sort((x, y) => (x.date < y.date ? -1 : 1)));
    setHDate('');
    setHName('');
  };
  const save = () => run(() => api.patch(`/api/boards/${b.id}`, {
    priorityPct: Object.fromEntries(Object.entries(pct).map(([k, v]) => [k, Number(v)])), workDays: days, holidays,
  }), 'Tiempos guardados');

  return (
    <>
      <section class="field">
        <span>Tiempo según prioridad</span>
        <p class="form-note">Porcentaje de los días esperados de cada columna. Con 50 %, una tarjeta Urgente en una columna de 4 días tiene 2.</p>
        <div class="cfg-row">
          {PRIO.map(([k, label]) => (
            <label class="mini" key={k}><span>{label}</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <input class="input sm num" type="number" min="10" max="500" step="5" value={pct[k]} aria-label={`Porcentaje ${label}`}
                  onInput={(e) => setPct({ ...pct, [k]: e.currentTarget.value })} />%
              </span>
            </label>
          ))}
        </div>
      </section>
      <section class="field">
        <span>Días laborables</span>
        <div class="label-pick">
          {DAYS.map(([d, label]) => (
            <button type="button" key={d} class="chip" aria-pressed={days.includes(d)} onClick={() => toggleDay(d)}>{label}</button>
          ))}
        </div>
      </section>
      <section class="field">
        <span>Feriados</span>
        <p class="form-note">No cuentan como días hábiles y ese día no se envían alertas.</p>
        <div class="cfg-list">
          {holidays.map((h) => (
            <div class="cfg-row" key={h.date}>
              <code>{h.date}</code><span class="grow">{h.name || <span class="muted">Sin nombre</span>}</span>
              <button type="button" class="btn ghost icon-btn sm danger" aria-label={`Quitar feriado ${h.date}`}
                onClick={() => setHolidays(holidays.filter((x) => x.date !== h.date))}><Icon name="trash" /></button>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <input id="holiday-date" type="date" class="input" style={{ width: 'auto' }} value={hDate} onInput={(e) => setHDate(e.currentTarget.value)} />
          <input id="holiday-name" class="input" style={{ flex: '1 1 160px', width: 'auto' }} placeholder="Nombre (opcional)" value={hName} maxLength={60}
            onInput={(e) => setHName(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') addHoliday(); }} />
          <button type="button" class="btn" onClick={addHoliday} disabled={!hDate}><Icon name="plus" />Agregar feriado</button>
        </div>
      </section>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button class="btn primary" onClick={save} disabled={!dirty || !days.length}>Guardar tiempos</button>
      </div>
    </>
  );
}

function TemplatesSection({ state }) {
  const [templates, setTemplates] = useState([]);
  const [name, setName] = useState('');
  const load = () => api.get('/api/templates').then(setTemplates, () => {});
  useEffect(() => { load(); }, []);
  const save = async (e) => {
    e.preventDefault();
    try {
      await api.post(`/api/boards/${state.board.id}/template`, { name });
      toast(`Plantilla ${name} guardada`);
      setName('');
      load();
    } catch (err) { toast(err.message, { kind: 'error' }); }
  };
  const remove = async (t) => {
    try { await api.del(`/api/templates/${t.id}`); toast(`Plantilla ${t.name} eliminada`); load(); } catch (err) { toast(err.message, { kind: 'error' }); }
  };
  const canDelete = (t) => t.createdBy === me.value.id || me.value.role === 'admin';
  return (
    <section class="field">
      <span>Plantillas</span>
      <p class="form-note">Guarda las columnas, tipos, etiquetas, prioridades y calendario de este tablero para crear otros iguales. No se copian tarjetas ni miembros.</p>
      <form style={{ display: 'flex', gap: '8px' }} onSubmit={save}>
        <input id="template-name" class="input" placeholder="Nombre de la plantilla" value={name} required maxLength={60} onInput={(e) => setName(e.currentTarget.value)} />
        <button class="btn" disabled={!name.trim()}>Guardar como plantilla</button>
      </form>
      <div class="cfg-list">
        {templates.map((t) => (
          <div class="cfg-row" key={t.id}>
            <span class="grow"><b>{t.name}</b><br /><span class="muted">{t.columns.join(' → ')}</span></span>
            {canDelete(t) && <button class="btn ghost sm danger" onClick={() => remove(t)} aria-label={`Eliminar plantilla ${t.name}`}><Icon name="trash" /></button>}
          </div>
        ))}
      </div>
    </section>
  );
}

function BoardTab({ state, run }) {
  const [name, setName] = useState(state.board.name);
  return (
    <>
      <TemplatesSection state={state} />
      <form style={{ display: 'flex', gap: '8px', alignItems: 'flex-end' }} onSubmit={(e) => {
        e.preventDefault();
        run(() => api.patch(`/api/boards/${state.board.id}`, { name }), 'Nombre actualizado');
      }}>
        <label class="field" style={{ flex: 1 }}><span>Nombre del tablero</span>
          <input id="board-rename" class="input" value={name} required maxLength={80} onInput={(e) => setName(e.currentTarget.value)} />
        </label>
        <button class="btn" disabled={!name.trim() || name === state.board.name}>Guardar</button>
      </form>
      <p class="form-note">Prefijo de tarjetas: <code>{state.board.prefix}</code> (no se puede cambiar).</p>
      <div class="cfg-row">
        <span class="grow">{state.board.archived ? 'Este tablero está archivado.' : 'Archivar lo oculta de la lista principal; nada se borra.'}</span>
        <button class="btn" onClick={async () => {
          const archived = !state.board.archived;
          if (await run(() => api.patch(`/api/boards/${state.board.id}`, { archived }), archived ? 'Tablero archivado' : 'Tablero restaurado') && archived) navigate('/');
        }}>{state.board.archived ? 'Restaurar' : 'Archivar tablero'}</button>
      </div>
    </>
  );
}

export function SettingsDrawer({ state, onClose, reload }) {
  const [tab, setTab] = useState('columns');
  const run = useAction(reload);
  const tabs = { columns: 'Columnas', times: 'Tiempos', types: 'Tipos', labels: 'Etiquetas', members: 'Miembros', board: 'Tablero' };
  return (
    <Overlay onClose={onClose} label="Configurar tablero">
      <div class="drawer wide" data-testid="settings">
        <div class="drawer-head">
          <h2>Configurar · {state.board.name}</h2>
          <span class="spacer" />
          <button class="btn ghost icon-btn" aria-label="Cerrar" onClick={onClose}><Icon name="close" /></button>
        </div>
        <div class="drawer-body">
          <div class="tabs" role="tablist">
            {Object.entries(tabs).map(([k, v]) => (
              <button key={k} class="tab" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{v}</button>
            ))}
          </div>
          {tab === 'columns' && <ColumnsTab state={state} run={run} />}
          {tab === 'times' && <TimesTab state={state} run={run} />}
          {tab === 'types' && <NamedColorTab kind="types" items={state.types} state={state} run={run} />}
          {tab === 'labels' && <NamedColorTab kind="labels" items={state.labels} state={state} run={run} />}
          {tab === 'members' && <MembersTab state={state} run={run} />}
          {tab === 'board' && <BoardTab state={state} run={run} />}
        </div>
      </div>
    </Overlay>
  );
}

import { generateKeyBetween } from 'fractional-indexing';
import { tx } from './db.js';
import {
  hashPassword, verifyPassword, newToken, hashToken, initialsFor, colorFor, SESSION_DAYS, INVITE_DAYS,
} from './auth.js';
import { badRequest, unauthorized, forbidden, notFound, conflict } from './errors.js';

export const DEFAULT_COLUMNS = [
  { name: 'Backlog', countsAs: 'todo' },
  { name: 'Refinement', countsAs: 'todo', slaDays: 3 },
  { name: 'Selected', countsAs: 'todo' },
  { name: 'In Progress', countsAs: 'doing', wipLimit: 5, slaDays: 5 },
  { name: 'Review', countsAs: 'doing', wipLimit: 4, slaDays: 2 },
  { name: 'Done', countsAs: 'done' },
];
export const DEFAULT_TYPES = [
  { name: 'Historia', color: '#0E8FB3' },
  { name: 'Tarea', color: '#1E9A5E' },
  { name: 'Spike', color: '#B0459E' },
  { name: 'Defecto', color: '#D93A2E' },
];
export const PRIORITIES = ['urgent', 'high', 'medium', 'low'];
const ROLE_RANK = { viewer: 1, editor: 2, owner: 3 };
const REPLAY_LIMIT = 1000;
const DAY_MS = 86_400_000;

const now = () => new Date().toISOString();
const isEmail = (s) => typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const isColor = (s) => typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

function cleanText(value, field, { max = 200, required = true } = {}) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string') throw badRequest(`${field} es obligatorio.`);
  const v = value.trim();
  if (required && !v) throw badRequest(`${field} es obligatorio.`);
  if (v.length > max) throw badRequest(`${field} admite hasta ${max} caracteres.`);
  return v;
}

function checkPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw badRequest('La contraseña debe tener al menos 8 caracteres.');
  }
  if (password.length > 200) throw badRequest('La contraseña es demasiado larga.');
}

// ---------- mappers ----------
const userPublic = (u) => ({ id: u.id, name: u.name, initials: u.initials, color: u.color });
const userFull = (u) => ({ ...userPublic(u), email: u.email, role: u.role, active: !!u.active });
const columnDto = (c) => ({
  id: c.id, boardId: c.board_id, name: c.name, position: c.position, wipLimit: c.wip_limit,
  wipMode: c.wip_mode, countsAs: c.counts_as, slaDays: c.sla_days,
});
const typeDto = (t) => ({ id: t.id, name: t.name, color: t.color, position: t.position });
const labelDto = (l) => ({ id: l.id, name: l.name, color: l.color });
const boardDto = (b) => ({ id: b.id, name: b.name, prefix: b.prefix, archived: !!b.archived });

export function createService(db, { onEvents = () => {} } = {}) {
  const q = (sql) => db.prepare(sql);

  // ---------- events ----------
  function recordEvent(pending, boardId, userId, type, data, cardId = null) {
    const payload = JSON.stringify({ type, data });
    const { lastInsertRowid } = q(
      'INSERT INTO activity (board_id, card_id, user_id, type, payload) VALUES (?, ?, ?, ?, ?)',
    ).run(boardId, cardId, userId, type, payload);
    pending.push({ seq: Number(lastInsertRowid), boardId, by: userId, type, data });
  }

  /** Runs a mutation in a transaction and publishes its events after commit. */
  function mutate(fn) {
    const pending = [];
    const result = tx(db, () => fn(pending));
    if (pending.length) onEvents(pending);
    return result;
  }

  // ---------- users & auth ----------
  const getUser = (id) => q('SELECT * FROM users WHERE id = ?').get(id);
  const countAdmins = () => q("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1").get().n;

  function needsSetup() {
    return q('SELECT COUNT(*) n FROM users').get().n === 0;
  }

  function createSession(userId) {
    const token = newToken();
    q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(hashToken(token), userId, Date.now() + SESSION_DAYS * DAY_MS);
    return token;
  }

  async function insertUser({ name, email, password, role }) {
    const cleanName = cleanText(name, 'El nombre', { max: 80 });
    if (!isEmail(email)) throw badRequest('Escribe un correo válido.');
    checkPassword(password);
    const hash = await hashPassword(password);
    if (q('SELECT 1 FROM users WHERE email = ?').get(email)) {
      throw conflict('Ya existe una cuenta con ese correo.', 'email_taken');
    }
    const { lastInsertRowid } = q(
      'INSERT INTO users (email, name, initials, color, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(email.trim(), cleanName, initialsFor(cleanName), colorFor(email.toLowerCase()), hash, role);
    return getUser(Number(lastInsertRowid));
  }

  async function setup(input) {
    if (!needsSetup()) throw conflict('La configuración inicial ya se hizo.', 'already_setup');
    const user = await insertUser({ ...input, role: 'admin' });
    return { token: createSession(user.id), user: userFull(user) };
  }

  async function login(email, password) {
    const user = typeof email === 'string' ? q('SELECT * FROM users WHERE email = ?').get(email.trim()) : null;
    const ok = user && typeof password === 'string' && (await verifyPassword(password, user.password_hash));
    if (!ok) throw unauthorized('Correo o contraseña incorrectos.');
    if (!user.active) throw forbidden('Tu cuenta está desactivada. Pide a un administrador que la active.');
    return { token: createSession(user.id), user: userFull(user) };
  }

  function userFromSession(token) {
    if (!token) return null;
    const row = q(
      'SELECT u.* , s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
    ).get(hashToken(token));
    if (!row) return null;
    if (row.expires_at < Date.now() || !row.active) {
      q('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
      return null;
    }
    return userFull(row);
  }

  function logout(token) {
    if (token) q('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }

  const requireAdmin = (user) => {
    if (user.role !== 'admin') throw forbidden('Solo un administrador puede hacer esto.');
  };

  function createInvitation(user, { email, role = 'member' }) {
    requireAdmin(user);
    if (!isEmail(email)) throw badRequest('Escribe un correo válido.');
    if (!['admin', 'member'].includes(role)) throw badRequest('Rol no válido.');
    if (q('SELECT 1 FROM users WHERE email = ?').get(email.trim())) {
      throw conflict('Ya existe una cuenta con ese correo.', 'email_taken');
    }
    const token = newToken();
    const expiresAt = Date.now() + INVITE_DAYS * DAY_MS;
    const { lastInsertRowid } = q(
      'INSERT INTO invitations (token_hash, email, role, invited_by, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).run(hashToken(token), email.trim(), role, user.id, expiresAt);
    return { id: Number(lastInsertRowid), email: email.trim(), role, token, expiresAt };
  }

  function listInvitations(user) {
    requireAdmin(user);
    return q('SELECT id, email, role, expires_at FROM invitations WHERE used_at IS NULL AND expires_at > ? ORDER BY id DESC')
      .all(Date.now())
      .map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expires_at }));
  }

  function revokeInvitation(user, id) {
    requireAdmin(user);
    q('DELETE FROM invitations WHERE id = ? AND used_at IS NULL').run(id);
  }

  function findInvitation(token) {
    const inv = typeof token === 'string' ? q('SELECT * FROM invitations WHERE token_hash = ?').get(hashToken(token)) : null;
    if (!inv || inv.used_at || inv.expires_at < Date.now()) {
      throw notFound('La invitación no existe o ya venció. Pide una nueva al administrador.');
    }
    return inv;
  }

  function getInvitation(token) {
    const inv = findInvitation(token);
    return { email: inv.email, role: inv.role };
  }

  async function acceptInvitation(token, { name, password }) {
    const inv = findInvitation(token);
    const user = await insertUser({ name, email: inv.email, password, role: inv.role });
    q('UPDATE invitations SET used_at = ? WHERE id = ?').run(Date.now(), inv.id);
    return { token: createSession(user.id), user: userFull(user) };
  }

  function listUsers(user) {
    const rows = q('SELECT * FROM users ORDER BY name COLLATE NOCASE').all();
    if (user.role === 'admin') return rows.map(userFull);
    return rows.filter((u) => u.active).map(userPublic);
  }

  function updateUser(user, id, { role, active }) {
    requireAdmin(user);
    const target = getUser(id);
    if (!target) throw notFound('No se encontró el usuario.');
    if (role !== undefined && !['admin', 'member'].includes(role)) throw badRequest('Rol no válido.');
    const losingAdmin = target.role === 'admin' && target.active && (role === 'member' || active === false);
    if (losingAdmin && countAdmins() <= 1) throw conflict('Debe quedar al menos un administrador activo.', 'last_admin');
    if (id === user.id && active === false) throw conflict('No puedes desactivar tu propia cuenta.', 'self');
    q('UPDATE users SET role = COALESCE(?, role), active = COALESCE(?, active) WHERE id = ?')
      .run(role ?? null, active === undefined ? null : active ? 1 : 0, id);
    if (active === false) q('DELETE FROM sessions WHERE user_id = ?').run(id);
    return userFull(getUser(id));
  }

  // ---------- board access ----------
  function boardRole(user, boardId) {
    const board = q('SELECT id FROM boards WHERE id = ?').get(boardId);
    if (!board) return null;
    if (user.role === 'admin') return 'owner';
    return q('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?').get(boardId, user.id)?.role ?? null;
  }

  function requireBoard(user, boardId, minRole = 'viewer') {
    const role = boardRole(user, boardId);
    if (!role) throw notFound('No se encontró el tablero o no tienes acceso.');
    if (ROLE_RANK[role] < ROLE_RANK[minRole]) {
      throw forbidden(minRole === 'owner'
        ? 'Solo el dueño del tablero puede cambiar su configuración.'
        : 'Tienes acceso de solo lectura a este tablero.');
    }
    return role;
  }

  /** True if the user can be requester/assignee on the board (member or admin, active). */
  function canBeOnBoard(userId, boardId) {
    const u = getUser(userId);
    if (!u || !u.active) return false;
    return boardRole(userFull(u), boardId) !== null;
  }

  // ---------- snapshots ----------
  const columnsOf = (boardId) => q('SELECT * FROM columns WHERE board_id = ? ORDER BY position').all(boardId).map(columnDto);
  const typesOf = (boardId) => q('SELECT * FROM card_types WHERE board_id = ? ORDER BY position').all(boardId).map(typeDto);
  const labelsOf = (boardId) => q('SELECT * FROM labels WHERE board_id = ? ORDER BY name COLLATE NOCASE').all(boardId).map(labelDto);
  const membersOf = (boardId) => q(
    'SELECT u.*, m.role AS board_role FROM board_members m JOIN users u ON u.id = m.user_id WHERE m.board_id = ? ORDER BY u.name COLLATE NOCASE',
  ).all(boardId).map((u) => ({ ...userPublic(u), role: u.board_role, active: !!u.active }));

  /** Everyone who can be requester/assignee: active members plus active admins. */
  const peopleOf = (boardId) => q(
    `SELECT u.* FROM users u LEFT JOIN board_members m ON m.user_id = u.id AND m.board_id = ?
     WHERE u.active = 1 AND (m.user_id IS NOT NULL OR u.role = 'admin') ORDER BY u.name COLLATE NOCASE`,
  ).all(boardId).map(userPublic);

  function configOf(boardId) {
    return {
      board: boardDto(q('SELECT * FROM boards WHERE id = ?').get(boardId)),
      columns: columnsOf(boardId),
      types: typesOf(boardId),
      labels: labelsOf(boardId),
      members: membersOf(boardId),
      people: peopleOf(boardId),
    };
  }

  function cardDto(row, prefix) {
    const labelIds = q('SELECT label_id FROM card_labels WHERE card_id = ? ORDER BY label_id').all(row.id).map((r) => r.label_id);
    return {
      id: row.id, boardId: row.board_id, number: row.number, code: `${prefix}-${row.number}`,
      columnId: row.column_id, position: row.position, title: row.title, description: row.description,
      typeId: row.type_id, priority: row.priority, requesterId: row.requester_id, assigneeId: row.assignee_id,
      dueDate: row.due_date, enteredColumnAt: row.entered_column_at, version: row.version, labelIds,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  function loadCard(id) {
    const row = q('SELECT c.*, b.prefix FROM cards c JOIN boards b ON b.id = c.board_id WHERE c.id = ?').get(id);
    return row ? cardDto(row, row.prefix) : null;
  }

  const lastSeqOf = (boardId) => q('SELECT COALESCE(MAX(seq), 0) s FROM activity WHERE board_id = ?').get(boardId).s;

  function getBoard(user, boardId) {
    const myRole = requireBoard(user, boardId);
    const config = configOf(boardId);
    const rows = q('SELECT * FROM cards WHERE board_id = ? ORDER BY position').all(boardId);
    return {
      ...config,
      cards: rows.map((r) => cardDto(r, config.board.prefix)),
      myRole,
      lastSeq: lastSeqOf(boardId),
    };
  }

  function listBoards(user) {
    const boards = user.role === 'admin'
      ? q('SELECT b.*, NULL AS my_role FROM boards b ORDER BY b.archived, b.name COLLATE NOCASE').all()
      : q('SELECT b.*, m.role AS my_role FROM boards b JOIN board_members m ON m.board_id = b.id AND m.user_id = ? ORDER BY b.archived, b.name COLLATE NOCASE').all(user.id);
    return boards.map((b) => {
      const counts = { todo: 0, doing: 0, done: 0 };
      for (const r of q('SELECT col.counts_as k, COUNT(*) n FROM cards c JOIN columns col ON col.id = c.column_id WHERE c.board_id = ? GROUP BY col.counts_as').all(b.id)) {
        counts[r.k] = r.n;
      }
      return {
        ...boardDto(b), myRole: b.my_role ?? 'owner', counts,
        total: counts.todo + counts.doing + counts.done, members: membersOf(b.id),
      };
    });
  }

  function emitConfig(pending, boardId, userId) {
    recordEvent(pending, boardId, userId, 'config', configOf(boardId));
  }

  // ---------- boards ----------
  function createBoard(user, { name, prefix }) {
    const cleanName = cleanText(name, 'El nombre del tablero', { max: 80 });
    const cleanPrefix = typeof prefix === 'string' ? prefix.trim().toUpperCase() : '';
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(cleanPrefix)) {
      throw badRequest('El prefijo debe tener de 2 a 6 letras o números y empezar con letra (ej. PC).');
    }
    if (q('SELECT 1 FROM boards WHERE prefix = ?').get(cleanPrefix)) {
      throw conflict(`El prefijo ${cleanPrefix} ya lo usa otro tablero.`, 'prefix_taken');
    }
    const boardId = mutate(() => {
      const id = Number(q('INSERT INTO boards (name, prefix, created_by) VALUES (?, ?, ?)').run(cleanName, cleanPrefix, user.id).lastInsertRowid);
      q('INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, ?)').run(id, user.id, 'owner');
      let pos = null;
      for (const c of DEFAULT_COLUMNS) {
        pos = generateKeyBetween(pos, null);
        q('INSERT INTO columns (board_id, name, position, wip_limit, counts_as, sla_days) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, c.name, pos, c.wipLimit ?? null, c.countsAs, c.slaDays ?? null);
      }
      pos = null;
      for (const t of DEFAULT_TYPES) {
        pos = generateKeyBetween(pos, null);
        q('INSERT INTO card_types (board_id, name, color, position) VALUES (?, ?, ?, ?)').run(id, t.name, t.color, pos);
      }
      return id;
    });
    return getBoard(user, boardId);
  }

  function updateBoard(user, boardId, { name, archived }) {
    requireBoard(user, boardId, 'owner');
    const cleanName = cleanText(name, 'El nombre del tablero', { max: 80, required: false });
    mutate((pending) => {
      q('UPDATE boards SET name = COALESCE(?, name), archived = COALESCE(?, archived) WHERE id = ?')
        .run(cleanName ?? null, archived === undefined ? null : archived ? 1 : 0, boardId);
      emitConfig(pending, boardId, user.id);
    });
    return configOf(boardId);
  }

  // ---------- columns ----------
  function validateColumnFields({ wipLimit, wipMode, countsAs, slaDays }) {
    if (wipLimit !== undefined && wipLimit !== null && !(Number.isInteger(wipLimit) && wipLimit >= 1 && wipLimit <= 999)) {
      throw badRequest('El límite WIP debe ser un número entre 1 y 999, o vacío.');
    }
    if (slaDays !== undefined && slaDays !== null && !(Number.isInteger(slaDays) && slaDays >= 1 && slaDays <= 365)) {
      throw badRequest('El tiempo esperado debe ser entre 1 y 365 días, o vacío.');
    }
    if (wipMode !== undefined && !['warn', 'block'].includes(wipMode)) throw badRequest('Modo WIP no válido.');
    if (countsAs !== undefined && !['todo', 'doing', 'done'].includes(countsAs)) throw badRequest('"Cuenta como" no válido.');
  }

  function positionAtIndex(rows, index) {
    const i = Math.max(0, Math.min(index ?? rows.length, rows.length));
    return generateKeyBetween(rows[i - 1]?.position ?? null, rows[i]?.position ?? null);
  }

  function createColumn(user, boardId, input) {
    requireBoard(user, boardId, 'owner');
    const name = cleanText(input.name, 'El nombre de la columna', { max: 60 });
    validateColumnFields(input);
    if (q('SELECT COUNT(*) n FROM columns WHERE board_id = ?').get(boardId).n >= 30) {
      throw badRequest('Un tablero admite hasta 30 columnas.');
    }
    return mutate((pending) => {
      const rows = q('SELECT id, position FROM columns WHERE board_id = ? ORDER BY position').all(boardId);
      const pos = positionAtIndex(rows, input.index);
      const id = Number(q('INSERT INTO columns (board_id, name, position, wip_limit, wip_mode, counts_as, sla_days) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(boardId, name, pos, input.wipLimit ?? null, input.wipMode ?? 'warn', input.countsAs ?? 'doing', input.slaDays ?? null).lastInsertRowid);
      emitConfig(pending, boardId, user.id);
      return columnDto(q('SELECT * FROM columns WHERE id = ?').get(id));
    });
  }

  function getColumn(columnId) {
    const col = q('SELECT * FROM columns WHERE id = ?').get(columnId);
    if (!col) throw notFound('No se encontró la columna.');
    return col;
  }

  function updateColumn(user, columnId, input) {
    const col = getColumn(columnId);
    requireBoard(user, col.board_id, 'owner');
    const name = cleanText(input.name, 'El nombre de la columna', { max: 60, required: false });
    validateColumnFields(input);
    return mutate((pending) => {
      let position = col.position;
      if (input.index !== undefined) {
        if (!Number.isInteger(input.index)) throw badRequest('Posición no válida.');
        const others = q('SELECT id, position FROM columns WHERE board_id = ? AND id != ? ORDER BY position').all(col.board_id, columnId);
        position = positionAtIndex(others, input.index);
      }
      const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
      q(`UPDATE columns SET name = ?, position = ?, wip_limit = ?, wip_mode = ?, counts_as = ?, sla_days = ? WHERE id = ?`).run(
        name ?? col.name, position,
        has('wipLimit') ? input.wipLimit : col.wip_limit,
        input.wipMode ?? col.wip_mode, input.countsAs ?? col.counts_as,
        has('slaDays') ? input.slaDays : col.sla_days,
        columnId,
      );
      emitConfig(pending, col.board_id, user.id);
      return columnDto(q('SELECT * FROM columns WHERE id = ?').get(columnId));
    });
  }

  function deleteColumn(user, columnId, moveToId) {
    const col = getColumn(columnId);
    requireBoard(user, col.board_id, 'owner');
    const cardCount = q('SELECT COUNT(*) n FROM cards WHERE column_id = ?').get(columnId).n;
    if (q('SELECT COUNT(*) n FROM columns WHERE board_id = ?').get(col.board_id).n <= 1) {
      throw conflict('El tablero necesita al menos una columna.', 'last_column');
    }
    let target = null;
    if (cardCount > 0) {
      if (!moveToId) throw badRequest('La columna tiene tarjetas. Elige a qué columna moverlas.', 'move_required');
      target = getColumn(moveToId);
      if (target.board_id !== col.board_id || target.id === col.id) throw badRequest('Columna de destino no válida.');
    }
    mutate((pending) => {
      if (target) {
        const moving = q('SELECT id FROM cards WHERE column_id = ? ORDER BY position').all(columnId);
        let last = q('SELECT position FROM cards WHERE column_id = ? ORDER BY position DESC LIMIT 1').get(target.id)?.position ?? null;
        const ts = now();
        for (const { id } of moving) {
          last = generateKeyBetween(last, null);
          q('UPDATE cards SET column_id = ?, position = ?, entered_column_at = ?, version = version + 1, updated_at = ? WHERE id = ?')
            .run(target.id, last, ts, ts, id);
        }
        q('DELETE FROM columns WHERE id = ?').run(columnId);
        emitConfig(pending, col.board_id, user.id);
        for (const { id } of moving) recordEvent(pending, col.board_id, user.id, 'card.moved', { card: loadCard(id) }, id);
      } else {
        q('DELETE FROM columns WHERE id = ?').run(columnId);
        emitConfig(pending, col.board_id, user.id);
      }
    });
  }

  // ---------- card types & labels ----------
  function createType(user, boardId, { name, color }) {
    requireBoard(user, boardId, 'owner');
    const n = cleanText(name, 'El nombre del tipo', { max: 40 });
    if (!isColor(color)) throw badRequest('Elige un color válido.');
    return mutate((pending) => {
      const last = q('SELECT position FROM card_types WHERE board_id = ? ORDER BY position DESC LIMIT 1').get(boardId)?.position ?? null;
      const id = Number(q('INSERT INTO card_types (board_id, name, color, position) VALUES (?, ?, ?, ?)').run(boardId, n, color, generateKeyBetween(last, null)).lastInsertRowid);
      emitConfig(pending, boardId, user.id);
      return typeDto(q('SELECT * FROM card_types WHERE id = ?').get(id));
    });
  }

  function updateType(user, typeId, { name, color }) {
    const t = q('SELECT * FROM card_types WHERE id = ?').get(typeId);
    if (!t) throw notFound('No se encontró el tipo.');
    requireBoard(user, t.board_id, 'owner');
    const n = cleanText(name, 'El nombre del tipo', { max: 40, required: false });
    if (color !== undefined && !isColor(color)) throw badRequest('Elige un color válido.');
    return mutate((pending) => {
      q('UPDATE card_types SET name = COALESCE(?, name), color = COALESCE(?, color) WHERE id = ?').run(n ?? null, color ?? null, typeId);
      emitConfig(pending, t.board_id, user.id);
      return typeDto(q('SELECT * FROM card_types WHERE id = ?').get(typeId));
    });
  }

  function deleteType(user, typeId) {
    const t = q('SELECT * FROM card_types WHERE id = ?').get(typeId);
    if (!t) throw notFound('No se encontró el tipo.');
    requireBoard(user, t.board_id, 'owner');
    mutate((pending) => {
      const affected = q('SELECT id FROM cards WHERE type_id = ?').all(typeId);
      q('UPDATE cards SET type_id = NULL, version = version + 1, updated_at = ? WHERE type_id = ?').run(now(), typeId);
      q('DELETE FROM card_types WHERE id = ?').run(typeId);
      emitConfig(pending, t.board_id, user.id);
      for (const { id } of affected) recordEvent(pending, t.board_id, user.id, 'card.updated', { card: loadCard(id) }, id);
    });
  }

  function createLabel(user, boardId, { name, color }) {
    requireBoard(user, boardId, 'owner');
    const n = cleanText(name, 'El nombre de la etiqueta', { max: 40 });
    if (!isColor(color)) throw badRequest('Elige un color válido.');
    return mutate((pending) => {
      const id = Number(q('INSERT INTO labels (board_id, name, color) VALUES (?, ?, ?)').run(boardId, n, color).lastInsertRowid);
      emitConfig(pending, boardId, user.id);
      return labelDto(q('SELECT * FROM labels WHERE id = ?').get(id));
    });
  }

  function updateLabel(user, labelId, { name, color }) {
    const l = q('SELECT * FROM labels WHERE id = ?').get(labelId);
    if (!l) throw notFound('No se encontró la etiqueta.');
    requireBoard(user, l.board_id, 'owner');
    const n = cleanText(name, 'El nombre de la etiqueta', { max: 40, required: false });
    if (color !== undefined && !isColor(color)) throw badRequest('Elige un color válido.');
    return mutate((pending) => {
      q('UPDATE labels SET name = COALESCE(?, name), color = COALESCE(?, color) WHERE id = ?').run(n ?? null, color ?? null, labelId);
      emitConfig(pending, l.board_id, user.id);
      return labelDto(q('SELECT * FROM labels WHERE id = ?').get(labelId));
    });
  }

  function deleteLabel(user, labelId) {
    const l = q('SELECT * FROM labels WHERE id = ?').get(labelId);
    if (!l) throw notFound('No se encontró la etiqueta.');
    requireBoard(user, l.board_id, 'owner');
    mutate((pending) => {
      const affected = q('SELECT card_id FROM card_labels WHERE label_id = ?').all(labelId);
      q('DELETE FROM labels WHERE id = ?').run(labelId);
      for (const { card_id } of affected) {
        q('UPDATE cards SET version = version + 1, updated_at = ? WHERE id = ?').run(now(), card_id);
      }
      emitConfig(pending, l.board_id, user.id);
      for (const { card_id } of affected) recordEvent(pending, l.board_id, user.id, 'card.updated', { card: loadCard(card_id) }, card_id);
    });
  }

  // ---------- members ----------
  const ownerCount = (boardId) => q("SELECT COUNT(*) n FROM board_members WHERE board_id = ? AND role = 'owner'").get(boardId).n;

  function setMember(user, boardId, userId, role) {
    requireBoard(user, boardId, 'owner');
    if (!ROLE_RANK[role]) throw badRequest('Rol no válido.');
    const target = getUser(userId);
    if (!target || !target.active) throw notFound('No se encontró el usuario.');
    const current = q('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?').get(boardId, userId);
    if (current?.role === 'owner' && role !== 'owner' && ownerCount(boardId) <= 1) {
      throw conflict('El tablero debe tener al menos un dueño.', 'last_owner');
    }
    mutate((pending) => {
      q('INSERT INTO board_members (board_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT(board_id, user_id) DO UPDATE SET role = excluded.role')
        .run(boardId, userId, role);
      emitConfig(pending, boardId, user.id);
    });
    return membersOf(boardId);
  }

  function removeMember(user, boardId, userId) {
    requireBoard(user, boardId, 'owner');
    const current = q('SELECT role FROM board_members WHERE board_id = ? AND user_id = ?').get(boardId, userId);
    if (!current) throw notFound('Esa persona no es miembro del tablero.');
    if (current.role === 'owner' && ownerCount(boardId) <= 1) {
      throw conflict('El tablero debe tener al menos un dueño.', 'last_owner');
    }
    mutate((pending) => {
      q('DELETE FROM board_members WHERE board_id = ? AND user_id = ?').run(boardId, userId);
      emitConfig(pending, boardId, user.id);
    });
    return membersOf(boardId);
  }

  // ---------- cards ----------
  function checkWip(column, excludeCardId) {
    if (column.wip_mode !== 'block' || !column.wip_limit) return;
    const count = q('SELECT COUNT(*) n FROM cards WHERE column_id = ? AND id != ?').get(column.id, excludeCardId ?? -1).n;
    if (count >= column.wip_limit) {
      throw conflict(`${column.name} llegó a su límite de ${column.wip_limit} tarjetas. Termina o mueve una antes de agregar otra.`, 'wip_limit');
    }
  }

  function validateCardFields(boardId, input, { partial }) {
    const out = {};
    if (!partial || input.title !== undefined) out.title = cleanText(input.title, 'El título', { max: 200 });
    if (input.description !== undefined) {
      if (typeof input.description !== 'string' || input.description.length > 20000) throw badRequest('Descripción no válida.');
      out.description = input.description;
    }
    if (input.priority !== undefined) {
      if (!PRIORITIES.includes(input.priority)) throw badRequest('Prioridad no válida.');
      out.priority = input.priority;
    }
    if (input.typeId !== undefined) {
      if (input.typeId !== null && !q('SELECT 1 FROM card_types WHERE id = ? AND board_id = ?').get(input.typeId, boardId)) {
        throw badRequest('Tipo de tarjeta no válido.');
      }
      out.typeId = input.typeId;
    }
    for (const key of ['requesterId', 'assigneeId']) {
      if (input[key] !== undefined) {
        if (input[key] !== null && !canBeOnBoard(input[key], boardId)) {
          throw badRequest(key === 'assigneeId' ? 'El responsable debe tener acceso al tablero.' : 'El solicitante debe tener acceso al tablero.');
        }
        out[key] = input[key];
      }
    }
    if (input.dueDate !== undefined) {
      if (input.dueDate !== null && !isDate(input.dueDate)) throw badRequest('Fecha límite no válida.');
      out.dueDate = input.dueDate;
    }
    if (input.labelIds !== undefined) {
      if (!Array.isArray(input.labelIds) || input.labelIds.length > 20) throw badRequest('Etiquetas no válidas.');
      const ids = [...new Set(input.labelIds)];
      for (const id of ids) {
        if (!q('SELECT 1 FROM labels WHERE id = ? AND board_id = ?').get(id, boardId)) throw badRequest('Etiqueta no válida.');
      }
      out.labelIds = ids;
    }
    return out;
  }

  function setLabels(cardId, labelIds) {
    q('DELETE FROM card_labels WHERE card_id = ?').run(cardId);
    for (const id of labelIds) q('INSERT INTO card_labels (card_id, label_id) VALUES (?, ?)').run(cardId, id);
  }

  function createCard(user, boardId, input) {
    requireBoard(user, boardId, 'editor');
    const fields = validateCardFields(boardId, input, { partial: false });
    let column;
    if (input.columnId !== undefined) {
      column = q('SELECT * FROM columns WHERE id = ? AND board_id = ?').get(input.columnId, boardId);
      if (!column) throw badRequest('Columna no válida.');
    } else {
      column = q('SELECT * FROM columns WHERE board_id = ? ORDER BY position LIMIT 1').get(boardId);
    }
    checkWip(column);
    return mutate((pending) => {
      const { next_number: number } = q('SELECT next_number FROM boards WHERE id = ?').get(boardId);
      q('UPDATE boards SET next_number = next_number + 1 WHERE id = ?').run(boardId);
      const rows = q('SELECT id, position FROM cards WHERE column_id = ? ORDER BY position').all(column.id);
      const position = positionAtIndex(rows, input.index ?? rows.length);
      const ts = now();
      const typeId = fields.typeId !== undefined ? fields.typeId
        : q('SELECT id FROM card_types WHERE board_id = ? ORDER BY position LIMIT 1').get(boardId)?.id ?? null;
      const id = Number(q(`INSERT INTO cards (board_id, number, column_id, position, title, description, type_id, priority,
          requester_id, assignee_id, due_date, entered_column_at, created_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        boardId, number, column.id, position, fields.title, fields.description ?? '', typeId,
        fields.priority ?? 'medium', fields.requesterId !== undefined ? fields.requesterId : user.id,
        fields.assigneeId ?? null, fields.dueDate ?? null, ts, user.id, ts, ts,
      ).lastInsertRowid);
      if (fields.labelIds) setLabels(id, fields.labelIds);
      const card = loadCard(id);
      recordEvent(pending, boardId, user.id, 'card.created', { card }, id);
      return card;
    });
  }

  function getCardRow(cardId) {
    const row = q('SELECT * FROM cards WHERE id = ?').get(cardId);
    if (!row) throw notFound('No se encontró la tarjeta. Puede que alguien la haya eliminado.');
    return row;
  }

  function updateCard(user, cardId, input) {
    const row = getCardRow(cardId);
    requireBoard(user, row.board_id, 'editor');
    const fields = validateCardFields(row.board_id, input, { partial: true });
    return mutate((pending) => {
      const map = {
        title: 'title', description: 'description', priority: 'priority', typeId: 'type_id',
        requesterId: 'requester_id', assigneeId: 'assignee_id', dueDate: 'due_date',
      };
      const sets = [];
      const values = [];
      for (const [k, col] of Object.entries(map)) {
        if (fields[k] !== undefined) { sets.push(`${col} = ?`); values.push(fields[k]); }
      }
      sets.push('version = version + 1', 'updated_at = ?');
      values.push(now(), cardId);
      q(`UPDATE cards SET ${sets.join(', ')} WHERE id = ?`).run(...values);
      if (fields.labelIds) setLabels(cardId, fields.labelIds);
      const card = loadCard(cardId);
      recordEvent(pending, row.board_id, user.id, 'card.updated', { card }, cardId);
      return card;
    });
  }

  function moveCard(user, cardId, { columnId, index }) {
    const row = getCardRow(cardId);
    requireBoard(user, row.board_id, 'editor');
    const column = q('SELECT * FROM columns WHERE id = ? AND board_id = ?').get(columnId, row.board_id);
    if (!column) throw badRequest('Columna no válida.');
    if (!Number.isInteger(index) || index < 0) throw badRequest('Posición no válida.');
    const changingColumn = column.id !== row.column_id;
    if (changingColumn) checkWip(column, cardId);
    return mutate((pending) => {
      const others = q('SELECT id, position FROM cards WHERE column_id = ? AND id != ? ORDER BY position').all(column.id, cardId);
      const position = positionAtIndex(others, index);
      const ts = now();
      q(`UPDATE cards SET column_id = ?, position = ?, entered_column_at = ?, version = version + 1, updated_at = ? WHERE id = ?`)
        .run(column.id, position, changingColumn ? ts : row.entered_column_at, ts, cardId);
      const card = loadCard(cardId);
      recordEvent(pending, row.board_id, user.id, 'card.moved', { card, fromColumnId: row.column_id }, cardId);
      return card;
    });
  }

  function deleteCard(user, cardId) {
    const row = getCardRow(cardId);
    requireBoard(user, row.board_id, 'editor');
    mutate((pending) => {
      q('DELETE FROM cards WHERE id = ?').run(cardId);
      recordEvent(pending, row.board_id, user.id, 'card.deleted', { id: cardId }, cardId);
    });
  }

  /** Events after `seq` for reconnecting clients; null when too many (client should reload). */
  function eventsSince(user, boardId, seq) {
    requireBoard(user, boardId);
    const rows = q('SELECT seq, board_id, user_id, payload FROM activity WHERE board_id = ? AND seq > ? ORDER BY seq LIMIT ?')
      .all(boardId, seq, REPLAY_LIMIT + 1);
    if (rows.length > REPLAY_LIMIT) return null;
    return rows.map((r) => {
      const { type, data } = JSON.parse(r.payload);
      return { seq: r.seq, boardId: r.board_id, by: r.user_id, type, data };
    });
  }

  return {
    needsSetup, setup, login, logout, userFromSession,
    createInvitation, listInvitations, revokeInvitation, getInvitation, acceptInvitation,
    listUsers, updateUser,
    boardRole, listBoards, getBoard, createBoard, updateBoard,
    createColumn, updateColumn, deleteColumn,
    createType, updateType, deleteType, createLabel, updateLabel, deleteLabel,
    setMember, removeMember,
    createCard, updateCard, moveCard, deleteCard,
    eventsSince,
  };
}

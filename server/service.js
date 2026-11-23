import { generateKeyBetween } from 'fractional-indexing';
import { tx } from './db.js';
import {
  hashPassword, verifyPassword, newToken, hashToken, initialsFor, colorFor, SESSION_DAYS, INVITE_DAYS,
} from './auth.js';
import { badRequest, unauthorized, forbidden, notFound, conflict } from './errors.js';
import { DEFAULT_PRIORITY_PCT, cardTiming, dateInZone, isWorkDay, workDaysBetween } from '../shared/sla.js';
import { sniffImage, MAX_IMAGE_BYTES } from './files.js';

export const MAX_IMAGES_PER_COMMENT = 6;
/** Images attached in the composer but never posted are removed after this long. */
export const PENDING_ATTACHMENT_MS = 24 * 3_600_000;
const SESSION_TOUCH_MS = 15_000;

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
const parseJson = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
const boardDto = (b) => ({
  id: b.id, name: b.name, prefix: b.prefix, archived: !!b.archived,
  priorityPct: parseJson(b.priority_pct, DEFAULT_PRIORITY_PCT),
  workDays: parseJson(b.work_days, [1, 2, 3, 4, 5]),
  holidays: parseJson(b.holidays, []),
});
const attachmentDto = (a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, url: `/api/files/${a.id}` });
const commentDto = (c, attachments = []) => ({
  id: c.id, cardId: c.card_id, userId: c.user_id, body: c.body, mentionIds: parseJson(c.mention_ids, []),
  createdAt: c.created_at, editedAt: c.edited_at, attachments: attachments.map(attachmentDto),
});
const checklistDto = (i) => ({ id: i.id, cardId: i.card_id, text: i.text, done: !!i.done, assigneeId: i.assignee_id, position: i.position });
const notificationDto = (n) => ({
  id: n.id, type: n.type, boardId: n.board_id, cardId: n.card_id, actorId: n.actor_id,
  data: parseJson(n.data, {}), read: !!n.read_at, createdAt: n.created_at,
});

/**
 * @param {object} opts
 * @param {object} [opts.files] file store for uploaded images (see files.js)
 * @param {number} [opts.idleMs] sessions end after this long without activity (0 = never)
 */
export function createService(db, {
  onEvents = () => {}, onNotifications = () => {}, timeZone = 'America/Lima', files = null, idleMs = 0,
} = {}) {
  const q = (sql) => db.prepare(sql);

  // ---------- events ----------
  function recordEvent(pending, boardId, userId, type, data, cardId = null) {
    const payload = JSON.stringify({ type, data });
    const { lastInsertRowid } = q(
      'INSERT INTO activity (board_id, card_id, user_id, type, payload) VALUES (?, ?, ?, ?, ?)',
    ).run(boardId, cardId, userId, type, payload);
    pending.push({ seq: Number(lastInsertRowid), boardId, by: userId, type, data });
  }

  /** Runs a mutation in a transaction and publishes its events and notifications after commit. */
  function mutate(fn) {
    const pending = [];
    pending.notes = [];
    const result = tx(db, () => fn(pending));
    if (pending.length) onEvents(pending);
    if (pending.notes.length) onNotifications(pending.notes);
    return result;
  }

  // ---------- notifications ----------
  /**
   * Stores a notification for each recipient (skipping the actor, inactive users and people
   * without access) and queues it for live delivery. A dedupeKey makes it send at most once.
   */
  function notify(pending, recipientIds, { type, boardId, cardId = null, actorId = null, data = {}, dedupeKey = null }) {
    const seen = new Set();
    for (const userId of recipientIds) {
      if (!userId || userId === actorId || seen.has(userId)) continue;
      seen.add(userId);
      const u = getUser(userId);
      if (!u || !u.active || boardRole(userFull(u), boardId) === null) continue;
      const res = q(`INSERT OR IGNORE INTO notifications (user_id, board_id, card_id, type, actor_id, data, dedupe_key)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(userId, boardId, cardId, type, actorId, JSON.stringify(data), dedupeKey);
      if (res.changes) {
        pending.notes.push({ userId, notification: notificationDto(q('SELECT * FROM notifications WHERE id = ?').get(Number(res.lastInsertRowid))) });
      }
    }
  }

  /** Common context stored with card notifications so the bell can render without extra queries. */
  function cardNoteData(cardId, actorId, extra = {}) {
    const c = q('SELECT c.title, c.number, b.prefix, b.name AS board_name, col.name AS column_name FROM cards c JOIN boards b ON b.id = c.board_id JOIN columns col ON col.id = c.column_id WHERE c.id = ?').get(cardId);
    const actor = actorId ? getUser(actorId) : null;
    return {
      cardCode: `${c.prefix}-${c.number}`, cardTitle: c.title, boardName: c.board_name, columnName: c.column_name,
      actorName: actor?.name ?? null, ...extra,
    };
  }

  function listNotifications(user, { limit = 50 } = {}) {
    const items = q('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(user.id, Math.min(limit, 200)).map(notificationDto);
    const unread = q('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).n;
    return { items, unread };
  }

  function markNotificationsRead(user, { ids, all } = {}) {
    const ts = now();
    if (all) q('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(ts, user.id);
    else if (Array.isArray(ids)) {
      for (const id of ids.slice(0, 500)) {
        if (Number.isInteger(id)) q('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').run(ts, id, user.id);
      }
    } else throw badRequest('Indica qué notificaciones marcar.');
    return { unread: q('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id).n };
  }

  // ---------- users & auth ----------
  const getUser = (id) => q('SELECT * FROM users WHERE id = ?').get(id);
  const countAdmins = () => q("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1").get().n;

  function needsSetup() {
    return q('SELECT COUNT(*) n FROM users').get().n === 0;
  }

  function createSession(userId) {
    const token = newToken();
    q('INSERT INTO sessions (token_hash, user_id, expires_at, last_seen_at) VALUES (?, ?, ?, ?)')
      .run(hashToken(token), userId, Date.now() + SESSION_DAYS * DAY_MS, Date.now());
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

  const sessionIdle = (lastSeen, at) => idleMs > 0 && lastSeen + idleMs < at;

  function userFromSession(token, at = Date.now()) {
    if (!token) return null;
    const row = q(
      'SELECT u.* , s.expires_at, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
    ).get(hashToken(token));
    if (!row) return null;
    if (row.expires_at < at || !row.active || sessionIdle(row.last_seen_at, at)) {
      q('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
      return null;
    }
    return userFull(row);
  }

  /** Records user activity on a session (throttled; reading the board alone doesn't count). */
  function touchSession(token, at = Date.now()) {
    if (!token) return;
    q('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ? AND last_seen_at < ?')
      .run(at, hashToken(token), at - SESSION_TOUCH_MS);
  }

  /** Deletes sessions that expired or went idle; returns them so their live connections can be closed. */
  function expireSessions(at = Date.now()) {
    const idleBefore = idleMs > 0 ? at - idleMs : -1;
    const rows = q('SELECT token_hash, user_id FROM sessions WHERE expires_at < ? OR last_seen_at < ?').all(at, idleBefore);
    if (rows.length) q('DELETE FROM sessions WHERE expires_at < ? OR last_seen_at < ?').run(at, idleBefore);
    return rows.map((r) => ({ tokenHash: r.token_hash, userId: r.user_id }));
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
    const checklist = q('SELECT COUNT(*) total, COALESCE(SUM(done), 0) done FROM checklist_items WHERE card_id = ?').get(row.id);
    return {
      id: row.id, boardId: row.board_id, number: row.number, code: `${prefix}-${row.number}`,
      columnId: row.column_id, position: row.position, title: row.title, description: row.description,
      typeId: row.type_id, priority: row.priority, requesterId: row.requester_id, assigneeId: row.assignee_id,
      dueDate: row.due_date, enteredColumnAt: row.entered_column_at, version: row.version, labelIds,
      blocked: !!row.blocked, blockedReason: row.blocked_reason,
      commentCount: q('SELECT COUNT(*) n FROM comments WHERE card_id = ?').get(row.id).n,
      checklistTotal: checklist.total, checklistDone: checklist.done,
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
      ? q('SELECT b.*, m.role AS my_role FROM boards b LEFT JOIN board_members m ON m.board_id = b.id AND m.user_id = ? ORDER BY b.archived, b.name COLLATE NOCASE').all(user.id)
      : q('SELECT b.*, m.role AS my_role FROM boards b JOIN board_members m ON m.board_id = b.id AND m.user_id = ? ORDER BY b.archived, b.name COLLATE NOCASE').all(user.id);
    return boards.map((b) => {
      const counts = { todo: 0, doing: 0, done: 0 };
      for (const r of q('SELECT col.counts_as k, COUNT(*) n FROM cards c JOIN columns col ON col.id = c.column_id WHERE c.board_id = ? GROUP BY col.counts_as').all(b.id)) {
        counts[r.k] = r.n;
      }
      return {
        ...boardDto(b), myRole: b.my_role ?? 'admin', counts,
        total: counts.todo + counts.doing + counts.done, members: membersOf(b.id),
      };
    });
  }

  function emitConfig(pending, boardId, userId) {
    recordEvent(pending, boardId, userId, 'config', configOf(boardId));
  }

  // ---------- boards ----------
  function createBoard(user, { name, prefix, templateId }) {
    let template = null;
    if (templateId !== undefined && templateId !== null) {
      const row = q('SELECT * FROM board_templates WHERE id = ?').get(templateId);
      if (!row) throw badRequest('La plantilla no existe.');
      template = JSON.parse(row.data);
    }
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
      for (const c of template?.columns ?? DEFAULT_COLUMNS) {
        pos = generateKeyBetween(pos, null);
        q('INSERT INTO columns (board_id, name, position, wip_limit, wip_mode, counts_as, sla_days) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(id, c.name, pos, c.wipLimit ?? null, c.wipMode ?? 'warn', c.countsAs, c.slaDays ?? null);
      }
      pos = null;
      for (const t of template?.types ?? DEFAULT_TYPES) {
        pos = generateKeyBetween(pos, null);
        q('INSERT INTO card_types (board_id, name, color, position) VALUES (?, ?, ?, ?)').run(id, t.name, t.color, pos);
      }
      for (const l of template?.labels ?? []) {
        q('INSERT INTO labels (board_id, name, color) VALUES (?, ?, ?)').run(id, l.name, l.color);
      }
      if (template) {
        q('UPDATE boards SET priority_pct = ?, work_days = ?, holidays = ? WHERE id = ?').run(
          JSON.stringify(template.priorityPct), JSON.stringify(template.workDays), JSON.stringify(template.holidays), id,
        );
      }
      return id;
    });
    return getBoard(user, boardId);
  }

  function validateCalendar({ priorityPct, workDays, holidays }) {
    const out = {};
    if (priorityPct !== undefined) {
      if (!priorityPct || typeof priorityPct !== 'object') throw badRequest('Porcentajes de prioridad no válidos.');
      out.priorityPct = {};
      for (const p of PRIORITIES) {
        const v = priorityPct[p] ?? 100;
        if (!Number.isInteger(v) || v < 10 || v > 500) throw badRequest('Cada porcentaje debe estar entre 10 % y 500 %.');
        out.priorityPct[p] = v;
      }
    }
    if (workDays !== undefined) {
      if (!Array.isArray(workDays) || !workDays.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
        throw badRequest('Días laborables no válidos.');
      }
      if (!workDays.length) throw badRequest('Elige al menos un día laborable.');
      out.workDays = [...new Set(workDays)].sort();
    }
    if (holidays !== undefined) {
      if (!Array.isArray(holidays) || holidays.length > 100) throw badRequest('Feriados no válidos.');
      const seen = new Set();
      out.holidays = holidays.map((h) => {
        if (!h || !isDate(h.date)) throw badRequest('Cada feriado necesita una fecha válida.');
        if (seen.has(h.date)) throw badRequest(`El feriado ${h.date} está repetido.`);
        seen.add(h.date);
        return { date: h.date, name: typeof h.name === 'string' ? h.name.trim().slice(0, 60) : '' };
      }).sort((a, b) => (a.date < b.date ? -1 : 1));
    }
    return out;
  }

  function updateBoard(user, boardId, input) {
    requireBoard(user, boardId, 'owner');
    const { name, archived } = input;
    const cleanName = cleanText(name, 'El nombre del tablero', { max: 80, required: false });
    const cal = validateCalendar(input);
    mutate((pending) => {
      q(`UPDATE boards SET name = COALESCE(?, name), archived = COALESCE(?, archived), priority_pct = COALESCE(?, priority_pct),
         work_days = COALESCE(?, work_days), holidays = COALESCE(?, holidays) WHERE id = ?`).run(
        cleanName ?? null, archived === undefined ? null : archived ? 1 : 0,
        cal.priorityPct ? JSON.stringify(cal.priorityPct) : null,
        cal.workDays ? JSON.stringify(cal.workDays) : null,
        cal.holidays ? JSON.stringify(cal.holidays) : null,
        boardId,
      );
      emitConfig(pending, boardId, user.id);
    });
    return configOf(boardId);
  }

  // ---------- templates ----------
  const templateDto = (t) => {
    const data = JSON.parse(t.data);
    return {
      id: t.id, name: t.name, createdBy: t.created_by, createdAt: t.created_at,
      columns: data.columns.map((c) => c.name), types: data.types.map((x) => x.name), labels: data.labels.map((x) => x.name),
    };
  };

  function listTemplates() {
    return q('SELECT * FROM board_templates ORDER BY name COLLATE NOCASE').all().map(templateDto);
  }

  /** Saves a board's setup (columns, types, labels, calendar) — never its cards or people. */
  function saveTemplate(user, boardId, { name }) {
    requireBoard(user, boardId, 'owner');
    const n = cleanText(name, 'El nombre de la plantilla', { max: 60 });
    if (q('SELECT 1 FROM board_templates WHERE name = ? COLLATE NOCASE').get(n)) {
      throw conflict(`Ya existe una plantilla llamada ${n}.`, 'template_name_taken');
    }
    const cfg = configOf(boardId);
    const data = {
      columns: cfg.columns.map(({ name: cn, wipLimit, wipMode, countsAs, slaDays }) => ({ name: cn, wipLimit, wipMode, countsAs, slaDays })),
      types: cfg.types.map(({ name: tn, color }) => ({ name: tn, color })),
      labels: cfg.labels.map(({ name: ln, color }) => ({ name: ln, color })),
      priorityPct: cfg.board.priorityPct, workDays: cfg.board.workDays, holidays: cfg.board.holidays,
    };
    const id = Number(q('INSERT INTO board_templates (name, data, created_by) VALUES (?, ?, ?)').run(n, JSON.stringify(data), user.id).lastInsertRowid);
    return templateDto(q('SELECT * FROM board_templates WHERE id = ?').get(id));
  }

  function deleteTemplate(user, templateId) {
    const t = q('SELECT * FROM board_templates WHERE id = ?').get(templateId);
    if (!t) throw notFound('No se encontró la plantilla.');
    if (t.created_by !== user.id && user.role !== 'admin') throw forbidden('Solo quien creó la plantilla o un administrador puede borrarla.');
    q('DELETE FROM board_templates WHERE id = ?').run(templateId);
  }

  // ---------- metrics ----------
  const DAY = 86_400_000;
  const median = (xs) => percentile(xs, 50);
  function percentile(xs, p) {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
  }
  const round1 = (x) => (x === null ? null : Math.round(x * 10) / 10);

  /**
   * Flow metrics computed from cards and their move history.
   * Lead time = created → reached a "Terminado" column. Cycle time = first entered an
   * "En trabajo" column → reached "Terminado". Times are calendar days; stats use the last 90 days.
   */
  function getMetrics(user, boardId, { at = new Date(), weeks = 8 } = {}) {
    requireBoard(user, boardId);
    const cfg = configOf(boardId);
    const kind = new Map(cfg.columns.map((c) => [c.id, c.countsAs]));
    const rows = q('SELECT * FROM cards WHERE board_id = ?').all(boardId);
    const today = dateInZone(at, timeZone);
    const columnsById = new Map(cfg.columns.map((c) => [c.id, c]));
    const cal = { workDays: cfg.board.workDays, holidays: cfg.board.holidays.map((h) => h.date) };

    const firstDoing = (cardId, createdAt) => {
      for (const a of q("SELECT type, payload, created_at FROM activity WHERE card_id = ? AND type IN ('card.created','card.moved') ORDER BY seq").all(cardId)) {
        const { data } = JSON.parse(a.payload);
        if (kind.get(data.card.columnId) === 'doing') return a.type === 'card.created' ? createdAt : a.created_at;
      }
      return null;
    };

    const finished = [];
    let wip = 0; let blocked = 0; let late = 0;
    for (const r of rows) {
      const k = kind.get(r.column_id);
      if (k === 'done') {
        const doneAt = r.entered_column_at;
        const start = firstDoing(r.id, r.created_at);
        finished.push({
          id: r.id, code: `${cfg.board.prefix}-${r.number}`, title: r.title, doneAt,
          lead: (Date.parse(doneAt) - Date.parse(r.created_at)) / DAY,
          cycle: start ? (Date.parse(doneAt) - Date.parse(start)) / DAY : null,
        });
        continue;
      }
      if (k === 'doing') wip++;
      if (r.blocked) blocked++;
      const t = cardTiming(cardDto(r, cfg.board.prefix), columnsById.get(r.column_id), cfg.board, today, timeZone);
      if (t.status === 'late') late++;
    }

    const since = (days) => finished.filter((f) => Date.parse(f.doneAt) >= at.getTime() - days * DAY);
    const recent = since(90);
    const leads = recent.map((f) => f.lead);
    const cycles = recent.map((f) => f.cycle).filter((x) => x !== null);

    // Weekly throughput (weeks start on Monday, team time zone), oldest first.
    const mondayOf = (ymd) => { const d = new Date(`${ymd}T00:00:00Z`); const wd = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - wd); return d.toISOString().slice(0, 10); };
    const thisMonday = mondayOf(today);
    const buckets = [];
    for (let i = weeks - 1; i >= 0; i--) {
      const d = new Date(`${thisMonday}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - 7 * i);
      buckets.push({ week: d.toISOString().slice(0, 10), count: 0 });
    }
    const index = new Map(buckets.map((b, i) => [b.week, i]));
    for (const f of finished) {
      const i = index.get(mondayOf(dateInZone(new Date(f.doneAt), timeZone)));
      if (i !== undefined) buckets[i].count++;
    }

    // Where cards are waiting right now: average working days in each open column.
    const columns = cfg.columns.filter((c) => c.countsAs !== 'done').map((c) => {
      const inCol = rows.filter((r) => r.column_id === c.id);
      const ages = inCol.map((r) => workDaysBetween(dateInZone(new Date(r.entered_column_at), timeZone), today, cal));
      return {
        id: c.id, name: c.name, countsAs: c.countsAs, count: inCol.length, wipLimit: c.wipLimit,
        avgDays: ages.length ? round1(ages.reduce((a, b) => a + b, 0) / ages.length) : null,
        maxDays: ages.length ? Math.max(...ages) : null,
      };
    });

    return {
      wip, blocked, late,
      throughput7: since(7).length, throughput30: since(30).length, finishedTotal: finished.length,
      leadMedian: round1(median(leads)), cycleMedian: round1(median(cycles)), cycleP85: round1(percentile(cycles, 85)),
      sample: recent.length,
      weekly: buckets,
      columns,
      recentFinished: [...finished].sort((a, b) => (a.doneAt < b.doneAt ? 1 : -1)).slice(0, 10)
        .map((f) => ({ ...f, lead: round1(f.lead), cycle: round1(f.cycle) })),
    };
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
    if (input.blocked !== undefined) {
      if (typeof input.blocked !== 'boolean') throw badRequest('Valor de bloqueo no válido.');
      out.blocked = input.blocked;
    }
    if (input.blockedReason !== undefined) {
      if (typeof input.blockedReason !== 'string' || input.blockedReason.length > 300) throw badRequest('El motivo admite hasta 300 caracteres.');
      out.blockedReason = input.blockedReason.trim();
    }
    if (out.blocked === true && !out.blockedReason) throw badRequest('Escribe el motivo del bloqueo.');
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
      if (card.assigneeId) {
        notify(pending, [card.assigneeId], { type: 'assigned', boardId, cardId: id, actorId: user.id, data: cardNoteData(id, user.id) });
      }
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
    if (fields.blocked === false) fields.blockedReason = '';
    return mutate((pending) => {
      const before = loadCard(cardId);
      const map = {
        title: 'title', description: 'description', priority: 'priority', typeId: 'type_id',
        requesterId: 'requester_id', assigneeId: 'assignee_id', dueDate: 'due_date',
        blocked: 'blocked', blockedReason: 'blocked_reason',
      };
      const sets = [];
      const values = [];
      for (const [k, col] of Object.entries(map)) {
        if (fields[k] !== undefined) { sets.push(`${col} = ?`); values.push(k === 'blocked' ? (fields[k] ? 1 : 0) : fields[k]); }
      }
      sets.push('version = version + 1', 'updated_at = ?');
      values.push(now(), cardId);
      q(`UPDATE cards SET ${sets.join(', ')} WHERE id = ?`).run(...values);
      if (fields.labelIds) setLabels(cardId, fields.labelIds);
      const card = loadCard(cardId);

      // What changed, for the activity history.
      const tracked = ['title', 'description', 'priority', 'typeId', 'requesterId', 'assigneeId', 'dueDate', 'blocked', 'blockedReason'];
      const changes = tracked
        .filter((k) => fields[k] !== undefined && before[k] !== card[k])
        .map((k) => ({ field: k, from: k === 'description' ? undefined : before[k], to: k === 'description' ? undefined : card[k] }));
      if (fields.labelIds && before.labelIds.join() !== card.labelIds.join()) {
        changes.push({ field: 'labelIds', from: before.labelIds, to: card.labelIds });
      }
      recordEvent(pending, row.board_id, user.id, 'card.updated', { card, changes }, cardId);

      if (card.assigneeId && card.assigneeId !== before.assigneeId) {
        notify(pending, [card.assigneeId], { type: 'assigned', boardId: row.board_id, cardId, actorId: user.id, data: cardNoteData(cardId, user.id) });
      }
      if (card.blocked !== before.blocked) {
        notify(pending, [card.requesterId, card.assigneeId, ...watchersOf(cardId)], {
          type: card.blocked ? 'blocked' : 'unblocked', boardId: row.board_id, cardId, actorId: user.id,
          data: cardNoteData(cardId, user.id, { reason: card.blockedReason }),
        });
      }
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
    const keys = q('SELECT file_key FROM attachments WHERE card_id = ?').all(cardId).map((r) => r.file_key);
    mutate((pending) => {
      q('DELETE FROM cards WHERE id = ?').run(cardId);
      recordEvent(pending, row.board_id, user.id, 'card.deleted', { id: cardId }, cardId);
    });
    removeFiles(keys);
  }

  // ---------- watchers ----------
  const watchersOf = (cardId) => q('SELECT user_id FROM card_watchers WHERE card_id = ?').all(cardId).map((r) => r.user_id);
  const addWatcher = (cardId, userId) => q('INSERT OR IGNORE INTO card_watchers (card_id, user_id) VALUES (?, ?)').run(cardId, userId);

  function setWatching(user, cardId, watching) {
    const row = getCardRow(cardId);
    requireBoard(user, row.board_id);
    if (watching) addWatcher(cardId, user.id);
    else q('DELETE FROM card_watchers WHERE card_id = ? AND user_id = ?').run(cardId, user.id);
    return { watcherIds: watchersOf(cardId) };
  }

  /** Re-broadcasts a card after a change that doesn't bump its version (counts, etc.). */
  function touchCard(pending, boardId, userId, cardId) {
    recordEvent(pending, boardId, userId, 'card.updated', { card: loadCard(cardId), changes: [] }, cardId);
  }

  // ---------- images (attached to comments) ----------
  const requireFiles = () => {
    if (!files) throw badRequest('Este servidor no tiene habilitada la subida de imágenes.');
    return files;
  };
  const attachmentsOfComments = (ids) => {
    const byComment = new Map(ids.map((id) => [id, []]));
    if (!ids.length) return byComment;
    const rows = q(`SELECT * FROM attachments WHERE comment_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids);
    for (const a of rows) byComment.get(a.comment_id).push(a);
    return byComment;
  };
  const commentOut = (row) => commentDto(row, attachmentsOfComments([row.id]).get(row.id));
  const removeFiles = (keys) => { for (const k of keys) files?.remove(k); };

  /** Stores an uploaded image for a card; it stays pending until a comment uses it. */
  function uploadAttachment(user, cardId, { buffer, name }) {
    const store = requireFiles();
    const row = getCardRow(cardId);
    requireBoard(user, row.board_id, 'editor');
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw badRequest('No llegó ninguna imagen.');
    if (buffer.length > MAX_IMAGE_BYTES) throw badRequest('La imagen pesa más de 5 MB.', 'too_large');
    const mime = sniffImage(buffer);
    if (!mime) throw badRequest('Solo se aceptan imágenes PNG, JPG, WEBP o GIF.', 'bad_type');
    const pending = q('SELECT COUNT(*) n FROM attachments WHERE user_id = ? AND card_id = ? AND comment_id IS NULL').get(user.id, cardId).n;
    if (pending >= MAX_IMAGES_PER_COMMENT * 2) throw badRequest('Tienes demasiadas imágenes sin enviar en esta tarjeta.');
    const cleanName = (typeof name === 'string' ? name : '').replace(/[\u0000-\u001f/\\]/g, '').trim().slice(0, 120) || 'imagen';
    const key = store.save(buffer, mime);
    try {
      const id = Number(q('INSERT INTO attachments (card_id, user_id, file_key, name, mime, size) VALUES (?, ?, ?, ?, ?, ?)')
        .run(cardId, user.id, key, cleanName, mime, buffer.length).lastInsertRowid);
      return attachmentDto(q('SELECT * FROM attachments WHERE id = ?').get(id));
    } catch (e) {
      store.remove(key);
      throw e;
    }
  }

  /** Removes an image from the composer before posting (only its uploader). */
  function deletePendingAttachment(user, attachmentId) {
    const a = q('SELECT * FROM attachments WHERE id = ?').get(attachmentId);
    if (!a || a.user_id !== user.id || a.comment_id !== null) throw notFound('No se encontró la imagen.');
    q('DELETE FROM attachments WHERE id = ?').run(attachmentId);
    removeFiles([a.file_key]);
  }

  /** The file behind an image, for anyone who can see its board. */
  function getAttachmentFile(user, attachmentId) {
    const a = q('SELECT a.*, k.board_id FROM attachments a JOIN cards k ON k.id = a.card_id WHERE a.id = ?').get(attachmentId);
    if (!a || !files) throw notFound('No se encontró la imagen.');
    try { requireBoard(user, a.board_id); } catch { throw notFound('No se encontró la imagen.'); }
    if (a.comment_id === null && a.user_id !== user.id) throw notFound('No se encontró la imagen.');
    return { path: files.path(a.file_key), mime: a.mime, name: a.name, size: a.size };
  }

  /** Deletes never-posted images after 24 h, and files whose rows are gone (deleted cards). */
  function cleanupAttachments(at = Date.now()) {
    if (!files) return 0;
    const cutoff = new Date(at - PENDING_ATTACHMENT_MS).toISOString();
    const stale = q('SELECT id, file_key FROM attachments WHERE comment_id IS NULL AND created_at < ?').all(cutoff);
    if (stale.length) q('DELETE FROM attachments WHERE comment_id IS NULL AND created_at < ?').run(cutoff);
    removeFiles(stale.map((r) => r.file_key));
    const known = new Set(q('SELECT file_key FROM attachments').all().map((r) => r.file_key));
    const orphans = files.list().filter((f) => !known.has(f.key) && f.mtimeMs < at - 3_600_000);
    removeFiles(orphans.map((f) => f.key));
    return stale.length + orphans.length;
  }

  // ---------- comments ----------
  function createComment(user, cardId, { body, mentionIds = [], attachmentIds = [] }) {
    const row = getCardRow(cardId);
    requireBoard(user, row.board_id, 'editor');
    if (!Array.isArray(attachmentIds) || attachmentIds.some((id) => !Number.isInteger(id))) throw badRequest('Imágenes no válidas.');
    const imageIds = [...new Set(attachmentIds)];
    if (imageIds.length > MAX_IMAGES_PER_COMMENT) throw badRequest(`Puedes adjuntar hasta ${MAX_IMAGES_PER_COMMENT} imágenes por comentario.`);
    const text = imageIds.length ? (cleanText(body ?? '', 'El comentario', { max: 5000, required: false }) ?? '') : cleanText(body, 'El comentario', { max: 5000 });
    if (imageIds.length) {
      const ok = q(`SELECT COUNT(*) n FROM attachments WHERE id IN (${imageIds.map(() => '?').join(',')}) AND user_id = ? AND card_id = ? AND comment_id IS NULL`)
        .get(...imageIds, user.id, cardId).n;
      if (ok !== imageIds.length) throw badRequest('Una de las imágenes ya no está disponible. Vuelve a adjuntarla.', 'attachment_gone');
    }
    if (!Array.isArray(mentionIds)) throw badRequest('Menciones no válidas.');
    // Only people with access whose @Name actually appears in the text.
    const mentions = [...new Set(mentionIds)].filter((id) => {
      if (!Number.isInteger(id) || !canBeOnBoard(id, row.board_id)) return false;
      return text.includes(`@${getUser(id).name}`);
    });
    return mutate((pending) => {
      const id = Number(q('INSERT INTO comments (card_id, user_id, body, mention_ids, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(cardId, user.id, text, JSON.stringify(mentions), now()).lastInsertRowid);
      if (imageIds.length) {
        q(`UPDATE attachments SET comment_id = ? WHERE id IN (${imageIds.map(() => '?').join(',')})`).run(id, ...imageIds);
      }
      addWatcher(cardId, user.id);
      const comment = commentOut(q('SELECT * FROM comments WHERE id = ?').get(id));
      recordEvent(pending, row.board_id, user.id, 'comment.created', { cardId, comment }, cardId);
      touchCard(pending, row.board_id, user.id, cardId);

      const images = imageIds.length === 1 ? '1 imagen' : `${imageIds.length} imágenes`;
      const excerpt = !text ? `Adjuntó ${images}` : text.length > 140 ? `${text.slice(0, 140)}…` : text;
      const data = cardNoteData(cardId, user.id, { excerpt });
      notify(pending, mentions, { type: 'mention', boardId: row.board_id, cardId, actorId: user.id, data });
      const others = [row.requester_id, row.assignee_id, ...watchersOf(cardId)].filter((u) => !mentions.includes(u));
      notify(pending, others, { type: 'comment', boardId: row.board_id, cardId, actorId: user.id, data });
      return comment;
    });
  }

  function getComment(commentId) {
    const c = q('SELECT c.*, k.board_id FROM comments c JOIN cards k ON k.id = c.card_id WHERE c.id = ?').get(commentId);
    if (!c) throw notFound('No se encontró el comentario.');
    return c;
  }

  function updateComment(user, commentId, { body }) {
    const c = getComment(commentId);
    requireBoard(user, c.board_id, 'editor');
    if (c.user_id !== user.id) throw forbidden('Solo quien escribió el comentario puede editarlo.');
    const hasImages = q('SELECT 1 FROM attachments WHERE comment_id = ?').get(commentId);
    const text = hasImages
      ? (cleanText(body ?? '', 'El comentario', { max: 5000, required: false }) ?? '')
      : cleanText(body, 'El comentario', { max: 5000 });
    return mutate((pending) => {
      q('UPDATE comments SET body = ?, edited_at = ? WHERE id = ?').run(text, now(), commentId);
      const comment = commentOut(q('SELECT * FROM comments WHERE id = ?').get(commentId));
      recordEvent(pending, c.board_id, user.id, 'comment.updated', { cardId: c.card_id, comment }, c.card_id);
      return comment;
    });
  }

  function deleteComment(user, commentId) {
    const c = getComment(commentId);
    const role = requireBoard(user, c.board_id, 'editor');
    if (c.user_id !== user.id && role !== 'owner') throw forbidden('Solo quien escribió el comentario o el dueño del tablero puede borrarlo.');
    const keys = q('SELECT file_key FROM attachments WHERE comment_id = ?').all(commentId).map((r) => r.file_key);
    mutate((pending) => {
      q('DELETE FROM comments WHERE id = ?').run(commentId);
      recordEvent(pending, c.board_id, user.id, 'comment.deleted', { cardId: c.card_id, id: commentId }, c.card_id);
      touchCard(pending, c.board_id, user.id, c.card_id);
    });
    removeFiles(keys);
  }

  // ---------- checklist ----------
  function getChecklistItem(itemId) {
    const i = q('SELECT i.*, k.board_id FROM checklist_items i JOIN cards k ON k.id = i.card_id WHERE i.id = ?').get(itemId);
    if (!i) throw notFound('No se encontró el paso.');
    return i;
  }

  function checkAssignee(assigneeId, boardId) {
    if (assigneeId !== undefined && assigneeId !== null && !canBeOnBoard(assigneeId, boardId)) {
      throw badRequest('El responsable del paso debe tener acceso al tablero.');
    }
  }

  function addChecklistItem(user, cardId, { text, assigneeId = null }) {
    const row = getCardRow(cardId);
    requireBoard(user, row.board_id, 'editor');
    const t = cleanText(text, 'El paso', { max: 300 });
    checkAssignee(assigneeId, row.board_id);
    if (q('SELECT COUNT(*) n FROM checklist_items WHERE card_id = ?').get(cardId).n >= 100) throw badRequest('Una tarjeta admite hasta 100 pasos.');
    return mutate((pending) => {
      const last = q('SELECT position FROM checklist_items WHERE card_id = ? ORDER BY position DESC LIMIT 1').get(cardId)?.position ?? null;
      const id = Number(q('INSERT INTO checklist_items (card_id, text, assignee_id, position) VALUES (?, ?, ?, ?)')
        .run(cardId, t, assigneeId, generateKeyBetween(last, null)).lastInsertRowid);
      recordEvent(pending, row.board_id, user.id, 'checklist.changed', { cardId, action: 'added', text: t }, cardId);
      touchCard(pending, row.board_id, user.id, cardId);
      return checklistDto(q('SELECT * FROM checklist_items WHERE id = ?').get(id));
    });
  }

  function updateChecklistItem(user, itemId, input) {
    const item = getChecklistItem(itemId);
    requireBoard(user, item.board_id, 'editor');
    const t = cleanText(input.text, 'El paso', { max: 300, required: false });
    if (input.done !== undefined && typeof input.done !== 'boolean') throw badRequest('Valor no válido.');
    checkAssignee(input.assigneeId, item.board_id);
    return mutate((pending) => {
      let position = item.position;
      if (input.index !== undefined) {
        if (!Number.isInteger(input.index)) throw badRequest('Posición no válida.');
        const others = q('SELECT id, position FROM checklist_items WHERE card_id = ? AND id != ? ORDER BY position').all(item.card_id, itemId);
        position = positionAtIndex(others, input.index);
      }
      q('UPDATE checklist_items SET text = ?, done = ?, assignee_id = ?, position = ? WHERE id = ?').run(
        t ?? item.text, input.done === undefined ? item.done : input.done ? 1 : 0,
        input.assigneeId === undefined ? item.assignee_id : input.assigneeId, position, itemId,
      );
      const action = input.done === true && !item.done ? 'done' : input.done === false && item.done ? 'undone' : 'edited';
      recordEvent(pending, item.board_id, user.id, 'checklist.changed', { cardId: item.card_id, action, text: t ?? item.text }, item.card_id);
      touchCard(pending, item.board_id, user.id, item.card_id);
      return checklistDto(q('SELECT * FROM checklist_items WHERE id = ?').get(itemId));
    });
  }

  function deleteChecklistItem(user, itemId) {
    const item = getChecklistItem(itemId);
    requireBoard(user, item.board_id, 'editor');
    mutate((pending) => {
      q('DELETE FROM checklist_items WHERE id = ?').run(itemId);
      recordEvent(pending, item.board_id, user.id, 'checklist.changed', { cardId: item.card_id, action: 'removed', text: item.text }, item.card_id);
      touchCard(pending, item.board_id, user.id, item.card_id);
    });
  }

  // ---------- card detail & history ----------
  function historyOf(cardId) {
    const rows = q(`SELECT seq, user_id, type, payload, created_at FROM activity
      WHERE card_id = ? AND type IN ('card.created','card.updated','card.moved','checklist.changed') ORDER BY seq`).all(cardId);
    const out = [];
    for (const r of rows) {
      const { data } = JSON.parse(r.payload);
      const base = { seq: r.seq, type: r.type, by: r.user_id, at: r.created_at };
      if (r.type === 'card.updated') {
        if (data.changes?.length) out.push({ ...base, changes: data.changes });
      } else if (r.type === 'card.moved') {
        if (data.fromColumnId !== data.card.columnId) out.push({ ...base, fromColumnId: data.fromColumnId, toColumnId: data.card.columnId });
      } else if (r.type === 'checklist.changed') {
        out.push({ ...base, action: data.action, text: data.text });
      } else {
        out.push(base);
      }
    }
    return out;
  }

  function getCardDetail(user, cardId) {
    const row = getCardRow(cardId);
    requireBoard(user, row.board_id);
    return {
      card: loadCard(cardId),
      checklist: q('SELECT * FROM checklist_items WHERE card_id = ? ORDER BY position').all(cardId).map(checklistDto),
      comments: (() => {
        const rows = q('SELECT * FROM comments WHERE card_id = ? ORDER BY id').all(cardId);
        const images = attachmentsOfComments(rows.map((r) => r.id));
        return rows.map((r) => commentDto(r, images.get(r.id)));
      })(),
      watcherIds: watchersOf(cardId),
      history: historyOf(cardId),
    };
  }

  // ---------- expected-time alerts ----------
  /**
   * Sends "por vencer" and "atrasada" alerts. Safe to run often: each alert is stored with a
   * dedupe key (once per column stay for "por vencer", once per day for "atrasada").
   */
  function runSlaCheck(at = new Date()) {
    const today = dateInZone(at, timeZone);
    let sent = 0;
    mutate((pending) => {
      for (const b of q('SELECT * FROM boards WHERE archived = 0').all()) {
        const board = boardDto(b);
        if (!isWorkDay(today, { workDays: board.workDays, holidays: board.holidays.map((h) => h.date) })) continue;
        const columns = new Map(columnsOf(b.id).map((c) => [c.id, c]));
        for (const r of q('SELECT * FROM cards WHERE board_id = ?').all(b.id)) {
          const card = cardDto(r, b.prefix);
          const t = cardTiming(card, columns.get(card.columnId), board, today, timeZone);
          if (!t.status || t.status === 'ok') continue;
          const reason = t.due === t.status ? 'due' : 'sla';
          const late = t.status === 'late';
          const key = late
            ? `late:${card.id}:${reason === 'due' ? card.dueDate : card.enteredColumnAt}:${today}`
            : `warn:${card.id}:${reason === 'due' ? card.dueDate : card.enteredColumnAt}`;
          const recipients = late ? [card.assigneeId, card.requesterId] : [card.assigneeId ?? card.requesterId];
          const before = pending.notes.length;
          notify(pending, recipients, {
            type: late ? 'late' : 'due_soon', boardId: b.id, cardId: card.id, dedupeKey: key,
            data: cardNoteData(card.id, null, { reason, days: t.days, expected: t.expected, dueDate: card.dueDate }),
          });
          sent += pending.notes.length - before;
        }
      }
    });
    return sent;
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
    needsSetup, setup, login, logout, userFromSession, touchSession, expireSessions,
    uploadAttachment, deletePendingAttachment, getAttachmentFile, cleanupAttachments,
    createInvitation, listInvitations, revokeInvitation, getInvitation, acceptInvitation,
    listUsers, updateUser,
    boardRole, listBoards, getBoard, createBoard, updateBoard,
    createColumn, updateColumn, deleteColumn,
    createType, updateType, deleteType, createLabel, updateLabel, deleteLabel,
    setMember, removeMember,
    createCard, updateCard, moveCard, deleteCard,
    getCardDetail, setWatching, createComment, updateComment, deleteComment,
    addChecklistItem, updateChecklistItem, deleteChecklistItem,
    listNotifications, markNotificationsRead, runSlaCheck,
    listTemplates, saveTemplate, deleteTemplate, getMetrics,
    eventsSince,
  };
}

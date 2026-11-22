import { shortDate } from './board-state.js';

const PRIORITY_LABEL = { urgent: 'Urgente', high: 'Alta', medium: 'Media', low: 'Baja' };
const num = (n) => String(n).replace('.', ',');
const quote = (s) => `“${s}”`;

/** Title and detail line for a notification in the bell. */
export function describeNotification(n) {
  const d = n.data || {};
  const actor = d.actorName || 'Alguien';
  const code = d.cardCode || '';
  switch (n.type) {
    case 'assigned': return { title: `${actor} te asignó ${code}`, detail: d.cardTitle };
    case 'mention': return { title: `${actor} te mencionó en ${code}`, detail: d.excerpt };
    case 'comment': return { title: `${actor} comentó en ${code}`, detail: d.excerpt };
    case 'blocked': return { title: `${actor} bloqueó ${code}`, detail: d.reason || d.cardTitle };
    case 'unblocked': return { title: `${actor} desbloqueó ${code}`, detail: d.cardTitle };
    case 'due_soon':
      return d.reason === 'due'
        ? { title: `${code} vence ${d.dueDate ? `el ${shortDate(d.dueDate)}` : 'pronto'}`, detail: d.cardTitle }
        : { title: `${code} lleva ${num(d.days)} de ${num(d.expected)} días en ${d.columnName}`, detail: d.cardTitle };
    case 'late':
      return d.reason === 'due'
        ? { title: `${code} venció el ${shortDate(d.dueDate)}`, detail: d.cardTitle }
        : { title: `${code} superó su tiempo en ${d.columnName} (${num(d.days)} de ${num(d.expected)} días)`, detail: d.cardTitle };
    default: return { title: code, detail: d.cardTitle };
  }
}

/** Severity drives the icon color: bad (late/blocked), warn (due soon), info. */
export function notificationTone(type) {
  if (type === 'late' || type === 'blocked') return 'bad';
  if (type === 'due_soon') return 'warn';
  return 'info';
}

function describeChange(c, ctx) {
  const person = (id) => ctx.people.get(id)?.name ?? 'alguien';
  switch (c.field) {
    case 'title': return 'cambió el título';
    case 'description': return 'editó la descripción';
    case 'priority': return `cambió la prioridad a ${PRIORITY_LABEL[c.to]}`;
    case 'typeId': return c.to ? `cambió el tipo a ${ctx.types.get(c.to)?.name ?? 'otro'}` : 'quitó el tipo';
    case 'assigneeId': return c.to ? `asignó a ${person(c.to)}` : 'quitó al responsable';
    case 'requesterId': return c.to ? `cambió el solicitante a ${person(c.to)}` : 'quitó al solicitante';
    case 'dueDate': return c.to ? `puso fecha límite ${shortDate(c.to)}` : 'quitó la fecha límite';
    case 'labelIds': return 'cambió las etiquetas';
    case 'blocked': return c.to ? 'bloqueó la tarjeta' : 'desbloqueó la tarjeta';
    case 'blockedReason': return null;
    default: return null;
  }
}

/**
 * One line of history, e.g. "movió de Backlog a In Progress".
 * ctx: { people: Map, columns: Map, types: Map }
 */
export function describeHistory(item, ctx) {
  switch (item.type) {
    case 'card.created': return 'creó la tarjeta';
    case 'card.moved': {
      const from = ctx.columns.get(item.fromColumnId)?.name ?? 'una columna eliminada';
      const to = ctx.columns.get(item.toColumnId)?.name ?? 'una columna eliminada';
      return `movió de ${from} a ${to}`;
    }
    case 'card.updated': {
      const blockedChange = item.changes.find((c) => c.field === 'blocked');
      const parts = item.changes
        .filter((c) => !(c.field === 'blockedReason' && blockedChange))
        .map((c) => (c.field === 'blockedReason' ? 'cambió el motivo del bloqueo' : describeChange(c, ctx)))
        .filter(Boolean);
      return parts.join(', ');
    }
    case 'checklist.changed': {
      const t = quote(item.text);
      return {
        added: `agregó el paso ${t}`, done: `completó ${t}`, undone: `reabrió ${t}`,
        removed: `quitó el paso ${t}`, edited: `editó el paso ${t}`,
      }[item.action] ?? `cambió el checklist`;
    }
    default: return '';
  }
}

/**
 * Merges consecutive checklist actions of the same kind by the same person within 30 min
 * into one entry with a count, so five added steps read as one line.
 */
export function groupHistory(items) {
  const out = [];
  for (const h of items) {
    const prev = out[out.length - 1];
    if (prev && h.type === 'checklist.changed' && prev.type === 'checklist.changed' && prev.by === h.by
      && prev.action === h.action && Date.parse(h.at) - Date.parse(prev.lastAt ?? prev.at) < 30 * 60_000) {
      prev.count = (prev.count ?? 1) + 1;
      prev.lastAt = h.at;
      continue;
    }
    out.push({ ...h });
  }
  return out;
}

const STEP_VERBS = { added: 'agregó', done: 'completó', undone: 'reabrió', removed: 'quitó', edited: 'editó' };
/** Text for a grouped checklist entry: "agregó 5 pasos al checklist". */
export function describeGroupedChecklist(item) {
  const verb = STEP_VERBS[item.action] ?? 'cambió';
  return item.action === 'added' ? `${verb} ${item.count} pasos al checklist` : `${verb} ${item.count} pasos del checklist`;
}

/** "ahora", "hace 5 min", "hace 3 h", "ayer", "12 nov". */
export function timeAgo(iso, now = new Date()) {
  const then = new Date(iso);
  const s = Math.max(0, (now - then) / 1000);
  if (s < 60) return 'ahora';
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400 && then.getDate() === now.getDate()) return `hace ${Math.floor(s / 3600)} h`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (then.toDateString() === y.toDateString()) return 'ayer';
  return shortDate(then.toISOString().slice(0, 10));
}

/** Splits a comment into text and mention pieces for highlighting. */
export function splitMentions(body, names) {
  const sorted = [...names].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!sorted.length) return [{ text: body }];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`@(${sorted.map(esc).join('|')})`, 'g');
  const out = [];
  let last = 0;
  for (const m of body.matchAll(re)) {
    if (m.index > last) out.push({ text: body.slice(last, m.index) });
    out.push({ text: m[0], mention: true });
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}

/** The "@query" being typed right before the caret, or null. */
export function mentionQuery(text, caret) {
  const m = text.slice(0, caret).match(/(?:^|\s)@([\p{L}\p{M}]+(?: [\p{L}\p{M}]*)?)?$/u);
  return m ? (m[1] ?? '') : null;
}

/**
 * Expected-time (SLA) rules shared by server (alerts) and browser (card colors).
 * Dates are 'YYYY-MM-DD' strings in the team's time zone.
 */
export const DEFAULT_PRIORITY_PCT = { urgent: 50, high: 100, medium: 100, low: 100 };
export const DEFAULT_WORK_DAYS = [1, 2, 3, 4, 5]; // 0 = domingo … 6 = sábado
export const WARN_RATIO = 0.75;

const fmtCache = new Map();
/** Calendar date of `date` in `timeZone` (browser's zone when omitted). */
export function dateInZone(date, timeZone) {
  const key = timeZone || '';
  if (!fmtCache.has(key)) {
    fmtCache.set(key, new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }));
  }
  return fmtCache.get(key).format(date);
}

/** Hour (0–23) of `date` in `timeZone`. */
export function hourInZone(date, timeZone) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(date));
}

export function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const weekday = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();

export function isWorkDay(ymd, cal) {
  return cal.workDays.includes(weekday(ymd)) && !cal.holidays.includes(ymd);
}

/** Working days after `from` up to and including `to` (0 when to <= from). */
export function workDaysBetween(from, to, cal) {
  if (to <= from) return 0;
  let n = 0;
  let d = from;
  for (let i = 0; i < 3660 && d < to; i++) {
    d = addDays(d, 1);
    if (isWorkDay(d, cal)) n++;
  }
  return n;
}

export function nextWorkDay(ymd, cal) {
  let d = ymd;
  for (let i = 0; i < 366; i++) {
    d = addDays(d, 1);
    if (isWorkDay(d, cal)) return d;
  }
  return addDays(ymd, 1);
}

/** Expected days in a column for a priority (e.g. 5 days × 50 % = 2.5). */
export function expectedDays(slaDays, priority, priorityPct = DEFAULT_PRIORITY_PCT) {
  if (!slaDays) return null;
  const pct = priorityPct?.[priority] ?? 100;
  return Math.max(0.5, (slaDays * pct) / 100);
}

const RANK = { ok: 0, warn: 1, late: 2 };
const worst = (a, b) => (RANK[b] > RANK[a] ? b : a);

/**
 * How a card is doing against its column's expected time and its due date.
 * @returns {{days:number, expected:number|null, sla:null|'ok'|'warn'|'late', due:null|'warn'|'late', status:null|'ok'|'warn'|'late'}}
 */
export function cardTiming(card, column, board, today, timeZone) {
  const none = { days: 0, expected: null, sla: null, due: null, status: null };
  if (!column || column.countsAs === 'done') return none;
  const cal = { workDays: board.workDays ?? DEFAULT_WORK_DAYS, holidays: (board.holidays ?? []).map((h) => h.date) };
  const entered = dateInZone(new Date(card.enteredColumnAt), timeZone);
  const days = workDaysBetween(entered, today, cal);
  const expected = expectedDays(column.slaDays, card.priority, board.priorityPct);

  let sla = null;
  if (expected) sla = days > expected ? 'late' : days >= expected * WARN_RATIO ? 'warn' : 'ok';

  let due = null;
  if (card.dueDate) {
    if (card.dueDate < today) due = 'late';
    else if (card.dueDate <= nextWorkDay(today, cal)) due = 'warn';
  }
  const status = sla || due ? worst(sla ?? 'ok', due ?? 'ok') : null;
  return { days, expected, sla, due, status };
}

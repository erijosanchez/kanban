/** Clean axis ticks from 0 to a "nice" max covering `max` (integers only: counts). */
export function niceTicks(max, target = 4) {
  if (!max || max <= 0) return [0, 1];
  const rough = max / target;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough));
  const top = Math.ceil(max / step) * step;
  const out = [];
  for (let v = 0; v <= top; v += step) out.push(v);
  return out;
}

/** "16 nov" style label for a week's Monday. */
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export function weekLabel(ymd) {
  const [, m, d] = ymd.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

/** 4.25 → "4,3"; null → "—". */
export function days(x) {
  if (x === null || x === undefined) return '—';
  return String(Math.round(x * 10) / 10).replace('.', ',');
}

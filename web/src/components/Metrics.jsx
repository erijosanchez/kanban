import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { api } from '../lib/api.js';
import { niceTicks, weekLabel, days } from '../lib/chart.js';
import { Icon, Link, FormError } from './ui.jsx';

function Tile({ label, value, unit, note, tone }) {
  return (
    <div class={`tile ${tone ?? ''}`}>
      <span class="tile-label">{label}</span>
      <span class="tile-value">{value}{unit && value !== '—' && <small> {unit}</small>}</span>
      {note && <span class="tile-note">{note}</span>}
    </div>
  );
}

function useWidth() {
  const ref = useRef();
  const [w, setW] = useState(640);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Weekly finished cards: one series, columns from a single baseline, hover/focus tooltip. */
function ThroughputChart({ weekly }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const [asTable, setAsTable] = useState(false);
  const H = 220;
  const pad = { l: 32, r: 12, t: 22, b: 28 };
  const ticks = niceTicks(Math.max(...weekly.map((w) => w.count)));
  const top = ticks.at(-1);
  const plotW = width - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const slot = plotW / weekly.length;
  const bw = Math.min(24, slot * 0.6);
  const y = (v) => pad.t + plotH - (v / top) * plotH;
  const r = 4;
  const columnPath = (x, v) => {
    const y0 = pad.t + plotH;
    const y1 = y(v);
    const h = y0 - y1;
    if (h <= 0) return '';
    const rr = Math.min(r, h, bw / 2);
    return `M${x},${y0} V${y1 + rr} Q${x},${y1} ${x + rr},${y1} H${x + bw - rr} Q${x + bw},${y1} ${x + bw},${y1 + rr} V${y0} Z`;
  };
  const last = weekly.length - 1;

  return (
    <section class="panel-block">
      <div class="block-head">
        <div>
          <h2>Tarjetas terminadas por semana</h2>
          <p class="muted">Últimas {weekly.length} semanas, de lunes a domingo.</p>
        </div>
        <span class="spacer" />
        <button class="btn sm ghost" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? 'Ver gráfico' : 'Ver como tabla'}</button>
      </div>
      {asTable ? (
        <div class="tbl-wrap"><table>
          <thead><tr><th>Semana del</th><th class="num">Terminadas</th></tr></thead>
          <tbody>{weekly.map((w) => <tr key={w.week}><td>{weekLabel(w.week)}</td><td class="num">{w.count}</td></tr>)}</tbody>
        </table></div>
      ) : (
        <div class="chart" ref={ref} data-testid="throughput-chart">
          <svg width={width} height={H} role="img" aria-label={`Terminadas por semana: ${weekly.map((w) => `${weekLabel(w.week)} ${w.count}`).join(', ')}`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} class="grid" />
                <text x={pad.l - 8} y={y(t)} class="tick" text-anchor="end" dominant-baseline="middle">{t}</text>
              </g>
            ))}
            {weekly.map((w, i) => {
              const x = pad.l + slot * i + (slot - bw) / 2;
              return (
                <g key={w.week}>
                  <path d={columnPath(x, w.count)} class={`col-mark ${hover === i ? 'on' : ''}`} />
                  {(i === last || hover === i) && w.count > 0 && (
                    <text x={x + bw / 2} y={y(w.count) - 6} class="cap" text-anchor="middle">{w.count}</text>
                  )}
                  <text x={x + bw / 2} y={H - 8} class="tick" text-anchor="middle">{slot > 44 || i % 2 === last % 2 ? weekLabel(w.week) : ''}</text>
                  <rect x={pad.l + slot * i} y={pad.t} width={slot} height={plotH} class="hit" tabIndex={0}
                    aria-label={`Semana del ${weekLabel(w.week)}: ${w.count} terminadas`}
                    onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} />
                </g>
              );
            })}
          </svg>
          {hover !== null && (
            <div class="chart-tip" style={{ left: `${Math.min(width - 150, Math.max(0, pad.l + slot * hover + slot / 2 - 75))}px`, top: `${Math.max(0, y(weekly[hover].count) - 58)}px` }}>
              <b>{weekly[hover].count} {weekly[hover].count === 1 ? 'tarjeta' : 'tarjetas'}</b>
              <span>semana del {weekLabel(weekly[hover].week)}</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Where cards wait: a table with an inline bar per column (single hue, value at the tip). */
function WaitingTable({ columns }) {
  const max = Math.max(1, ...columns.map((c) => c.avgDays ?? 0));
  return (
    <section class="panel-block">
      <div class="block-head"><div>
        <h2>Dónde esperan las tarjetas</h2>
        <p class="muted">Promedio de días hábiles que llevan hoy en cada columna abierta.</p>
      </div></div>
      <div class="tbl-wrap"><table class="wait">
        <thead><tr><th>Columna</th><th class="num">Tarjetas</th><th>Promedio</th><th class="num">Máximo</th></tr></thead>
        <tbody>{columns.map((c) => (
          <tr key={c.id}>
            <td>{c.name}</td>
            <td class="num">{c.wipLimit ? `${c.count} / ${c.wipLimit}` : c.count}</td>
            <td class="bar-cell">
              {c.avgDays !== null
                ? <span class="inline-bar"><i style={{ width: `${(c.avgDays / max) * 100}%` }} /><b>{days(c.avgDays)} d</b></span>
                : <span class="muted">—</span>}
            </td>
            <td class="num">{c.maxDays !== null ? `${c.maxDays} d` : '—'}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </section>
  );
}

export function Metrics({ id }) {
  const boardId = Number(id);
  const [m, setM] = useState(null);
  const [board, setBoard] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    Promise.all([api.get(`/api/boards/${boardId}/metrics`), api.get(`/api/boards/${boardId}`)])
      .then(([metrics, b]) => { setM(metrics); setBoard(b.board); }, (e) => setError(e.message));
  }, [boardId]);

  if (error) return <div class="page"><div class="page-inner"><FormError error={error} /><Link href="/">Volver a tableros</Link></div></div>;
  if (!m) return <div class="loading">Calculando métricas…</div>;

  return (
    <div class="page"><div class="page-inner">
      <div class="page-head">
        <Link href={`/b/${boardId}`} class="btn ghost icon-btn sm" aria-label="Volver al tablero"><Icon name="back" /></Link>
        <h1>Métricas · {board.name}</h1>
      </div>
      <div class="tiles" data-testid="metrics-tiles">
        <Tile label="En trabajo" value={m.wip} note="Tarjetas en columnas de trabajo" />
        <Tile label="Terminadas en 7 días" value={m.throughput7} />
        <Tile label="Terminadas en 30 días" value={m.throughput30} />
        <Tile label="Lead time (mediana)" value={days(m.leadMedian)} unit="d" note="De creada a terminada" />
        <Tile label="Cycle time (mediana)" value={days(m.cycleMedian)} unit="d" note="De empezada a terminada" />
        <Tile label="Cycle time p85" value={days(m.cycleP85)} unit="d" note="85 % termina en este tiempo o menos" />
        <Tile label="Atrasadas" value={m.late} tone={m.late ? 'bad' : ''} />
        <Tile label="Bloqueadas" value={m.blocked} tone={m.blocked ? 'bad' : ''} />
      </div>
      <p class="form-note">Los tiempos usan las {m.sample} tarjetas terminadas en los últimos 90 días, en días calendario. "Empezada" es la primera vez que entró a una columna que cuenta como "En trabajo".</p>
      <div class="metrics-grid">
        <ThroughputChart weekly={m.weekly} />
        <WaitingTable columns={m.columns} />
      </div>
      <section class="panel-block">
        <div class="block-head"><h2>Últimas terminadas</h2></div>
        {m.recentFinished.length === 0
          ? <p class="muted">Aún no hay tarjetas terminadas.</p>
          : (
            <div class="tbl-wrap"><table>
              <thead><tr><th>Tarjeta</th><th>Terminada</th><th class="num">Lead time</th><th class="num">Cycle time</th></tr></thead>
              <tbody>{m.recentFinished.map((f) => (
                <tr key={f.id}>
                  <td><code>{f.code}</code> {f.title}</td>
                  <td>{new Date(f.doneAt).toLocaleDateString('es', { day: 'numeric', month: 'short' })}</td>
                  <td class="num">{days(f.lead)} d</td>
                  <td class="num">{f.cycle === null ? '—' : `${days(f.cycle)} d`}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
      </section>
    </div></div>
  );
}

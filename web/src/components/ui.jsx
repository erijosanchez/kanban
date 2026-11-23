import { useEffect, useRef } from 'preact/hooks';
import { navigate, toasts } from '../store.js';

const paths = {
  board: <><rect x="3" y="4" width="5" height="16" rx="1.5" /><rect x="10" y="4" width="5" height="10" rx="1.5" /><rect x="17" y="4" width="4" height="13" rx="1.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  back: <path d="M19 12H5M11 6l-6 6 6 6" />,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1-4 4-6 8-6s7 2 8 6" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><circle cx="17" cy="9" r="2.5" /><path d="M17 14.5c2.3 0 4 1.5 4.5 4" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  down: <path d="M12 5v14M6 13l6 6 6-6" />,
  trash: <><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5" /></>,
  moon: <path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" />,
  logout: <><path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  alert: <><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.01" /></>,
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  bell: <><path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15z" /><path d="M10 20.5a2 2 0 004 0" /></>,
  chat: <path d="M4 5h16v11H9l-5 4z" />,
  lock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 018 0v3" /></>,
  unlock: <><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 017.5-2" /></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  filter: <path d="M4 5h16l-6 8v6l-4-2v-4z" />,
  checkbox: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 12.5l3 3 5-6" /></>,
  edit: <path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4" />,
  image: <><rect x="3" y="5" width="18" height="14" rx="1.5" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16l-5-5-8 8" /></>,
  left: <path d="M15 6l-6 6 6 6" />,
  right: <path d="M9 6l6 6-6 6" />,
  download: <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />,
  external: <><path d="M14 4h6v6M20 4l-9 9" /><path d="M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" /></>,
};

export function Icon({ name, size, ...rest }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"
      width={size} height={size} aria-hidden="true" {...rest}>
      {paths[name]}
    </svg>
  );
}

export const PRIORITY = {
  urgent: { label: 'Urgente', bars: 4 },
  high: { label: 'Alta', bars: 3 },
  medium: { label: 'Media', bars: 2 },
  low: { label: 'Baja', bars: 1 },
};

export function PriorityIcon({ level }) {
  const n = PRIORITY[level]?.bars ?? 0;
  const bars = [[1, 10, 5], [5, 7, 8], [9, 4, 11], [13, 1, 14]];
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      {bars.map(([x, y, h], i) => (
        <rect key={i} x={x} y={y} width="2.6" height={h} rx="1" fill="currentColor" opacity={i < n ? 1 : 0.25} />
      ))}
    </svg>
  );
}

export function Priority({ level }) {
  return (
    <span class={`prio p-${level}`}><PriorityIcon level={level} />{PRIORITY[level]?.label}</span>
  );
}

export function Avatar({ user, size = '', title }) {
  if (!user) return <span class={`av ghost ${size}`} title={title || 'Sin asignar'}>?</span>;
  return (
    <span class={`av ${size}`} style={{ background: user.color }} title={title || user.name}>{user.initials}</span>
  );
}

/** Internal link that navigates without reloading. */
export function Link({ href, children, ...rest }) {
  return (
    <a href={href} {...rest} onClick={(e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      navigate(href);
    }}>{children}</a>
  );
}

/** Closes on Escape and on backdrop click; traps initial focus. */
export function Overlay({ onClose, center = false, children, label }) {
  const ref = useRef();
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    const prev = document.activeElement;
    const first = ref.current?.querySelector('[autofocus], input, select, textarea, button');
    first?.focus();
    return () => { removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, []);
  return (
    <div class={`overlay ${center ? 'center' : ''}`} ref={ref} role="dialog" aria-modal="true" aria-label={label}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {children}
    </div>
  );
}

export function Toasts() {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.value.map((t) => <div key={t.id} class={`toast ${t.kind}`}>{t.message}</div>)}
    </div>
  );
}

export function FormError({ error }) {
  if (!error) return null;
  return <div class="form-error" role="alert">{error}</div>;
}

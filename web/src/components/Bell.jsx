import { useEffect, useState } from 'preact/hooks';
import { notifications, markRead, markAllRead } from '../lib/notifications.js';
import { describeNotification, notificationTone, timeAgo } from '../lib/describe.js';
import { navigate, openCardRequest } from '../store.js';
import { Icon } from './ui.jsx';

const ICON = { bad: 'alert', warn: 'clock', info: 'bell' };

export function Bell() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('unread');
  const { items, unread } = notifications.value;

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!e.target.closest('.bell')) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', close);
    addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', close); removeEventListener('keydown', esc); };
  }, [open]);

  const shown = tab === 'unread' ? items.filter((n) => !n.read) : items;
  const go = (n) => {
    if (!n.read) markRead([n.id]);
    setOpen(false);
    if (n.cardId) openCardRequest.value = { boardId: n.boardId, cardId: n.cardId };
    navigate(`/b/${n.boardId}`);
  };

  return (
    <div class="bell">
      <button class="btn ghost icon-btn" aria-label={`Notificaciones${unread ? `, ${unread} sin leer` : ''}`} aria-expanded={open}
        onClick={() => setOpen(!open)} data-testid="bell">
        <Icon name="bell" />
        {unread > 0 && <span class="badge-n" data-testid="bell-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div class="notif-panel" role="dialog" aria-label="Notificaciones">
          <div class="notif-head">
            <h2>Notificaciones</h2>
            <span class="spacer" />
            <div class="tabs" role="tablist">
              <button class="tab" role="tab" aria-selected={tab === 'unread'} onClick={() => setTab('unread')}>Sin leer</button>
              <button class="tab" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>Todas</button>
            </div>
          </div>
          <div class="notif-list">
            {shown.length === 0 && <p class="notif-empty">{tab === 'unread' ? 'Estás al día.' : 'Aún no tienes notificaciones.'}</p>}
            {shown.map((n) => {
              const { title, detail } = describeNotification(n);
              const tone = notificationTone(n.type);
              return (
                <button key={n.id} class={`notif-item ${n.read ? '' : 'unread'}`} onClick={() => go(n)}>
                  <span class={`dot-ico ${tone}`}><Icon name={ICON[tone]} /></span>
                  <span class="notif-text">
                    <span class="t">{title}</span>
                    {detail && <span class="s">{detail}</span>}
                    <span class="s">{n.data?.boardName}</span>
                  </span>
                  <span class="when">{timeAgo(n.createdAt)}</span>
                </button>
              );
            })}
          </div>
          {unread > 0 && (
            <div class="notif-foot"><button class="btn sm ghost" onClick={markAllRead}><Icon name="check" />Marcar todo como leído</button></div>
          )}
        </div>
      )}
    </div>
  );
}

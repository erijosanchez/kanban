import { signal } from '@preact/signals';
import { api } from './api.js';

export const notifications = signal({ items: [], unread: 0 });

export async function loadNotifications() {
  try {
    notifications.value = await api.get('/api/notifications');
  } catch { /* shown as empty; next live event fills it */ }
}

export function addNotification(n) {
  const { items, unread } = notifications.value;
  if (items.some((x) => x.id === n.id)) return;
  notifications.value = { items: [n, ...items].slice(0, 100), unread: unread + (n.read ? 0 : 1) };
}

export async function markRead(ids) {
  const { items } = notifications.value;
  const set = new Set(ids);
  notifications.value = {
    items: items.map((n) => (set.has(n.id) ? { ...n, read: true } : n)),
    unread: items.filter((n) => !n.read && !set.has(n.id)).length,
  };
  try {
    const { unread } = await api.post('/api/notifications/read', { ids });
    notifications.value = { ...notifications.value, unread };
  } catch { /* keep optimistic state */ }
}

export async function markAllRead() {
  notifications.value = { items: notifications.value.items.map((n) => ({ ...n, read: true })), unread: 0 };
  try { await api.post('/api/notifications/read', { all: true }); } catch { /* ignore */ }
}

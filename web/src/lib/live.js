import { signal } from '@preact/signals';
import { createSocket } from './socket.js';

/** One WebSocket for the whole app while logged in: board events, presence and notifications. */
export const liveStatus = signal('offline');
const listeners = new Set();
let socket = null;

export function startLive({ onUnauthorized } = {}) {
  if (socket) return;
  socket = createSocket({
    onStatus: (s) => { liveStatus.value = s; },
    onMessage: (msg) => { for (const fn of listeners) fn(msg); },
    onUnauthorized,
  });
  socket.start();
}

export function stopLive() {
  socket?.stop();
  socket = null;
  liveStatus.value = 'offline';
}

export const live = {
  subscribe: (boardId, getLastSeq) => socket?.subscribe(boardId, getLastSeq),
  unsubscribe: () => socket?.unsubscribe(),
  drag: (cardId) => socket?.drag(cardId),
  /** Adds a message listener; returns a function that removes it. */
  listen(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/**
 * Reconnecting WebSocket for one board at a time.
 * status: 'connecting' | 'live' | 'offline'
 */
export function createSocket({ onMessage, onStatus, onUnauthorized, url } = {}) {
  let ws = null;
  let wanted = null; // { boardId, getLastSeq }
  let attempt = 0;
  let timer = null;
  let pingTimer = null;
  let stopped = false;

  const wsUrl = url || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

  const send = (msg) => {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  };

  function subscribeNow() {
    if (wanted) send({ type: 'subscribe', boardId: wanted.boardId, lastSeq: wanted.getLastSeq() });
  }

  function open() {
    if (stopped) return;
    onStatus?.('connecting');
    ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      attempt = 0;
      onStatus?.('live');
      subscribeNow();
      clearInterval(pingTimer);
      pingTimer = setInterval(() => send({ type: 'ping' }), 25_000);
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      onMessage?.(msg);
    };
    ws.onclose = (e) => {
      clearInterval(pingTimer);
      ws = null;
      if (stopped) return;
      if (e.code === 4401) {
        onStatus?.('offline');
        onUnauthorized?.();
        return;
      }
      onStatus?.('offline');
      const delay = e.code === 4001 ? 100 : Math.min(10_000, 1000 * 2 ** attempt++);
      timer = setTimeout(open, delay);
    };
  }

  return {
    start() {
      stopped = false;
      if (!ws) open();
    },
    /** Joins a board; on every (re)connect it resends lastSeq to catch up. */
    subscribe(boardId, getLastSeq) {
      wanted = { boardId, getLastSeq };
      subscribeNow();
    },
    unsubscribe() {
      wanted = null;
      send({ type: 'unsubscribe' });
    },
    drag(cardId) { send({ type: 'drag', cardId }); },
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearInterval(pingTimer);
      ws?.close();
      ws = null;
    },
  };
}

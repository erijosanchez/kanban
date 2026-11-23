/**
 * Realtime hub: one WebSocket per browser tab, subscribed to at most one board.
 *
 * Client → server: {type:'subscribe', boardId, lastSeq}  {type:'unsubscribe'}  {type:'drag', cardId|null}  {type:'ping'}
 * Server → client: {type:'subscribed', boardId, events?|resync?}  {type:'event', event}  {type:'notification', notification}
 *                  {type:'presence', boardId, users, dragging}  {type:'access-revoked', boardId}
 *                  {type:'pong'}  {type:'error', message}
 */
export function createHub({ service, heartbeatMs = 30_000 }) {
  const conns = new Set();
  let nextId = 1;

  const send = (conn, msg) => {
    if (conn.socket.readyState === 1) conn.socket.send(JSON.stringify(msg));
  };

  function presenceOf(boardId) {
    const users = new Map();
    const dragging = [];
    for (const c of conns) {
      if (c.boardId !== boardId) continue;
      const { id, name, initials, color } = c.user;
      users.set(id, { id, name, initials, color });
      if (c.dragging) dragging.push({ cardId: c.dragging, userId: id });
    }
    return { type: 'presence', boardId, users: [...users.values()], dragging };
  }

  function broadcastPresence(boardId) {
    if (!boardId) return;
    const msg = presenceOf(boardId);
    for (const c of conns) if (c.boardId === boardId) send(c, msg);
  }

  function leave(conn) {
    const prev = conn.boardId;
    conn.boardId = null;
    conn.dragging = null;
    broadcastPresence(prev);
  }

  function handleMessage(conn, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return send(conn, { type: 'error', message: 'Mensaje no válido.' });
    }
    switch (msg?.type) {
      case 'ping':
        return send(conn, { type: 'pong' });
      case 'subscribe': {
        const boardId = Number(msg.boardId);
        if (!service.boardRole(conn.user, boardId)) {
          leave(conn);
          return send(conn, { type: 'access-revoked', boardId });
        }
        if (conn.boardId !== boardId) leave(conn);
        conn.boardId = boardId;
        const lastSeq = Number.isInteger(msg.lastSeq) ? msg.lastSeq : null;
        const reply = { type: 'subscribed', boardId };
        if (lastSeq !== null) {
          const events = service.eventsSince(conn.user, boardId, lastSeq);
          if (events === null) reply.resync = true;
          else reply.events = events;
        }
        send(conn, reply);
        return broadcastPresence(boardId);
      }
      case 'unsubscribe':
        return leave(conn);
      case 'drag': {
        if (!conn.boardId) return;
        conn.dragging = Number.isInteger(msg.cardId) ? msg.cardId : null;
        return broadcastPresence(conn.boardId);
      }
      default:
        return send(conn, { type: 'error', message: 'Tipo de mensaje desconocido.' });
    }
  }

  function handleConnection(socket, user, sessionHash = null) {
    const conn = { id: nextId++, socket, user, sessionHash, boardId: null, dragging: null, alive: true };
    conns.add(conn);
    socket.on('message', (data) => handleMessage(conn, data.toString()));
    socket.on('pong', () => { conn.alive = true; });
    socket.on('close', () => {
      conns.delete(conn);
      broadcastPresence(conn.boardId);
    });
    socket.on('error', () => socket.terminate());
  }

  /** Called by the service after each committed mutation. */
  function publish(events) {
    for (const event of events) {
      for (const c of conns) {
        if (c.boardId !== event.boardId) continue;
        if (event.type === 'config' && !service.boardRole(c.user, event.boardId)) {
          // Removed from the board: stop sending it anything.
          leave(c);
          send(c, { type: 'access-revoked', boardId: event.boardId });
          continue;
        }
        send(c, { type: 'event', event });
      }
    }
  }

  /** Delivers notifications to every open tab of each recipient, whatever board they are on. */
  function notifyUsers(notes) {
    for (const { userId, notification } of notes) {
      for (const c of conns) if (c.user.id === userId) send(c, { type: 'notification', notification });
    }
  }

  /**
   * Closes every connection of a user. 4401 = logged out (deactivated);
   * 4001 = permissions changed, the client reconnects with fresh ones.
   */
  function disconnectUser(userId, code = 4001) {
    for (const c of conns) if (c.user.id === userId) c.socket.close(code, code === 4401 ? 'deactivated' : 'refresh');
  }

  /** Closes the live connections of sessions that ended (idle timeout or expiry). */
  function disconnectSessions(hashes) {
    const set = new Set(hashes);
    for (const c of conns) if (c.sessionHash && set.has(c.sessionHash)) c.socket.close(4401, 'idle');
  }

  const heartbeat = setInterval(() => {
    for (const c of conns) {
      if (!c.alive) { c.socket.terminate(); continue; }
      c.alive = false;
      c.socket.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();

  function close() {
    clearInterval(heartbeat);
    for (const c of conns) c.socket.terminate();
    conns.clear();
  }

  return { handleConnection, publish, notifyUsers, disconnectUser, disconnectSessions, close, size: () => conns.size };
}

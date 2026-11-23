import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { existsSync, createReadStream } from 'node:fs';
import { openDb } from './db.js';
import { createService } from './service.js';
import { createHub } from './realtime.js';
import { HttpError, unauthorized, badRequest } from './errors.js';
import { SESSION_DAYS, hashToken } from './auth.js';
import { createScheduler } from './scheduler.js';
import { createFileStore, MAX_IMAGE_BYTES } from './files.js';

export const COOKIE = 'pista_sid';

/**
 * Builds the HTTP + WebSocket app.
 * @param {object} opts
 * @param {string} [opts.dbPath] SQLite file (':memory:' for tests)
 * @param {boolean} [opts.secureCookies] send cookies only over HTTPS
 * @param {boolean} [opts.trustProxy] trust X-Forwarded-* (behind Caddy)
 * @param {string} [opts.staticDir] built web app to serve
 * @param {object} [opts.loginLimit] {max, timeWindow} for login attempts
 * @param {string} [opts.uploadsDir] where uploaded images are stored (none = uploads disabled)
 * @param {number} [opts.sessionIdleMinutes] sign out after this long without activity (0 = never)
 */
export async function buildApp({
  dbPath = ':memory:', logger = false, secureCookies = false, trustProxy = false, staticDir,
  loginLimit = { max: 10, timeWindow: '15 minutes' }, heartbeatMs, timeZone = 'America/Lima', backup = null,
  uploadsDir = null, sessionIdleMinutes = 30,
} = {}) {
  const app = Fastify({ logger, trustProxy, bodyLimit: 256 * 1024 });
  const db = openDb(dbPath);
  const files = uploadsDir ? createFileStore(uploadsDir) : null;
  // The server allows one extra minute so a tab that pinged just before the limit isn't cut short.
  const idleMs = sessionIdleMinutes > 0 ? sessionIdleMinutes * 60_000 : 0;
  let hub;
  const service = createService(db, {
    timeZone, files, idleMs: idleMs ? idleMs + 60_000 : 0,
    onEvents: (events) => hub?.publish(events),
    onNotifications: (notes) => hub?.notifyUsers(notes),
  });
  hub = createHub({ service, heartbeatMs });
  const scheduler = createScheduler({
    service, db, log: app.log, timeZone, backup, uploadsDir,
    onExpiredSessions: (sessions) => hub.disconnectSessions(sessions.map((x) => x.tokenHash)),
  });

  // Only JSON bodies: blocks cross-site form/text posts (CSRF) on top of SameSite cookies.
  app.removeContentTypeParser('text/plain');
  // Raw image uploads (the browser sends the file itself as the body).
  app.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: MAX_IMAGE_BYTES }, (req, payload, done) => done(null, payload));

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(websocket);

  app.decorateRequest('user', null);

  const setSession = (reply, token) => reply.setCookie(COOKIE, token, {
    path: '/', httpOnly: true, sameSite: 'lax', secure: secureCookies, maxAge: SESSION_DAYS * 86400,
  });

  const auth = async (req) => {
    req.user = service.userFromSession(req.cookies[COOKIE]);
    if (!req.user) throw unauthorized();
    // Changes count as activity; reads (and live updates) don't, so an untouched tab still times out.
    if (req.method !== 'GET') service.touchSession(req.cookies[COOKIE]);
  };
  const sessionInfo = { idleMinutes: sessionIdleMinutes };

  const id = (v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw badRequest('Identificador no válido.');
    return n;
  };
  const body = (req) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.status).send({ error: err.message, code: err.code });
    }
    if (err.statusCode === 413) {
      return reply.status(413).send({ error: 'La imagen pesa más de 5 MB.', code: 'too_large' });
    }
    if (err.statusCode === 415) {
      return reply.status(415).send({ error: 'Solo se aceptan imágenes PNG, JPG, WEBP o GIF.', code: 'bad_type' });
    }
    if (err.statusCode === 429) {
      return reply.status(429).send({ error: 'Demasiados intentos. Espera unos minutos y vuelve a intentar.', code: 'rate_limited' });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: 'Solicitud no válida.', code: err.code });
    }
    req.log.error(err);
    return reply.status(500).send({ error: 'Ocurrió un error en el servidor. Intenta de nuevo.', code: 'internal' });
  });

  // ---------- health ----------
  app.get('/api/health', async () => ({ ok: true }));

  // ---------- setup & auth ----------
  app.get('/api/setup', async () => ({ needsSetup: service.needsSetup() }));

  app.post('/api/setup', { config: { rateLimit: loginLimit } }, async (req, reply) => {
    const { token, user } = await service.setup(body(req));
    setSession(reply, token);
    return { user, session: sessionInfo };
  });

  app.post('/api/auth/login', { config: { rateLimit: loginLimit } }, async (req, reply) => {
    const { email, password } = body(req);
    const { token, user } = await service.login(email, password);
    setSession(reply, token);
    return { user, session: sessionInfo };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    service.logout(req.cookies[COOKIE]);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: auth }, async (req) => ({ user: req.user, session: sessionInfo }));
  // The open tab reports that someone is using it (clicks, keys, scroll), which keeps the session alive.
  app.post('/api/auth/activity', { preHandler: auth }, async () => ({ ok: true }));

  // ---------- invitations ----------
  app.get('/api/invitations/:token', async (req) => service.getInvitation(req.params.token));

  app.post('/api/invitations/:token/accept', { config: { rateLimit: loginLimit } }, async (req, reply) => {
    const { token, user } = await service.acceptInvitation(req.params.token, body(req));
    setSession(reply, token);
    return { user, session: sessionInfo };
  });

  app.register(async (priv) => {
    priv.addHook('preHandler', auth);

    priv.get('/api/invitations', async (req) => service.listInvitations(req.user));
    priv.post('/api/invitations', async (req) => service.createInvitation(req.user, body(req)));
    priv.delete('/api/invitations/:id', async (req) => {
      service.revokeInvitation(req.user, id(req.params.id));
      return { ok: true };
    });

    // ---------- users ----------
    priv.get('/api/users', async (req) => service.listUsers(req.user));
    priv.patch('/api/users/:id', async (req) => {
      const userId = id(req.params.id);
      const { role, active } = body(req);
      const updated = service.updateUser(req.user, userId, { role, active });
      // Force their open tabs to reconnect with the new permissions (or log out).
      hub.disconnectUser(userId, active === false ? 4401 : 4001);
      return updated;
    });

    // ---------- boards ----------
    priv.get('/api/boards', async (req) => service.listBoards(req.user));
    priv.post('/api/boards', async (req) => service.createBoard(req.user, body(req)));
    priv.get('/api/boards/:id', async (req) => service.getBoard(req.user, id(req.params.id)));
    priv.patch('/api/boards/:id', async (req) => service.updateBoard(req.user, id(req.params.id), body(req)));

    priv.post('/api/boards/:id/columns', async (req) => service.createColumn(req.user, id(req.params.id), body(req)));
    priv.patch('/api/columns/:id', async (req) => service.updateColumn(req.user, id(req.params.id), body(req)));
    priv.delete('/api/columns/:id', async (req) => {
      const moveTo = req.query.moveTo ? id(req.query.moveTo) : null;
      service.deleteColumn(req.user, id(req.params.id), moveTo);
      return { ok: true };
    });

    priv.post('/api/boards/:id/types', async (req) => service.createType(req.user, id(req.params.id), body(req)));
    priv.patch('/api/types/:id', async (req) => service.updateType(req.user, id(req.params.id), body(req)));
    priv.delete('/api/types/:id', async (req) => {
      service.deleteType(req.user, id(req.params.id));
      return { ok: true };
    });

    priv.post('/api/boards/:id/labels', async (req) => service.createLabel(req.user, id(req.params.id), body(req)));
    priv.patch('/api/labels/:id', async (req) => service.updateLabel(req.user, id(req.params.id), body(req)));
    priv.delete('/api/labels/:id', async (req) => {
      service.deleteLabel(req.user, id(req.params.id));
      return { ok: true };
    });

    priv.put('/api/boards/:id/members/:userId', async (req) =>
      service.setMember(req.user, id(req.params.id), id(req.params.userId), body(req).role));
    priv.delete('/api/boards/:id/members/:userId', async (req) =>
      service.removeMember(req.user, id(req.params.id), id(req.params.userId)));

    // ---------- cards ----------
    priv.post('/api/boards/:id/cards', async (req) => service.createCard(req.user, id(req.params.id), body(req)));
    priv.patch('/api/cards/:id', async (req) => service.updateCard(req.user, id(req.params.id), body(req)));
    priv.post('/api/cards/:id/move', async (req) => service.moveCard(req.user, id(req.params.id), body(req)));
    priv.delete('/api/cards/:id', async (req) => {
      service.deleteCard(req.user, id(req.params.id));
      return { ok: true };
    });

    // ---------- card detail: comments, checklist, watchers, history ----------
    priv.get('/api/cards/:id/detail', async (req) => service.getCardDetail(req.user, id(req.params.id)));
    priv.put('/api/cards/:id/watch', async (req) => service.setWatching(req.user, id(req.params.id), true));
    priv.delete('/api/cards/:id/watch', async (req) => service.setWatching(req.user, id(req.params.id), false));

    priv.post('/api/cards/:id/comments', async (req) => service.createComment(req.user, id(req.params.id), body(req)));
    priv.patch('/api/comments/:id', async (req) => service.updateComment(req.user, id(req.params.id), body(req)));
    priv.delete('/api/comments/:id', async (req) => {
      service.deleteComment(req.user, id(req.params.id));
      return { ok: true };
    });

    priv.post('/api/cards/:id/attachments', async (req) => {
      if (!Buffer.isBuffer(req.body)) throw badRequest('Solo se aceptan imágenes PNG, JPG, WEBP o GIF.', 'bad_type');
      return service.uploadAttachment(req.user, id(req.params.id), { buffer: req.body, name: req.query.name });
    });
    priv.delete('/api/attachments/:id', async (req) => {
      service.deletePendingAttachment(req.user, id(req.params.id));
      return { ok: true };
    });
    priv.get('/api/files/:id', async (req, reply) => {
      const file = service.getAttachmentFile(req.user, id(req.params.id));
      const disposition = req.query.download ? 'attachment' : 'inline';
      reply
        .type(file.mime)
        .header('Content-Length', file.size)
        .header('Cache-Control', 'private, max-age=31536000, immutable')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`);
      return reply.send(createReadStream(file.path));
    });

    priv.post('/api/cards/:id/checklist', async (req) => service.addChecklistItem(req.user, id(req.params.id), body(req)));
    priv.patch('/api/checklist/:id', async (req) => service.updateChecklistItem(req.user, id(req.params.id), body(req)));
    priv.delete('/api/checklist/:id', async (req) => {
      service.deleteChecklistItem(req.user, id(req.params.id));
      return { ok: true };
    });

    // ---------- metrics & templates ----------
    priv.get('/api/boards/:id/metrics', async (req) => service.getMetrics(req.user, id(req.params.id)));
    priv.get('/api/templates', async () => service.listTemplates());
    priv.post('/api/boards/:id/template', async (req) => service.saveTemplate(req.user, id(req.params.id), body(req)));
    priv.delete('/api/templates/:id', async (req) => {
      service.deleteTemplate(req.user, id(req.params.id));
      return { ok: true };
    });

    // ---------- notifications ----------
    priv.get('/api/notifications', async (req) => service.listNotifications(req.user));
    priv.post('/api/notifications/read', async (req) => service.markNotificationsRead(req.user, body(req)));
  });

  // ---------- realtime ----------
  app.get('/ws', { websocket: true }, (socket, req) => {
    const origin = req.headers.origin;
    if (origin) {
      let originHost = null;
      try { originHost = new URL(origin).host; } catch { /* invalid origin */ }
      if (originHost !== req.headers.host) {
        socket.close(4403, 'origin');
        return;
      }
    }
    const token = req.cookies[COOKIE];
    const user = service.userFromSession(token);
    if (!user) {
      socket.close(4401, 'unauthorized');
      return;
    }
    hub.handleConnection(socket, user, hashToken(token));
  });

  // ---------- web app ----------
  if (staticDir && existsSync(staticDir)) {
    // wildcard: files are looked up per request, so a rebuild needs no restart.
    await app.register(fastifyStatic, { root: staticDir, wildcard: true, maxAge: '1h' });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && req.url !== '/ws') {
        return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
      }
      return reply.status(404).send({ error: 'No se encontró.', code: 'not_found' });
    });
  }

  app.addHook('onClose', async () => {
    scheduler.stop();
    hub.close();
    db.close();
  });

  return { app, service, hub, db, scheduler, files };
}

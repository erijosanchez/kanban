import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { buildApp } from './app.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const production = env.NODE_ENV === 'production';

const dbPath = env.DB_PATH || resolve(root, 'data/pista.db');
const { app, scheduler } = await buildApp({
  dbPath,
  uploadsDir: env.UPLOADS_DIR || resolve(dirname(dbPath), 'uploads'),
  sessionIdleMinutes: Number(env.SESSION_IDLE_MINUTES ?? 30),
  timeZone: env.TIME_ZONE || 'America/Lima',
  backup: env.BACKUP_DIR === 'off' ? null : {
    dir: env.BACKUP_DIR || resolve(dirname(dbPath), 'backups'),
    keep: Number(env.BACKUP_KEEP || 30),
    hour: Number(env.BACKUP_HOUR || 3),
  },
  staticDir: env.STATIC_DIR || resolve(root, 'dist'),
  logger: { level: env.LOG_LEVEL || (production ? 'info' : 'warn') },
  secureCookies: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : production,
  trustProxy: env.TRUST_PROXY === 'true',
  loginLimit: { max: Number(env.LOGIN_MAX_ATTEMPTS || 10), timeWindow: '15 minutes' },
});

const port = Number(env.PORT || 3000);
const host = env.HOST || '0.0.0.0';

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close();
    process.exit(0);
  });
}

await app.listen({ port, host });
if (env.SCHEDULER !== 'off') scheduler.start();
console.log(`Pista escuchando en http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);

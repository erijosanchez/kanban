import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { buildApp } from './app.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const production = env.NODE_ENV === 'production';

const { app } = await buildApp({
  dbPath: env.DB_PATH || resolve(root, 'data/pista.db'),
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
console.log(`Pista escuchando en http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);

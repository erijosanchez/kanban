import { request } from '@playwright/test';
import { ADMIN, BASE } from './fixtures.js';

/** Creates the admin account once for the whole run (the DB is fresh). */
export default async function globalSetup() {
  const ctx = await request.newContext({ baseURL: BASE });
  const status = await (await ctx.get('/api/setup')).json();
  if (status.needsSetup) {
    const r = await ctx.post('/api/setup', { data: ADMIN });
    if (!r.ok()) throw new Error(`setup failed: ${await r.text()}`);
  }
  await ctx.dispose();
}

import { expect } from '@playwright/test';

export const BASE = 'http://localhost:3999';
export const ADMIN = { name: 'Erick Sánchez', email: 'admin@pista.test', password: 'clave-segura-1' };

let seq = 0;
/** Unique-ish suffix so tests never collide on emails or board prefixes. */
export const uid = () => `${Date.now().toString(36).slice(-4)}${(seq++).toString(36)}`.toUpperCase();

export async function login(page, { email, password }) {
  await page.goto('/login');
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Tableros', exact: true })).toBeVisible();
}

/** Admin API helper using a logged-in request context. */
export async function adminApi(playwright) {
  const ctx = await playwright.request.newContext({ baseURL: BASE });
  const r = await ctx.post('/api/auth/login', { data: { email: ADMIN.email, password: ADMIN.password } });
  expect(r.ok()).toBeTruthy();
  return ctx;
}

/** Creates a member through the real invitation flow, via API. */
export async function createMember(playwright, name) {
  const admin = await adminApi(playwright);
  const first = name.split(' ')[0].normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const email = `${first}.${uid().toLowerCase()}@pista.test`;
  const inv = await (await admin.post('/api/invitations', { data: { email } })).json();
  const ctx = await playwright.request.newContext({ baseURL: BASE });
  const r = await ctx.post(`/api/invitations/${inv.token}/accept`, { data: { name, password: 'clave-segura-2' } });
  expect(r.ok()).toBeTruthy();
  const user = (await r.json()).user;
  await ctx.dispose();
  await admin.dispose();
  return { ...user, email, password: 'clave-segura-2' };
}

export const column = (page, name) => page.locator(`section.col[data-column="${name}"]`);
export const cardIn = (page, columnName, title) => column(page, columnName).locator('.card', { hasText: title });

/** Drags a card onto a column using real mouse moves (SortableJS fallback mode). */
export async function dragCard(page, card, target) {
  // A card that just moved remotely glides into place; grab it once it has landed.
  await card.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const from = await card.boundingBox();
  const list = target.locator('.col-list');
  const to = await list.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 4 });
  const tx = to.x + to.width / 2;
  const ty = to.y + Math.min(to.height - 10, 30);
  await page.mouse.move(tx, ty, { steps: 12 });
  await page.mouse.move(tx, ty + 2, { steps: 2 });
  await page.mouse.up();
}

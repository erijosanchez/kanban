import { test, expect } from '@playwright/test';
import { ADMIN, login, uid, column, cardIn, dragCard, adminApi, createMember } from './fixtures.js';

test('two people see each other and every move live, without reloading', async ({ browser, playwright }) => {
  const carla = await createMember(playwright, 'Carla Andrade');
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `En vivo ${uid()}`, prefix: `V${uid().slice(-4)}` } })).json();
  await api.put(`/api/boards/${board.board.id}/members/${carla.id}`, { data: { role: 'editor' } });

  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const erick = await ctxA.newPage();
  const carlaPage = await ctxB.newPage();
  await login(erick, ADMIN);
  await login(carlaPage, carla);
  await erick.goto(`/b/${board.board.id}`);
  await carlaPage.goto(`/b/${board.board.id}`);

  // Presence: both appear on both screens.
  await expect(erick.getByTestId('presence')).toContainText('2 en el tablero');
  await expect(carlaPage.getByTestId('presence')).toContainText('2 en el tablero');

  // Erick creates a card → Carla sees it.
  await erick.getByRole('button', { name: 'Nueva tarjeta' }).click();
  await erick.locator('#card-title').fill('Plantillas genéricas');
  await erick.getByRole('button', { name: 'Crear tarjeta' }).click();
  await expect(cardIn(carlaPage, 'Backlog', 'Plantillas genéricas')).toBeVisible();

  // Erick drags it → Carla sees it move, with a notice of who moved it.
  await dragCard(erick, cardIn(erick, 'Backlog', 'Plantillas genéricas'), column(erick, 'In Progress'));
  await expect(cardIn(carlaPage, 'In Progress', 'Plantillas genéricas')).toBeVisible({ timeout: 2000 });
  await expect(carlaPage.locator('.toast')).toContainText('ES movió');
  await expect(carlaPage.locator('.toast')).toContainText('a In Progress');

  // Carla drags it on → Erick sees it.
  await dragCard(carlaPage, cardIn(carlaPage, 'In Progress', 'Plantillas genéricas'), column(carlaPage, 'Review'));
  await expect(cardIn(erick, 'Review', 'Plantillas genéricas')).toBeVisible({ timeout: 2000 });

  // Carla edits the title → Erick sees the new title.
  await cardIn(carlaPage, 'Review', 'Plantillas').click();
  await carlaPage.locator('#card-title').fill('Plantillas genéricas de productos');
  await carlaPage.getByRole('button', { name: 'Guardar' }).click();
  await expect(cardIn(erick, 'Review', 'Plantillas genéricas de productos')).toBeVisible();

  // Configuration changes arrive too.
  await api.post(`/api/boards/${board.board.id}/columns`, { data: { name: 'QA', index: 5 } });
  await expect(column(carlaPage, 'QA')).toBeVisible();

  // Carla leaves → Erick's presence updates.
  await ctxB.close();
  await expect(erick.getByTestId('presence')).toContainText('1 en el tablero');
  await ctxA.close();
  await api.dispose();
});

test('catches up after losing the connection', async ({ browser, playwright }) => {
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Reconexión ${uid()}`, prefix: `R${uid().slice(-4)}` } })).json();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await expect(page.getByTestId('live-status')).toHaveText('En vivo');

  await ctx.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  // While offline, someone else adds a card.
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Creada sin conexión' } });
  await ctx.setOffline(false);
  await expect(cardIn(page, 'Backlog', 'Creada sin conexión')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('live-status')).toHaveText('En vivo');
  await ctx.close();
  await api.dispose();
});

test('a viewer can watch but not move or create cards', async ({ browser, playwright }) => {
  const viewer = await createMember(playwright, 'Lucía Ramos');
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Lectura ${uid()}`, prefix: `L${uid().slice(-4)}` } })).json();
  await api.put(`/api/boards/${board.board.id}/members/${viewer.id}`, { data: { role: 'viewer' } });
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Solo mirar' } });

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, viewer);
  await page.goto(`/b/${board.board.id}`);
  await expect(cardIn(page, 'Backlog', 'Solo mirar')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nueva tarjeta' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Agregar tarjeta' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Configurar' })).toHaveCount(0);
  await dragCard(page, cardIn(page, 'Backlog', 'Solo mirar'), column(page, 'Review'));
  await expect(cardIn(page, 'Backlog', 'Solo mirar')).toBeVisible();
  await expect(column(page, 'Review').locator('.card')).toHaveCount(0);
  await ctx.close();
  await api.dispose();
});

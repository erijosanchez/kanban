import { test, expect } from '@playwright/test';
import { ADMIN, login, uid, column, cardIn, dragCard, adminApi } from './fixtures.js';

async function boardWithCards(playwright, titles) {
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Config ${uid()}`, prefix: `C${uid().slice(-4)}` } })).json();
  for (const title of titles) await api.post(`/api/boards/${board.board.id}/cards`, { data: { title } });
  await api.dispose();
  return board;
}

test('adds, renames, reorders and removes columns', async ({ page, playwright }) => {
  const board = await boardWithCards(playwright, ['Tarjeta A']);
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await page.getByRole('button', { name: 'Configurar' }).click();
  const settings = page.getByTestId('settings');

  await settings.locator('#new-column-name').fill('QA');
  await settings.getByRole('button', { name: 'Agregar columna' }).click();
  await expect(column(page, 'QA')).toBeAttached();
  let names = await page.locator('section.col h2').allTextContents();
  expect(names).toEqual(['Backlog', 'Refinement', 'Selected', 'In Progress', 'Review', 'QA', 'Done']);

  const qa = settings.getByTestId('column-row-QA');
  await qa.getByLabel('Nombre de la columna').fill('Testing');
  await qa.getByLabel('Nombre de la columna').press('Enter');
  await expect(column(page, 'Testing')).toBeAttached();

  await settings.getByRole('button', { name: 'Subir Testing' }).click();
  names = await page.locator('section.col h2').allTextContents();
  await expect.poll(async () => (await page.locator('section.col h2').allTextContents()).indexOf('Testing')).toBe(4);

  // Removing a column with cards asks where to move them.
  const backlog = settings.getByTestId('column-row-Backlog');
  await backlog.getByRole('button', { name: 'Quitar Backlog' }).click();
  await expect(backlog).toContainText('Tiene 1 tarjeta. Moverlas a');
  await backlog.locator('select').last().selectOption({ label: 'Selected' });
  await backlog.getByRole('button', { name: 'Quitar', exact: true }).click();
  await page.getByRole('button', { name: 'Cerrar' }).click();
  await expect(column(page, 'Backlog')).toHaveCount(0);
  await expect(cardIn(page, 'Selected', 'Tarjeta A')).toBeVisible();
});

test('a full column in block mode rejects a drop and the card goes back', async ({ page, playwright }) => {
  const board = await boardWithCards(playwright, ['Uno', 'Dos']);
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await page.getByRole('button', { name: 'Configurar' }).click();
  const review = page.getByTestId('column-row-Review');
  await review.getByLabel('Límite WIP de Review').fill('1');
  await review.getByLabel('Límite WIP de Review').blur();
  await review.getByLabel('Modo WIP de Review').selectOption('block');
  await page.getByRole('button', { name: 'Cerrar' }).click();
  await expect(column(page, 'Review').locator('.wip')).toHaveText('0 / 1');

  await dragCard(page, cardIn(page, 'Backlog', 'Uno'), column(page, 'Review'));
  await expect(cardIn(page, 'Review', 'Uno')).toBeVisible();
  await expect(column(page, 'Review').locator('.wip')).toHaveText('1 / 1');

  await dragCard(page, cardIn(page, 'Backlog', 'Dos'), column(page, 'Review'));
  await expect(page.locator('.toast.error')).toContainText('Review llegó a su límite de 1 tarjetas');
  await expect(cardIn(page, 'Backlog', 'Dos')).toBeVisible();
  await expect(column(page, 'Review').locator('.card')).toHaveCount(1);
});

test('warn mode lets the card in but marks the column', async ({ page, playwright }) => {
  const board = await boardWithCards(playwright, ['Uno', 'Dos']);
  const api = await adminApi(playwright);
  const review = board.columns.find((c) => c.name === 'Review');
  await api.patch(`/api/columns/${review.id}`, { data: { wipLimit: 1 } });
  await api.dispose();
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await dragCard(page, cardIn(page, 'Backlog', 'Uno'), column(page, 'Review'));
  await expect(cardIn(page, 'Review', 'Uno')).toBeVisible();
  await dragCard(page, cardIn(page, 'Backlog', 'Dos'), column(page, 'Review'));
  await expect(cardIn(page, 'Review', 'Dos')).toBeVisible();
  await expect(page.locator('.toast.warn')).toContainText('Review superó su límite (2/1)');
  await expect(column(page, 'Review')).toHaveClass(/over/);
  await expect(column(page, 'Review')).toContainText('Límite superado');
});

test('manages types, labels and members', async ({ page, playwright }) => {
  const board = await boardWithCards(playwright, []);
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await page.getByRole('button', { name: 'Configurar' }).click();
  const settings = page.getByTestId('settings');

  await settings.getByRole('tab', { name: 'Tipos' }).click();
  await settings.locator('#new-types-name').fill('Mejora');
  await settings.getByRole('button', { name: 'Agregar' }).click();
  await expect(page.getByRole('button', { name: 'Mejora', exact: true })).toBeAttached();

  await settings.getByRole('tab', { name: 'Etiquetas' }).click();
  await settings.locator('#new-labels-name').fill('Pagos');
  await settings.getByRole('button', { name: 'Agregar' }).click();
  await expect(settings.getByLabel('Nombre de Pagos')).toBeVisible();

  await settings.getByRole('tab', { name: 'Miembros' }).click();
  await expect(settings.getByText(ADMIN.name)).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar' }).click();

  // The new label is available on cards.
  await page.getByRole('button', { name: 'Nueva tarjeta' }).click();
  await page.locator('#card-title').fill('Con etiqueta');
  await page.getByTestId('card-drawer').getByRole('button', { name: 'Pagos' }).click();
  await page.locator('#card-type').selectOption({ label: 'Mejora' });
  await page.getByRole('button', { name: 'Crear tarjeta' }).click();
  await expect(cardIn(page, 'Backlog', 'Con etiqueta')).toContainText('Pagos');
  await expect(cardIn(page, 'Backlog', 'Con etiqueta')).toContainText('Mejora');
});

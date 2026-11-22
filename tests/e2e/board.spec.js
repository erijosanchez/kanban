import { test, expect } from '@playwright/test';
import { ADMIN, login, uid, column, cardIn, dragCard } from './fixtures.js';

async function newBoard(page, name) {
  await page.getByRole('button', { name: 'Nuevo tablero' }).first().click();
  await page.locator('#board-name').fill(name);
  const prefix = `T${uid().slice(-4)}`;
  await page.locator('#board-prefix').fill(prefix);
  await page.getByRole('button', { name: 'Crear tablero' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return prefix;
}

async function newCard(page, title, { column: col } = {}) {
  if (col) await column(page, col).getByRole('button', { name: 'Agregar tarjeta' }).click();
  else await page.getByRole('button', { name: 'Nueva tarjeta' }).click();
  await page.locator('#card-title').fill(title);
  await page.getByRole('button', { name: 'Crear tarjeta' }).click();
  await expect(page.getByTestId('card-drawer')).toHaveCount(0);
}

test.beforeEach(async ({ page }) => { await login(page, ADMIN); });

test('suggests a prefix and creates a board with the default columns', async ({ page }) => {
  await page.getByRole('button', { name: 'Nuevo tablero' }).first().click();
  await page.locator('#board-name').fill('Portal del Cliente');
  await expect(page.locator('#board-prefix')).toHaveValue('PC');
  await page.getByRole('button', { name: 'Cancelar' }).click();

  await newBoard(page, `Portal ${uid()}`);
  const names = await page.locator('section.col h2').allTextContents();
  expect(names).toEqual(['Backlog', 'Refinement', 'Selected', 'In Progress', 'Review', 'Done']);
  await expect(column(page, 'In Progress').locator('.wip')).toHaveText('0 / 5');
  await expect(page.getByTestId('live-status')).toHaveText('En vivo');
});

test('creates, edits and deletes a card with all its fields', async ({ page }) => {
  const prefix = await newBoard(page, `Tarjetas ${uid()}`);
  await page.getByRole('button', { name: 'Nueva tarjeta' }).click();
  await page.locator('#card-title').fill('Integración ManyChat');
  await page.locator('#card-type').selectOption({ label: 'Defecto' });
  await page.getByRole('group', { name: 'Prioridad' }).getByRole('button', { name: 'Urgente' }).click();
  await page.locator('#card-assignee').selectOption({ label: ADMIN.name });
  await page.locator('#card-due').fill('2020-01-15');
  await page.locator('#card-description').fill('Conectar el bot con el portal de ventas.');
  await page.getByRole('button', { name: 'Crear tarjeta' }).click();

  const card = cardIn(page, 'Backlog', 'Integración ManyChat');
  await expect(card).toContainText(`${prefix}-1`);
  await expect(card).toContainText('Defecto');
  await expect(card).toContainText('Urgente');
  await expect(card).toContainText('Vencida 15 ene');
  await expect(card.locator('.people .av').nth(1)).toHaveText('ES');

  // Edit: rename and move with the column selector (the mobile-friendly path).
  await card.click();
  await page.locator('#card-title').fill('Integración ManyChat v2');
  await page.locator('#card-column').selectOption({ label: 'Review' });
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(cardIn(page, 'Review', 'Integración ManyChat v2')).toBeVisible();
  await expect(column(page, 'Backlog').locator('.card')).toHaveCount(0);

  // Delete with in-page confirmation.
  await cardIn(page, 'Review', 'ManyChat v2').click();
  await page.getByRole('button', { name: 'Eliminar' }).click();
  await page.getByRole('button', { name: 'Sí, eliminar' }).click();
  await expect(column(page, 'Review').locator('.card')).toHaveCount(0);
});

test('drags cards between columns and the order survives a reload', async ({ page }) => {
  await newBoard(page, `Arrastre ${uid()}`);
  await newCard(page, 'Primera');
  await newCard(page, 'Segunda');
  await dragCard(page, cardIn(page, 'Backlog', 'Segunda'), column(page, 'In Progress'));
  await expect(cardIn(page, 'In Progress', 'Segunda')).toBeVisible();
  await expect(column(page, 'In Progress').locator('.wip')).toHaveText('1 / 5');
  await page.reload();
  await expect(cardIn(page, 'In Progress', 'Segunda')).toBeVisible();
  await expect(cardIn(page, 'Backlog', 'Primera')).toBeVisible();
});

test('filters by type, by my cards and by text', async ({ page }) => {
  await newBoard(page, `Filtros ${uid()}`);
  await newCard(page, 'Pagos en línea');
  await page.getByRole('button', { name: 'Nueva tarjeta' }).click();
  await page.locator('#card-title').fill('Error en medidas');
  await page.locator('#card-type').selectOption({ label: 'Defecto' });
  await page.locator('#card-assignee').selectOption({ label: ADMIN.name });
  await page.locator('#card-requester').selectOption({ label: 'Sin solicitante' });
  await page.getByRole('button', { name: 'Crear tarjeta' }).click();

  const backlog = column(page, 'Backlog').locator('.card');
  await expect(backlog).toHaveCount(2);
  await page.getByRole('button', { name: 'Defecto' }).click();
  await expect(backlog).toHaveCount(1);
  await page.getByRole('button', { name: 'Defecto' }).click();
  await page.locator('#board-search').fill('pagos');
  await expect(backlog).toHaveText([/Pagos en línea/]);
  await page.locator('#board-search').fill('');
  await expect(backlog).toHaveCount(2);
  // The WIP count keeps counting hidden cards.
  await page.getByRole('button', { name: 'Defecto' }).click();
  await expect(column(page, 'Backlog').locator('.wip')).toHaveText('2');
});

test('keyboard: N opens a new card, / focuses search', async ({ page }) => {
  await newBoard(page, `Teclado ${uid()}`);
  await page.keyboard.press('/');
  await expect(page.locator('#board-search')).toBeFocused();
  await page.locator('#board-search').blur();
  await page.keyboard.press('n');
  await expect(page.getByTestId('card-drawer')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('card-drawer')).toHaveCount(0);
});

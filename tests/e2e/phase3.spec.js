import { test, expect, devices } from '@playwright/test';
import { ADMIN, login, uid, column, cardIn, adminApi } from './fixtures.js';

async function boardWith(playwright, titles, extra = {}) {
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: extra.name ?? `Fase 3 ${uid()}`, prefix: `P${uid().slice(-4)}` } })).json();
  const cards = [];
  for (const t of titles) cards.push(await (await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: t, ...(extra.card ?? {}) } })).json());
  return { api, board, cards };
}

test('moves cards with the keyboard and shows the shortcuts', async ({ page, playwright }) => {
  const { api, board } = await boardWith(playwright, ['Primera', 'Segunda']);
  await api.dispose();
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await expect(cardIn(page, 'Backlog', 'Primera')).toBeVisible();

  await page.keyboard.press('ArrowDown');
  await expect(cardIn(page, 'Backlog', 'Primera')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(cardIn(page, 'Backlog', 'Segunda')).toBeFocused();
  await page.keyboard.press('Shift+ArrowUp'); // reorder: Segunda first
  await expect(page.locator('section.col[data-column="Backlog"] .card').first()).toContainText('Segunda');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(cardIn(page, 'Refinement', 'Segunda')).toBeFocused();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(cardIn(page, 'Selected', 'Segunda')).toBeFocused();
  await page.keyboard.press('ArrowLeft'); // focus jumps to the nearest column with cards
  await expect(cardIn(page, 'Backlog', 'Primera')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('card-drawer')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(cardIn(page, 'Selected', 'Segunda')).toBeVisible();
  await page.keyboard.press('?');
  await expect(page.getByTestId('shortcuts')).toContainText('Mover la tarjeta a la columna anterior o siguiente');
});

test('"Mover a…" moves a card without dragging and respects blocked columns', async ({ page, playwright }) => {
  const { api, board } = await boardWith(playwright, ['Sin arrastrar', 'Otra']);
  const review = board.columns.find((c) => c.name === 'Review');
  await api.patch(`/api/columns/${review.id}`, { data: { wipLimit: 1, wipMode: 'block' } });
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Ocupa Review', columnId: review.id } });
  await api.dispose();
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);

  const card = cardIn(page, 'Backlog', 'Sin arrastrar');
  await card.hover();
  await card.getByTestId('move-btn').click();
  const sheet = page.getByTestId('move-sheet');
  await expect(sheet.getByRole('button', { name: /Backlog \(actual\)/ })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: /Review · llena/ })).toBeDisabled();
  await sheet.getByRole('button', { name: /^In Progress/ }).click();
  await expect(cardIn(page, 'In Progress', 'Sin arrastrar')).toBeVisible();
  await expect(page.getByTestId('move-sheet')).toHaveCount(0);
});

test('filters by assignee and label, and remembers them per board', async ({ page, playwright }) => {
  const { api, board } = await boardWith(playwright, []);
  const label = await (await api.post(`/api/boards/${board.board.id}/labels`, { data: { name: 'Pagos', color: '#1E9A5E' } })).json();
  const me = await (await api.get('/api/auth/me')).json();
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Mía con Pagos', assigneeId: me.user.id, labelIds: [label.id] } });
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Mía sin etiqueta', assigneeId: me.user.id } });
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Sin responsable' } });
  await api.dispose();
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  const cards = column(page, 'Backlog').locator('.card');
  await expect(cards).toHaveCount(3);

  await page.locator('#filter-assignee').selectOption({ label: 'Sin asignar' });
  await expect(cards).toHaveText([/Sin responsable/]);
  await page.locator('#filter-assignee').selectOption({ label: ADMIN.name });
  await expect(cards).toHaveCount(2);
  await page.locator('#filter-label').selectOption({ label: 'Pagos' });
  await expect(cards).toHaveText([/Mía con Pagos/]);

  await page.reload();
  await expect(cards).toHaveText([/Mía con Pagos/]);
  await page.getByRole('button', { name: 'Quitar filtros' }).click();
  await expect(cards).toHaveCount(3);
});

test('metrics show throughput, times, the weekly chart and its table', async ({ page, playwright }) => {
  const { api, board } = await boardWith(playwright, ['Terminada 1', 'Terminada 2', 'En curso']);
  const col = (n) => board.columns.find((c) => c.name === n).id;
  const cards = (await (await api.get(`/api/boards/${board.board.id}`)).json()).cards;
  const byTitle = (t) => cards.find((c) => c.title === t).id;
  for (const t of ['Terminada 1', 'Terminada 2']) {
    await api.post(`/api/cards/${byTitle(t)}/move`, { data: { columnId: col('In Progress'), index: 0 } });
    await api.post(`/api/cards/${byTitle(t)}/move`, { data: { columnId: col('Done'), index: 0 } });
  }
  await api.post(`/api/cards/${byTitle('En curso')}/move`, { data: { columnId: col('In Progress'), index: 0 } });
  await api.dispose();

  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await page.getByRole('link', { name: 'Métricas' }).click();
  await expect(page.getByRole('heading', { name: /Métricas ·/ })).toBeVisible();
  const tiles = page.getByTestId('metrics-tiles');
  await expect(tiles.locator('.tile', { hasText: 'Terminadas en 7 días' })).toContainText('2');
  await expect(tiles.locator('.tile', { hasText: 'En trabajo' })).toContainText('1');
  await expect(tiles.locator('.tile', { hasText: 'Lead time (mediana)' })).toContainText('0 d');

  const chart = page.getByTestId('throughput-chart');
  await expect(chart.locator('svg')).toHaveAttribute('aria-label', /2$/);
  await chart.locator('rect.hit').last().hover();
  await expect(chart.locator('.chart-tip')).toContainText('2 tarjetas');
  await page.getByRole('button', { name: 'Ver como tabla' }).click();
  await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible();

  await expect(page.locator('table.wait')).toContainText('In Progress');
  await expect(page.getByText('Terminada 1')).toBeVisible();
});

test('saves a board as a template and creates a new board from it', async ({ page, playwright }) => {
  const { api, board } = await boardWith(playwright, ['No se copia']);
  await api.post(`/api/boards/${board.board.id}/columns`, { data: { name: 'QA', index: 5 } });
  await api.dispose();
  const tplName = `Plantilla ${uid()}`;
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await page.getByRole('button', { name: 'Configurar', exact: true }).click();
  await page.getByTestId('settings').getByRole('tab', { name: 'Tablero' }).click();
  await page.locator('#template-name').fill(tplName);
  await page.getByRole('button', { name: 'Guardar como plantilla' }).click();
  await expect(page.locator('.toast', { hasText: 'guardada' })).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar' }).click();

  await page.goto('/');
  await page.getByRole('button', { name: 'Nuevo tablero' }).first().click();
  await page.locator('#board-name').fill(`Desde plantilla ${uid()}`);
  await page.locator('#board-prefix').fill(`D${uid().slice(-4)}`);
  await page.locator('#board-template').selectOption({ label: `Plantilla: ${tplName}` });
  await expect(page.getByText('Columnas: Backlog, Refinement, Selected, In Progress, Review, QA, Done.')).toBeVisible();
  await page.getByRole('button', { name: 'Crear tablero' }).click();
  await expect(column(page, 'QA')).toBeVisible();
  await expect(page.locator('.card')).toHaveCount(0);
});

test.describe('phone', () => {
  const { defaultBrowserType, ...pixel } = devices['Pixel 7']; // eslint-disable-line no-unused-vars
  test.use(pixel);
  test('column tabs jump between columns and the move button is always there', async ({ page, playwright }) => {
    const { api, board } = await boardWith(playwright, ['En el celular']);
    await api.dispose();
    await login(page, ADMIN);
    await page.goto(`/b/${board.board.id}`);
    const tabs = page.getByTestId('col-tabs');
    await expect(tabs.getByRole('button', { name: /^Backlog/ })).toHaveAttribute('aria-current', 'true');
    await tabs.getByRole('button', { name: /^Review/ }).tap();
    await expect(column(page, 'Review')).toBeInViewport();
    await expect(tabs.getByRole('button', { name: /^Review/ })).toHaveAttribute('aria-current', 'true');

    await tabs.getByRole('button', { name: /^Backlog/ }).tap();
    const card = cardIn(page, 'Backlog', 'En el celular');
    await expect(card.getByTestId('move-btn')).toBeVisible();
    await card.getByTestId('move-btn').tap();
    await page.getByTestId('move-sheet').getByRole('button', { name: /^Done/ }).tap();
    await expect(cardIn(page, 'Done', 'En el celular')).toBeAttached();
  });
});

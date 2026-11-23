import { test, expect } from '@playwright/test';
import { ADMIN, login, uid, column, cardIn, adminApi, createMember } from './fixtures.js';

/** Board shared by the admin (Erick) and a new editor (Carla), both with a page open on it. */
async function twoPeople(browser, playwright) {
  const carla = await createMember(playwright, 'Carla Andrade');
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Fase 2 ${uid()}`, prefix: `F${uid().slice(-4)}` } })).json();
  await api.put(`/api/boards/${board.board.id}/members/${carla.id}`, { data: { role: 'editor' } });
  // Start with an empty bell: earlier tests may have left notifications for the admin.
  await api.post('/api/notifications/read', { data: { all: true } });
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const erick = await ctxA.newPage();
  const carlaPage = await ctxB.newPage();
  await login(erick, ADMIN);
  await login(carlaPage, carla);
  await erick.goto(`/b/${board.board.id}`);
  await carlaPage.goto(`/b/${board.board.id}`);
  await expect(erick.getByTestId('presence')).toContainText('2 en el tablero');
  return { api, board, carla, erick, carlaPage, close: async () => { await ctxA.close(); await ctxB.close(); await api.dispose(); } };
}

test('a comment with an @mention reaches the mentioned person live and opens the card', async ({ browser, playwright }) => {
  const s = await twoPeople(browser, playwright);
  const card = await (await s.api.post(`/api/boards/${s.board.board.id}/cards`, { data: { title: 'Registro de pedidos' } })).json();

  await cardIn(s.carlaPage, 'Backlog', 'Registro de pedidos').click();
  const input = s.carlaPage.locator('#comment-input');
  await input.click();
  await input.pressSequentially('@Eri');
  await expect(s.carlaPage.getByRole('listbox', { name: 'Mencionar a' }).getByRole('option', { name: ADMIN.name })).toBeVisible();
  await input.press('Enter');
  await input.pressSequentially('¿la validación usa la tabla nueva?');
  await s.carlaPage.getByRole('button', { name: 'Comentar' }).click();
  await expect(s.carlaPage.getByTestId('comment')).toContainText('¿la validación usa la tabla nueva?');
  await expect(s.carlaPage.getByTestId('comment').locator('.mention')).toHaveText(`@${ADMIN.name}`);

  // Erick: toast + bell count, live.
  await expect(s.erick.locator('.toast')).toContainText(`Carla Andrade te mencionó en ${card.code}`);
  await expect(s.erick.getByTestId('bell-count')).toHaveText('1');
  // The card shows the comment count on the board.
  await expect(cardIn(s.erick, 'Backlog', 'Registro de pedidos').locator('.cmts')).toHaveText('1');

  // Clicking the notification opens the card with the comment.
  await s.erick.getByTestId('bell').click();
  await s.erick.getByRole('button', { name: new RegExp(`te mencionó en ${card.code}`) }).click();
  await expect(s.erick.getByTestId('card-drawer')).toContainText('¿la validación usa la tabla nueva?');
  await expect(s.erick.getByTestId('bell-count')).toHaveCount(0);
  await s.close();
});

test('checklist and blocking update the card for everyone, and show in the history', async ({ browser, playwright }) => {
  const s = await twoPeople(browser, playwright);
  await s.api.post(`/api/boards/${s.board.board.id}/cards`, { data: { title: 'Plantillas genéricas', assigneeId: s.carla.id } });

  await cardIn(s.erick, 'Backlog', 'Plantillas genéricas').click();
  const checklist = s.erick.getByTestId('checklist');
  await s.erick.locator('#checklist-new').fill('Formulario de pedido');
  await s.erick.locator('#checklist-new').press('Enter');
  await s.erick.locator('#checklist-new').fill('Probar con sede Arequipa');
  await s.erick.locator('#checklist-new').press('Enter');
  await checklist.getByRole('checkbox', { name: 'Formulario de pedido' }).click();
  await expect(checklist).toContainText('Checklist · 1 de 2');
  await expect(cardIn(s.carlaPage, 'Backlog', 'Plantillas genéricas').locator('.chk')).toHaveText('1/2');

  // Block with a reason → Carla (assignee) sees it on the card and gets notified.
  await s.erick.getByRole('button', { name: 'Bloquear', exact: true }).click();
  await s.erick.locator('#block-reason').fill('Falta definir roles');
  await s.erick.getByRole('button', { name: 'Bloquear tarjeta' }).click();
  await expect(s.erick.getByTestId('card-drawer').locator('.blocked-box')).toContainText('Falta definir roles');
  const carlaCard = cardIn(s.carlaPage, 'Backlog', 'Plantillas genéricas');
  await expect(carlaCard).toHaveClass(/blocked/);
  await expect(carlaCard).toContainText('Bloqueada: Falta definir roles');
  await expect(s.carlaPage.locator('.toast', { hasText: 'bloqueó' })).toContainText(`${ADMIN.name} bloqueó`);

  const history = s.erick.getByTestId('timeline');
  await expect(history).toContainText('agregó 2 pasos al checklist');
  await expect(history).toContainText('completó “Formulario de pedido”');
  await expect(history).toContainText('bloqueó la tarjeta');

  await s.erick.getByRole('button', { name: 'Desbloquear' }).click();
  await expect(carlaCard).not.toHaveClass(/blocked/);
  await s.close();
});

test('the history shows moves and field changes made by others, live', async ({ browser, playwright }) => {
  const s = await twoPeople(browser, playwright);
  const card = await (await s.api.post(`/api/boards/${s.board.board.id}/cards`, { data: { title: 'Trazabilidad' } })).json();
  await cardIn(s.erick, 'Backlog', 'Trazabilidad').click();
  const inProgress = s.board.columns.find((c) => c.name === 'In Progress');
  // Carla changes things through the API while Erick has the card open.
  const carlaApi = await playwright.request.newContext({ baseURL: 'http://localhost:3999' });
  await carlaApi.post('/api/auth/login', { data: { email: s.carla.email, password: s.carla.password } });
  await carlaApi.patch(`/api/cards/${card.id}`, { data: { priority: 'urgent' } });
  await carlaApi.post(`/api/cards/${card.id}/move`, { data: { columnId: inProgress.id, index: 0 } });
  const timeline = s.erick.getByTestId('timeline');
  await expect(timeline).toContainText('Carla Andrade cambió la prioridad a Urgente');
  await expect(timeline).toContainText('Carla Andrade movió de Backlog a In Progress');
  await carlaApi.dispose();
  await s.close();
});

test('shows days in the column, overdue cards and the "Atrasadas" filter', async ({ page, playwright }) => {
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Tiempos ${uid()}`, prefix: `S${uid().slice(-4)}` } })).json();
  const col = (n) => board.columns.find((c) => c.name === n).id;
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Al día', columnId: col('In Progress') } });
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Vencida', columnId: col('Selected'), dueDate: '2020-01-10' } });
  await api.dispose();

  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  const ok = cardIn(page, 'In Progress', 'Al día');
  await expect(ok.getByTestId('age')).toHaveText('0 d');
  await expect(ok.getByTestId('age')).toHaveClass(/ok/);
  await expect(cardIn(page, 'Selected', 'Vencida').getByTestId('age')).toHaveCount(0); // Selected has no expected time
  await expect(page.getByTestId('late-filter')).toHaveText('Atrasadas 1');

  await page.getByTestId('late-filter').click();
  await expect(page.locator('.card')).toHaveCount(1);
  await expect(page.locator('.card')).toContainText('Vencida');
  await page.getByTestId('late-filter').click();
  await expect(page.locator('.card')).toHaveCount(2);

  await ok.click();
  await expect(page.getByTestId('timing')).toContainText('0 de 5 días hábiles');
});

test('owners set priority percentages, working days and holidays', async ({ page, playwright }) => {
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Calendario ${uid()}`, prefix: `K${uid().slice(-4)}` } })).json();
  await api.dispose();
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await page.getByRole('button', { name: 'Configurar', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('tab', { name: 'Tiempos' }).click();
  await settings.getByLabel('Porcentaje Urgente').fill('40');
  await settings.getByRole('button', { name: 'Sáb' }).click();
  await settings.locator('#holiday-date').fill('2026-12-25');
  await settings.locator('#holiday-name').fill('Navidad');
  await settings.getByRole('button', { name: 'Agregar feriado' }).click();
  await settings.getByRole('button', { name: 'Guardar tiempos' }).click();
  await expect(page.locator('.toast')).toContainText('Tiempos guardados');

  await page.reload();
  await page.getByRole('button', { name: 'Configurar', exact: true }).click();
  await settings.getByRole('tab', { name: 'Tiempos' }).click();
  await expect(settings.getByLabel('Porcentaje Urgente')).toHaveValue('40');
  await expect(settings.getByRole('button', { name: 'Sáb' })).toHaveAttribute('aria-pressed', 'true');
  await expect(settings).toContainText('2026-12-25');
  await expect(settings).toContainText('Navidad');
});

test('toasts never cover the drawer buttons', async ({ page, playwright }) => {
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Avisos ${uid()}`, prefix: `A${uid().slice(-4)}` } })).json();
  await api.dispose();
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await page.getByRole('button', { name: 'Nueva tarjeta' }).click();
  await page.locator('#card-title').fill('Primera');
  await page.getByRole('button', { name: 'Crear tarjeta' }).click();
  await cardIn(page, 'Backlog', 'Primera').click();
  await expect(page.locator('.toast')).toBeVisible();
  const toast = await page.locator('.toast').boundingBox();
  const save = await page.getByRole('button', { name: 'Guardar' }).boundingBox();
  const overlap = toast.x < save.x + save.width && save.x < toast.x + toast.width && toast.y < save.y + save.height && save.y < toast.y + toast.height;
  expect(overlap).toBe(false);
});

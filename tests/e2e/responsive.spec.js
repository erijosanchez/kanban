import { test, expect, devices } from '@playwright/test';
import { ADMIN, login, uid, adminApi, column, cardIn } from './fixtures.js';

test.use({ ...devices['Pixel 7'] });

test('works on a phone: no sideways page scroll, columns swipe, move via the card form', async ({ page, playwright }) => {
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Móvil ${uid()}`, prefix: `M${uid().slice(-4)}` } })).json();
  await api.post(`/api/boards/${board.board.id}/cards`, { data: { title: 'Desde el celular' } });
  await api.dispose();

  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await expect(cardIn(page, 'Backlog', 'Desde el celular')).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const colWidth = await column(page, 'Backlog').evaluate((el) => el.getBoundingClientRect().width);
  const vw = await page.evaluate(() => window.innerWidth);
  expect(colWidth).toBeGreaterThan(vw * 0.7);

  await cardIn(page, 'Backlog', 'Desde el celular').tap();
  await page.locator('#card-column').selectOption({ label: 'In Progress' });
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(cardIn(page, 'In Progress', 'Desde el celular')).toBeAttached();
});

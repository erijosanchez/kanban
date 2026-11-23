import { test, expect } from '@playwright/test';
import { ADMIN, login, uid, cardIn, adminApi, createMember } from './fixtures.js';

/** A real PNG (a screenshot of the page itself), as Playwright file payload. */
async function png(page, name) {
  return { name, mimeType: 'image/png', buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 320, height: 200 } }) };
}

async function boardWithCard(playwright, title, extraMember) {
  const api = await adminApi(playwright);
  const board = await (await api.post('/api/boards', { data: { name: `Imágenes ${uid()}`, prefix: `I${uid().slice(-4)}` } })).json();
  if (extraMember) await api.put(`/api/boards/${board.board.id}/members/${extraMember.id}`, { data: { role: 'editor' } });
  const card = await (await api.post(`/api/boards/${board.board.id}/cards`, { data: { title } })).json();
  await api.dispose();
  return { board, card };
}

test('attach images to a comment; others see them live and open them in the viewer', async ({ browser, playwright }) => {
  const carla = await createMember(playwright, 'Carla Andrade');
  const { board, card } = await boardWithCard(playwright, 'Validación de monturas', carla);
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const erick = await ctxA.newPage();
  const carlaPage = await ctxB.newPage();
  await login(erick, ADMIN);
  await login(carlaPage, carla);
  await erick.goto(`/b/${board.board.id}`);
  await carlaPage.goto(`/b/${board.board.id}`);
  await cardIn(erick, 'Backlog', 'Validación de monturas').click();
  await cardIn(carlaPage, 'Backlog', 'Validación de monturas').click();

  // Carla attaches two screenshots and sends them without text.
  await carlaPage.getByTestId('image-input').setInputFiles([await png(carlaPage, 'error-1.png'), await png(carlaPage, 'error-2.png')]);
  const pending = carlaPage.getByTestId('attachment');
  await expect(pending).toHaveCount(2);
  await expect(carlaPage.locator('.att .bar')).toHaveCount(0); // both finished uploading
  await carlaPage.getByRole('button', { name: 'Comentar' }).click();
  await expect(pending).toHaveCount(0);

  // Erick sees the comment with both images, live, and they really load.
  const comment = erick.getByTestId('comment').filter({ has: erick.locator('.cm-img') });
  await expect(comment.locator('.cm-img')).toHaveCount(2);
  await expect.poll(() => comment.locator('.cm-img img').first().evaluate((img) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
  await expect(cardIn(erick, 'Backlog', 'Validación de monturas').locator('.cmts')).toHaveText('1');

  // Viewer: counter, arrows, Escape closes only the viewer.
  await comment.locator('.cm-img').first().click();
  const viewer = erick.getByTestId('lightbox');
  await expect(viewer).toContainText(`${card.code} · comentario de Carla Andrade`);
  await expect(erick.getByTestId('lb-count')).toHaveText('1 / 2');
  await erick.keyboard.press('ArrowRight');
  await expect(erick.getByTestId('lb-count')).toHaveText('2 / 2');
  await expect(viewer.getByRole('link', { name: 'Descargar' })).toHaveAttribute('href', /\/api\/files\/\d+\?download=1$/);
  await erick.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(erick.getByTestId('card-drawer')).toBeVisible();

  await ctxA.close();
  await ctxB.close();
});

test('drop an image on the composer, remove one before sending, and a single image shows larger', async ({ page, playwright }) => {
  const { board } = await boardWithCard(playwright, 'Captura única');
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await cardIn(page, 'Backlog', 'Captura única').click();
  const composer = page.getByTestId('composer');

  const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 200, height: 120 } });
  const dt = await page.evaluateHandle((bytes) => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(bytes)], 'pantalla.png', { type: 'image/png' }));
    d.items.add(new File(['hola'], 'notas.txt', { type: 'text/plain' }));
    return d;
  }, [...shot]);
  await composer.dispatchEvent('dragenter', { dataTransfer: dt });
  await expect(composer).toHaveClass(/dragover/);
  await composer.dispatchEvent('drop', { dataTransfer: dt });
  await expect(composer).not.toHaveClass(/dragover/);
  await expect(page.locator('.toast', { hasText: 'Solo se aceptan imágenes' })).toBeVisible();
  await expect(page.getByTestId('attachment')).toHaveCount(1);

  await page.getByTestId('image-input').setInputFiles(await png(page, 'sobra.png'));
  await expect(page.getByTestId('attachment')).toHaveCount(2);
  await page.getByRole('button', { name: 'Quitar sobra.png' }).click();
  await expect(page.getByTestId('attachment')).toHaveCount(1);
  await expect(page.locator('.att .bar')).toHaveCount(0);

  await page.locator('#comment-input').fill('Así se ve en Arequipa');
  await page.getByRole('button', { name: 'Comentar' }).click();
  const single = page.locator('.cm-images.single');
  await expect(single.locator('.cm-file')).toContainText(/pantalla\.png · \d+ KB/);
  await expect(page.getByTestId('comment').filter({ has: single })).toContainText('Así se ve en Arequipa');
});

test('after 30 minutes without activity: warning, keep working, then sign-out and back to the same page', async ({ page, playwright }) => {
  const { board } = await boardWithCard(playwright, 'Inactividad');
  await page.clock.install();
  await login(page, ADMIN);
  await page.goto(`/b/${board.board.id}`);
  await expect(cardIn(page, 'Backlog', 'Inactividad')).toBeVisible();

  await page.clock.fastForward('28:10');
  const warning = page.getByTestId('idle-warning');
  await expect(warning).toContainText(/Tu sesión se cerrará en 1:[45]\d por inactividad/);
  await warning.getByRole('button', { name: 'Seguir conectado' }).click();
  await expect(warning).toHaveCount(0);

  await page.clock.fastForward('29:00');
  await expect(page.getByTestId('idle-warning')).toBeVisible();
  await page.clock.fastForward('01:30');
  await expect(page.getByTestId('idle-notice')).toContainText('Tu sesión se cerró tras 30 minutos sin actividad');
  await expect(page).toHaveURL(/\/login$/);
  // The server session is gone too.
  expect((await page.request.get('/api/auth/me')).status()).toBe(401);

  await page.locator('#login-email').fill(ADMIN.email);
  await page.locator('#login-password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(new RegExp(`/b/${board.board.id}$`));
  await expect(cardIn(page, 'Backlog', 'Inactividad')).toBeVisible();
});

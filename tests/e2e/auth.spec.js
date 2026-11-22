import { test, expect } from '@playwright/test';
import { ADMIN, login, uid } from './fixtures.js';

test('shows a clear error for a wrong password, then logs in and out', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.locator('#login-email').fill(ADMIN.email);
  await page.locator('#login-password').fill('incorrecta');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('alert')).toHaveText('Correo o contraseña incorrectos.');

  await login(page, ADMIN);
  await page.getByRole('button', { name: 'Menú de usuario' }).click();
  await page.getByRole('menuitem', { name: 'Cerrar sesión' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
});

test('an admin invites a teammate who creates their account from the link', async ({ page, browser }) => {
  await login(page, ADMIN);
  await page.getByRole('link', { name: 'Usuarios' }).click();
  const email = `nuevo.${uid().toLowerCase()}@pista.test`;
  await page.locator('#invite-email').fill(email);
  await page.getByRole('button', { name: 'Crear invitación' }).click();
  const url = await page.getByTestId('invite-url').textContent();
  expect(url).toContain('/invite/');
  await expect(page.getByRole('cell', { name: email })).toBeVisible();

  const ctx = await browser.newContext();
  const guest = await ctx.newPage();
  await guest.goto(url);
  await expect(guest.getByText(`Crea tu cuenta para ${email}`)).toBeVisible();
  await guest.locator('#invite-name').fill('Sara Mendoza');
  await guest.locator('#invite-password').fill('clave-segura-3');
  await guest.getByRole('button', { name: 'Crear mi cuenta' }).click();
  await expect(guest.getByRole('heading', { name: 'Tableros', exact: true })).toBeVisible();
  await expect(guest.getByText('Aún no tienes tableros')).toBeVisible();
  // Members don't see user management.
  await expect(guest.getByRole('link', { name: 'Usuarios' })).toHaveCount(0);
  await ctx.close();

  // The link cannot be reused.
  const ctx2 = await browser.newContext();
  const again = await ctx2.newPage();
  await again.goto(url);
  await expect(again.getByRole('alert')).toContainText('La invitación no existe o ya venció');
  await ctx2.close();
});

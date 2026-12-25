import { expect, type Page } from '@playwright/test';

export async function signIn(
  page: Page,
  destination = '/',
  email = 'owner@erp.example',
  password = process.env.ERP_E2E_PASSWORD,
) {
  if (!password) throw new Error('Missing Playwright seed password');
  await page.goto(destination);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('banner', { name: 'Workspace context' })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === destination);
}

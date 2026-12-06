import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

test('dashboard controls share a height and the date menu supports keyboard selection', async ({ page }) => {
  await signIn(page, '/dashboard');
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  const date = page.getByRole('combobox', { name: 'Date', exact: true });
  await expect(date).toBeVisible();
  const height = await refresh.evaluate((button) => getComputedStyle(button).height);
  for (const control of [
    date,
    page.getByRole('combobox', { name: 'Organization', exact: true }),
    page.getByRole('combobox', { name: 'Branch', exact: true }),
    page.getByRole('button', { name: '7 days', exact: true }),
    page.getByRole('button', { name: 'Invoices', exact: true }),
  ]) {
    await expect(control).toHaveCSS('height', height);
  }

  await page.getByRole('button', { name: '7 days', exact: true }).click();
  await date.focus();
  await page.keyboard.press('Enter');
  const options = page.getByRole('listbox').getByRole('option');
  await expect(options).toHaveCount(7);
  const firstDate = await options.first().innerText();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(date).toHaveText(firstDate);
  await expect(date).toBeFocused();
  await expect(date).toHaveCSS('outline-style', 'none');
});

test('financial position and alerts align on desktop and stack on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, '/dashboard');
  const balances = page.getByRole('region', { name: 'Financial position', exact: true });
  const alerts = page.getByRole('region', { name: 'Alerts', exact: true });
  await expect(balances).toBeVisible();
  const desktop = await balances.boundingBox();
  const adjacent = await alerts.boundingBox();
  expect(adjacent!.y).toBe(desktop!.y);
  expect(adjacent!.height).toBe(desktop!.height);
  expect(Math.abs(adjacent!.width - desktop!.width)).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await balances.boundingBox();
  const stacked = await alerts.boundingBox();
  expect(stacked!.x).toBe(mobile!.x);
  expect(stacked!.y).toBeGreaterThanOrEqual(mobile!.y + mobile!.height);
});

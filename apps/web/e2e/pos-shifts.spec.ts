import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { chooseOption } from './choose-option.ts';

test('open a register shift and close with an exact cash count', async ({ page }) => {
  await signIn(page, '/pos-shifts');
  const register = page.getByLabel('Register', { exact: true });
  await expect(register.locator('option').nth(1)).toBeAttached();
  await chooseOption(register, { index: 1 });
  await page.getByLabel('Existing cash in drawer').fill('100.00');
  await page.getByRole('button', { name: 'Open shift', exact: true }).click();
  await expect(page.getByText(/ — OPEN$/, { exact: false })).toBeVisible();
  await page.getByLabel('Counted drawer cash').fill('100.00');
  await page.getByRole('button', { name: 'Confirm and close shift' }).click();
  await expect(page.getByText(/ — CLOSED$/, { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm and close shift' })).toHaveCount(0);
});

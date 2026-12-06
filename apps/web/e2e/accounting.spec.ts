import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';
import { chooseOption } from './choose-option.ts';

test('sign in to a journal, post it, reconcile the trial balance, then reverse it', async ({
  page,
}) => {
  await signIn(page, '/accounting/journals/new');
  const businessDate = await page.getByLabel('Business date').inputValue();
  await page.getByLabel('Description', { exact: true }).fill('Manual cash contribution');
  await chooseOption(page.getByLabel('Line 1 account'), { label: '1000 · Cash on hand' });
  await page.getByLabel('Line 1 debit').fill('123.45');
  await chooseOption(page.getByLabel('Line 2 account'), { label: '3000 · Capital' });
  await page.getByLabel('Line 2 credit').fill('123.45');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('heading', { name: 'Draft journal' })).toBeVisible();
  const journalUrl = page.url();
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reverse', exact: true })).toBeVisible();
  await page.getByLabel('Branch', { exact: true }).click();
  await page.getByRole('option', { name: 'MAIN · Main branch', exact: true }).click();
  await expect(page.getByText('Could not load the journal entry')).toBeVisible();
  await page.getByLabel('Branch', { exact: true }).click();
  await page.getByRole('option', { name: 'All branches', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reverse', exact: true })).toBeVisible();

  const report = `/reports/trial-balance?fromDate=${businessDate}&toDate=${businessDate}`;
  await page.goto(report);
  const totals = page.getByTestId('tb-totals').getByRole('cell');
  await expect(totals).toHaveText([
    'Totals (PKR)',
    '0.00',
    '0.00',
    '123.45',
    '123.45',
    '123.45',
    '123.45',
  ]);

  await page.goto(journalUrl);
  await page.getByRole('button', { name: 'Reverse', exact: true }).click();
  await page.getByLabel('Reason').fill('Reverse test contribution');
  await page.getByRole('button', { name: 'Post reversal' }).click();
  await expect(page.getByRole('button', { name: 'View original entry' })).toBeVisible();
  await page.goto(report);
  await expect(totals).toHaveText([
    'Totals (PKR)',
    '0.00',
    '0.00',
    '246.90',
    '246.90',
    '0.00',
    '0.00',
  ]);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.goto(journalUrl);
  await expect(page.getByLabel('Email')).toBeVisible();
});

import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

test('preview, save and restore tenant branding across routes, reloads and sign-out', async ({
  page,
}) => {
  await signIn(page, '/organization');
  await page.getByRole('link', { name: 'Open branding' }).click();
  const root = page.locator('html');
  const icon = page.locator('link[rel="icon"]');
  const save = page.getByRole('button', { name: 'Save branding' });
  await expect(page.getByRole('radio', { name: 'Opervia Classic' })).toBeChecked();
  const heading = page.getByRole('heading', { name: 'Branding', exact: true });
  const classicFont = await heading.evaluate((el) => getComputedStyle(el).fontFamily);
  const woodland = page.locator('.workspace-style-preview[data-workspace-style="woodland"]');
  await expect(woodland).toHaveCSS('font-family', /Source Sans 3/);
  await expect(woodland.locator('[data-preview-title]')).toHaveCSS('font-family', /Georgia/);
  const maritime = page.locator('.workspace-style-preview[data-workspace-style="maritime"]');
  await expect(maritime).toHaveCSS('font-family', /Barlow Semi Condensed/);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(
    await page.evaluate(() =>
      Array.from(document.fonts)
        .filter((face) => face.status === 'loaded')
        .map((face) => face.family.replaceAll('"', '')),
    ),
  ).toEqual(expect.arrayContaining(['Barlow Semi Condensed', 'Source Sans 3 Variable']));
  await page.screenshot({ path: test.info().outputPath('branding-desktop.png') });
  await page.getByRole('radio', { name: 'Woodland' }).check();
  await expect(root).toHaveAttribute('data-workspace-style', 'classic');
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(save).toBeDisabled();
  await page
    .getByLabel('Upload logo')
    .setInputFiles(fileURLToPath(new URL('../public/brand/opervia-icon.png', import.meta.url)));
  await page.getByRole('radio', { name: 'Maritime' }).check();
  await save.click();
  await expect(root).toHaveAttribute('data-workspace-style', 'maritime');
  await expect(heading).toHaveCSS('font-family', /Barlow Semi Condensed/);
  await expect(save).toHaveCSS('font-family', /Barlow Semi Condensed/);
  await expect(heading).toHaveCSS('font-weight', '700');
  await expect(icon).toHaveAttribute('href', /^data:image\/png;base64,/);
  await expect(page.locator('aside')).toHaveCSS('background-color', 'rgb(21, 46, 70)');
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Maritime' })).toBeChecked();
  await expect(page.locator('aside img')).toHaveAttribute('src', /^data:image\/png;base64,/);
  await page.getByRole('link', { name: 'Organization settings' }).click();
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(root).toHaveClass(/dark/);
  await expect(page.locator('aside')).toHaveCSS('background-color', 'rgb(14, 32, 47)');
  await expect(root).toHaveAttribute('data-workspace-style', 'maritime');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(icon).toHaveAttribute('href', '/brand/opervia-icon.png');
  await expect(root).not.toHaveAttribute('data-workspace-style', 'maritime');
  await signIn(page, '/organization/branding');
  await expect(root).toHaveAttribute('data-workspace-style', 'maritime');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('radio', { name: 'Woodland' }).check();
  await save.click();
  await expect(root).toHaveAttribute('data-workspace-style', 'woodland');
  await expect(heading).toHaveCSS('font-family', /Georgia/);
  await expect(save).toHaveCSS('font-family', /Source Sans 3/);
  await page.getByRole('button', { name: 'Use default logo' }).click();
  await page.getByRole('radio', { name: 'Opervia Classic' }).check();
  await save.click();
  await expect(icon).toHaveAttribute('href', '/brand/opervia-icon.png');
  await expect(root).toHaveAttribute('data-workspace-style', 'classic');
  await expect(heading).toHaveCSS('font-family', classicFont);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

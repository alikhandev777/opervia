import { expect, test } from '@playwright/test';
import { signIn } from './sign-in.ts';

test('sidebar folders are keyboard accessible and follow the active route', async ({ page }) => {
  await signIn(page, '/organization/locations');
  const nav = page.getByRole('navigation', { name: 'Main', exact: true });
  const organization = nav.getByRole('button', { name: 'Organization', exact: true });
  const catalog = nav.getByRole('button', { name: 'Catalog', exact: true });
  const locations = nav.getByRole('link', { name: 'Locations', exact: true });
  const settings = nav.getByRole('link', { name: 'Settings', exact: true });

  await expect(organization).toHaveAttribute('aria-expanded', 'true');
  await expect(locations).toHaveAttribute('aria-current', 'page');
  await expect(settings).not.toHaveAttribute('aria-current', 'page');
  await expect(catalog).toHaveAttribute('aria-expanded', 'false');
  await catalog.focus();
  await page.keyboard.press('Enter');
  await expect(catalog).toHaveAttribute('aria-expanded', 'true');
  await expect(organization).toHaveAttribute('aria-expanded', 'false');
  await expect(locations).toHaveCount(0);
  await nav.getByRole('link', { name: 'Products', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/catalog/products');
  await expect(catalog).toHaveAttribute('aria-expanded', 'true');
  await expect(nav.getByRole('link', { name: 'Products', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await catalog.click();
  await expect(catalog).toHaveAttribute('aria-expanded', 'false');
  await page.goBack();
  await expect(organization).toHaveAttribute('aria-expanded', 'true');
  await expect(locations).toHaveAttribute('aria-current', 'page');
});

test('light sidebar matches the primary action and dark sidebar keeps its palette', async ({ page }) => {
  await signIn(page, '/parties/customers');
  const sidebar = page.locator('#app-navigation');
  const active = sidebar.getByRole('link', { name: 'Customers', exact: true });
  const newCustomer = page.getByRole('button', { name: 'New customer', exact: true });
  await expect(newCustomer).toBeVisible();
  await page.mouse.move(0, 0);

  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((mode) => {
      document.documentElement.classList.toggle('dark', mode === 'dark');
    }, theme);
    if (theme === 'light') {
      const primaryColor = await newCustomer.evaluate((button) => getComputedStyle(button).backgroundColor);
      await expect(sidebar).toHaveCSS('background-color', primaryColor);
      await expect(sidebar).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(active).toHaveCSS('background-color', 'rgb(0, 69, 77)');
    } else {
      await expect(sidebar).toHaveCSS('background-color', 'rgb(23, 43, 36)');
      await expect(sidebar).toHaveCSS('color', 'rgb(231, 245, 235)');
      await expect(active).toHaveCSS('background-color', 'rgb(41, 117, 83)');
    }
    await expect(sidebar).toHaveCSS('color-scheme', 'dark');
    await expect(active).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(sidebar.getByRole('img', { name: 'Opervia' })).toHaveAttribute(
      'src',
      '/brand/opervia-dark.png',
    );
    await expect(page.locator('html')).toHaveCSS('color-scheme', theme);
  }
});

test('workspace context stays available outside the sidebar', async ({ page }) => {
  await signIn(page, '/organization/locations');
  const sidebar = page.locator('#app-navigation');
  const header = page.getByRole('banner', { name: 'Workspace context' });
  const organization = header.getByLabel('Organization', { exact: true });
  const branch = header.getByLabel('Branch', { exact: true });

  await expect(organization).toBeVisible();
  await expect(branch).toBeVisible();
  await expect(sidebar.getByRole('combobox')).toHaveCount(0);
  await page.getByRole('button', { name: 'Close sidebar' }).click();
  await expect(sidebar).toHaveCount(0);
  await expect(organization).toBeVisible();
  await expect(branch).toBeVisible();
  const originalBranch = await branch.innerText();
  await branch.focus();
  await expect(branch).toBeFocused();
  await expect(branch).toHaveCSS('outline-style', 'none');
  const primary = await branch.evaluate((el) => getComputedStyle(el).getPropertyValue('--primary').trim());
  await expect(branch).toHaveCSS('border-top-color', primary);
  await page.keyboard.press('ArrowDown');
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  await list.getByRole('option', { name: 'MAIN · Main branch', exact: true }).click();
  await expect(branch).toHaveText('MAIN · Main branch');
  await branch.click();
  await list.getByRole('option', { name: originalBranch.trim(), exact: true }).click();
  await expect(branch).toHaveText(originalBranch.trim());
  await page.getByRole('button', { name: 'Open sidebar' }).click();
  await expect(sidebar).toBeVisible();
  await expect(header.getByRole('combobox')).toHaveCount(2);
});

import type { Locator } from '@playwright/test';

type Choice = string | { label?: string; value?: string; index?: number };

/**
 * Picks an option in a NativeSelect/SelectMenu. Short lists render a native `<select>`; lists
 * with more than five options render the searchable drop-down (button + listbox).
 */
export async function chooseOption(field: Locator, choice: Choice) {
  if ((await field.evaluate((el) => el.tagName)) === 'SELECT') {
    await field.selectOption(choice);
    return;
  }
  await field.click();
  const list = field.page().getByRole('listbox');
  const options = list.getByRole('option');
  if (typeof choice === 'string') {
    const byValue = list.locator(`[role="option"][data-value="${choice}"]`);
    await ((await byValue.count()) ? byValue : list.getByRole('option', { name: choice, exact: true })).click();
  } else if (choice.value !== undefined) {
    await list.locator(`[role="option"][data-value="${choice.value}"]`).click();
  } else if (choice.label !== undefined) {
    await list.getByRole('option', { name: choice.label, exact: true }).click();
  } else {
    await options.nth(choice.index ?? 0).click();
  }
}

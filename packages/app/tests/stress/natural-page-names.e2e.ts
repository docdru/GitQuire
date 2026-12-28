import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './_helpers';

test('a new page keeps its typed name, shows what is saved, and refuses a look-alike', async ({
  page,
  workerServer,
}) => {
  const { contentDir } = workerServer;
  const configDir = join(contentDir, '.gitquire');
  const configPath = join(configDir, 'config.yml');
  mkdirSync(configDir, { recursive: true });
  const config = existsSync(configPath) ? readFileSync(configPath, 'utf-8') : '';
  writeFileSync(configPath, `${config}\nnaming:\n  style: natural\n`);

  await page.route('**/api/gitquire/naming', (route) =>
    route.fulfill({ json: { rule: 'natural' } }),
  );

  try {
    await page.goto('/');
    const sidebar = page.locator('[data-slot="sidebar-container"]');
    await expect(sidebar.getByRole('treeitem').first()).toBeVisible();

    const newFile = page.getByRole('button', { name: 'New file', exact: true });
    const renameInput = page.getByRole('textbox', { name: /rename Untitled/i });
    await newFile.click();
    await renameInput.fill('Q1: Plan?.md');
    const hint = page.getByTestId('tree-rename-hint');
    await expect(hint).toHaveText('Saved as Q1 - Plan.md');
    await renameInput.press('Enter');
    await expect(hint).toHaveCount(0);
    await expect(
      sidebar.getByRole('treeitem', { name: 'Q1 - Plan.md', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.ProseMirror h1').first()).toHaveText('Q1: Plan?');
    await expect(page).toHaveURL(/#\/Q1%20-%20Plan$/);

    await newFile.click();
    await renameInput.fill('q1 - plan.md');
    await renameInput.press('Enter');
    const toast = page.locator('[data-sonner-toast]', { hasText: 'too alike to keep both' });
    await expect(toast).toBeVisible();
    await toast.getByRole('button', { name: 'Open page' }).click();
    await expect(page).toHaveURL(/#\/Q1%20-%20Plan$/);
  } finally {
    writeFileSync(configPath, config);
  }
});

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test, waitForActiveProviderSynced } from './_helpers';

const pageText = '.ProseMirror:not(.composer-prosemirror)';

function sidebarItem(page: Page, name: string) {
  return page
    .locator('[data-slot="sidebar-container"]')
    .getByRole('treeitem', { name, exact: true });
}

async function openPage(page: Page, docName: string): Promise<void> {
  await page.goto(`/#/${encodeURIComponent(docName)}`);
  await waitForActiveProviderSynced(page);
  await expect(page.locator(pageText).first()).toBeVisible();
}

test.describe('page names that follow the title', () => {
  test.beforeEach(async ({ page, workerServer }) => {
    const configDir = join(workerServer.contentDir, '.gitquire');
    const configPath = join(configDir, 'config.yml');
    mkdirSync(configDir, { recursive: true });
    const config = existsSync(configPath) ? readFileSync(configPath, 'utf-8') : '';
    if (!config.includes('naming:')) {
      writeFileSync(configPath, `${config}\nnaming:\n  style: natural\n`);
    }
    await page.route('**/api/gitquire/naming', (route) =>
      route.fulfill({ json: { rule: 'natural' } }),
    );
  });

  test('a new page keeps its typed name, shows what is saved, and refuses a look-alike', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(sidebarItem(page, 'test-doc.md')).toBeVisible();

    const newFile = page.getByRole('button', { name: 'New file', exact: true });
    const renameInput = page.getByRole('textbox', { name: /rename Untitled/i });
    await newFile.click();
    await renameInput.fill('Q1: Plan?.md');
    const hint = page.getByTestId('tree-rename-hint');
    await expect(hint).toHaveText('Saved as Q1 - Plan.md');
    await renameInput.press('Enter');
    await expect(hint).toHaveCount(0);
    await expect(sidebarItem(page, 'Q1 - Plan.md')).toBeVisible();
    await expect(page.locator('.ProseMirror h1').first()).toHaveText('Q1: Plan?');
    await expect(page).toHaveURL(/#\/Q1%20-%20Plan$/);

    await newFile.click();
    await renameInput.fill('q1 - plan.md');
    await renameInput.press('Enter');
    const toast = page.locator('[data-sonner-toast]', { hasText: 'too alike to keep both' });
    await expect(toast).toBeVisible();
    await toast.getByRole('button', { name: 'Open page' }).click();
    await expect(page).toHaveURL(/#\/Q1%20-%20Plan$/);
  });

  test('editing the title renames the file, typing goes on, and Undo brings both back', async ({
    page,
    api,
    workerServer,
  }) => {
    const { contentDir } = workerServer;
    await api.createPage('meeting-notes.md');
    await api.replaceDoc('meeting-notes', '# Meeting notes\n\nFirst line\n');
    await openPage(page, 'meeting-notes');

    const heading = page.locator('.ProseMirror h1').first();
    await heading.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' 2027');
    await page.locator('.ProseMirror p', { hasText: 'First line' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' goes on');

    await expect(sidebarItem(page, 'Meeting notes 2027.md')).toBeVisible();
    await expect(page).toHaveURL(/#\/Meeting%20notes%202027$/);
    await waitForActiveProviderSynced(page);
    await expect(page.locator(pageText).first()).toBeFocused();
    await page.keyboard.type(' and on');
    await expect(page.locator(pageText).first()).toContainText('First line goes on and on');
    expect(existsSync(join(contentDir, 'meeting-notes.md'))).toBe(false);

    const toast = page.locator('[data-sonner-toast]', { hasText: 'Renamed to' });
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(sidebarItem(page, 'meeting-notes.md')).toBeVisible();
    await expect(heading).toHaveText('Meeting notes');
    await expect(page.locator(pageText).first()).toContainText('First line goes on and on');
  });

  test('an old address opens the renamed page', async ({ page, api }) => {
    await api.createPage('old-name.md');
    await api.replaceDoc('old-name', '# Old name\n\nKept text\n');
    await openPage(page, 'old-name');
    await page.locator('.ProseMirror h1').first().click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.type('Entirely different');
    await page.locator('.ProseMirror p', { hasText: 'Kept text' }).click();
    await expect(page).toHaveURL(/#\/Entirely%20different$/);

    const other = await page.context().newPage();
    await other.goto('/#/old-name');
    await expect(other).toHaveURL(/#\/Entirely%20different$/);
    await expect(other.locator(pageText).first()).toContainText('Kept text');
    await other.close();
  });

  test('an admin renames existing pages to match their titles', async ({
    page,
    api,
    workerServer,
  }) => {
    const { contentDir } = workerServer;
    await page.route('**/api/gitquire/drafts', (route) =>
      route.fulfill({
        json: {
          enabled: true,
          me: 'alice',
          viewing: null,
          drafts: [{ slug: 'spring', title: 'Spring plan', status: 'review' }],
        },
      }),
    );
    for (const [name, content] of [
      ['plan-b', '# Project Plan\n\nKept text\n'],
      ['keep-me', '# Keep Me Here\n\nSee [[plan-b]]\n'],
    ] as const) {
      await api.createPage(`${name}.md`);
      await api.replaceDoc(name, content);
    }
    await expect
      .poll(() => readFileSync(join(contentDir, 'keep-me.md'), 'utf-8'))
      .toContain('Keep Me Here');

    await page.goto('/#settings/project-preferences');
    await page.getByTestId('settings-rename-pages').click();
    const dialog = page.getByTestId('rename-pages-dialog');
    await expect(dialog.getByTestId('rename-pages-drafts')).toContainText('Spring plan');
    await dialog.getByRole('checkbox', { name: /selected/ }).uncheck();
    await dialog.getByRole('checkbox', { name: /Project Plan\.md/ }).check();
    await dialog.getByRole('button', { name: 'Rename 1 page' }).click();
    await expect(dialog).toHaveCount(0);
    expect(existsSync(join(contentDir, 'plan-b.md'))).toBe(false);
    expect(readFileSync(join(contentDir, 'Project Plan.md'), 'utf-8')).toContain('Kept text');
    expect(readFileSync(join(contentDir, 'keep-me.md'), 'utf-8')).toContain('[[Project Plan]]');
  });
});

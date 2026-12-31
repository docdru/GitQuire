import type { Page } from '@playwright/test';
import { expect, test, waitForActiveProviderSynced } from './_helpers';

const PORTRAIT = { width: 390, height: 664 } as const;
const LANDSCAPE = { width: 844, height: 390 } as const;
const TOUCH_TARGET_PX = 36;

test.use({ viewport: PORTRAIT, hasTouch: true, isMobile: true });

const cover = (page: Page) => page.locator('[data-files-cover]');
const treeRow = (page: Page, name: string) =>
  cover(page).getByRole('treeitem', { name, exact: true });

async function openFiles(page: Page): Promise<void> {
  await page.locator('[data-sidebar="trigger"]').tap();
  await expect(cover(page)).toBeVisible();
}

async function tapRowMenu(page: Page, name: string): Promise<void> {
  const box = await treeRow(page, name).boundingBox();
  if (box === null) throw new Error(`no row for ${name}`);
  await page.touchscreen.tap(box.x + box.width - 24, box.y + box.height / 2);
}

test('tapping folders unfolds them and the file list stays open until a page is picked', async ({
  page,
  api,
}) => {
  await api.seedDocs([
    { name: 'phone-tree-start', markdown: '# Start\n' },
    { name: 'phone-tree/inner/Lemon', markdown: '# Lemon\n' },
  ]);
  await page.goto('/#/phone-tree-start');
  await waitForActiveProviderSynced(page);
  await openFiles(page);

  await treeRow(page, 'phone-tree').tap();
  await expect(treeRow(page, 'phone-tree')).toHaveAttribute('aria-expanded', 'true');
  await treeRow(page, 'inner').tap();
  await expect(treeRow(page, 'Lemon.md')).toBeVisible();
  await expect(page).toHaveURL(/#\/phone-tree-start$/);

  await treeRow(page, 'inner').tap();
  await expect(treeRow(page, 'Lemon.md')).toHaveCount(0);
  await treeRow(page, 'inner').tap();
  await expect(treeRow(page, 'Lemon.md')).toBeVisible();
  const height = (await treeRow(page, 'Lemon.md').boundingBox())?.height ?? 0;
  expect(height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);

  await treeRow(page, 'Lemon.md').tap();
  await expect(cover(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#\/phone-tree\/inner\/Lemon$/);
});

test('in landscape the file list sits beside the page and folders unfold there', async ({
  page,
  api,
}) => {
  await api.seedDocs([
    { name: 'phone-wide-start', markdown: '# Start\n' },
    { name: 'phone-wide/Lime', markdown: '# Lime\n' },
  ]);
  await page.setViewportSize(LANDSCAPE);
  await page.goto('/#/phone-wide-start');
  await waitForActiveProviderSynced(page);
  await page.locator('[data-sidebar="trigger"]').tap();
  const list = page.locator('[data-slot="sidebar-container"]');
  await list.getByRole('treeitem', { name: 'phone-wide', exact: true }).tap();
  await expect(list.getByRole('treeitem', { name: 'Lime.md', exact: true })).toBeVisible();
});

test('the menu button on a row opens the folder page', async ({ page, api }) => {
  await api.seedDocs([
    { name: 'phone-menu-start', markdown: '# Start\n' },
    { name: 'phone-menu/Bread', markdown: '# Bread\n' },
  ]);
  await page.goto('/#/phone-menu-start');
  await waitForActiveProviderSynced(page);
  await openFiles(page);

  await tapRowMenu(page, 'phone-menu');
  await expect(treeRow(page, 'phone-menu')).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('menuitem', { name: 'Open', exact: true }).tap();
  await expect(cover(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'phone-menu' })).toBeVisible();
});

test('a new file goes into the folder unfolded last and can be named before the list closes', async ({
  page,
  api,
}) => {
  await api.seedDocs([
    { name: 'phone-new-start', markdown: '# Start\n' },
    { name: 'phone-new/Bread', markdown: '# Bread\n' },
  ]);
  await page.goto('/#/phone-new-start');
  await waitForActiveProviderSynced(page);
  await openFiles(page);

  await treeRow(page, 'phone-new').tap();
  await expect(treeRow(page, 'Bread.md')).toBeVisible();
  await cover(page).getByRole('button', { name: 'New', exact: true }).tap();
  await page.getByRole('menuitem', { name: 'New file' }).tap();
  const nameField = cover(page).locator('input[data-item-rename-input]');
  await expect(nameField).toBeVisible();
  await nameField.fill('Rolls');
  await nameField.press('Enter');
  await expect(page).toHaveURL(/#\/phone-new\/Rolls$/);
  await expect(cover(page)).toHaveCount(0);
});

test('the top bar keeps its buttons large and apart and lists the rest by name', async ({
  page,
  api,
}) => {
  await page.route('**/api/gitquire/drafts', (route) =>
    route.fulfill({ json: { enabled: true, me: 'alice', viewing: null, drafts: [] } }),
  );
  await page.route('**/api/gitquire/drafts/current', (route) =>
    route.fulfill({ json: { viewing: null, drift: null, closed: null } }),
  );
  await page.route('**/api/gitquire/mentions', (route) =>
    route.fulfill({ json: { enabled: true, login: 'alice', unread: 3, mentions: [] } }),
  );
  await page.route('**/auth/me', (route) =>
    route.fulfill({ json: { features: { aiChat: true }, admin: true } }),
  );
  await api.seedDocs([{ name: 'phone-header', markdown: '# Header\n' }]);

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 664 });
    await page.goto('/#/phone-header');
    await waitForActiveProviderSynced(page);
    const banner = page.getByRole('banner', { name: 'Application' });
    await expect(banner.getByRole('button', { name: /^Mentions/ })).toBeVisible();
    await expect(banner.getByTestId('header-pane-button-agents')).toBeVisible();

    const boxes = await banner
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
    boxes.sort((a, b) => a.left - b.left);
    for (const [index, box] of boxes.entries()) {
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
      expect(box.right).toBeLessThanOrEqual(width);
      if (index > 0) expect(box.left).toBeGreaterThanOrEqual(boxes[index - 1].right);
    }
  }

  await page.getByRole('button', { name: /^More actions/ }).tap();
  const menu = page.locator('[data-header-menu-rows]');
  await expect(menu.getByText('Live wiki')).toBeVisible();
  await expect(menu.getByText('Broken links')).toBeVisible();
  await expect(menu.getByText('Resources')).toBeVisible();
  await menu.getByText('Settings').tap();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await expect(menu).toHaveCount(0);
});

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

const rowMenuButton = (page: Page, name: string) =>
  cover(page).getByRole('button', { name: `Options for ${name}`, exact: true });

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

  await rowMenuButton(page, 'phone-menu').tap();
  await expect(treeRow(page, 'phone-menu')).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('menuitem', { name: 'Open', exact: true }).tap();
  await expect(cover(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'phone-menu' })).toBeVisible();
});

test('the menu button on a row works without touch coordinates, as screen readers press it', async ({
  page,
  api,
}) => {
  await api.seedDocs([
    { name: 'phone-reader-start', markdown: '# Start\n' },
    { name: 'phone-reader/Bread', markdown: '# Bread\n' },
  ]);
  await page.goto('/#/phone-reader-start');
  await waitForActiveProviderSynced(page);
  await openFiles(page);

  const button = rowMenuButton(page, 'phone-reader');
  const box = await button.boundingBox();
  await button.dispatchEvent('click');
  const open = page.getByRole('menuitem', { name: 'Open', exact: true });
  await expect(open).toBeVisible();
  const menuTop = (await page.getByRole('menu').boundingBox())?.y ?? 0;
  expect(Math.abs(menuTop - (box?.y ?? 0))).toBeLessThan(80);
  await page.keyboard.press('Escape');
  await expect(open).toHaveCount(0);

  await button.focus();
  await page.keyboard.press('Enter');
  await expect(open).toBeVisible();
  await expect(treeRow(page, 'phone-reader')).toHaveAttribute('aria-expanded', 'false');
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

test('with several wikis the top bar shows only the name of the wiki on a phone', async ({
  page,
}) => {
  const prefix = '/w/github/a-rather-long-organisation/team-handbook';
  await page.route(`**${prefix}/**`, async (route) => {
    const url = route.request().url().replace(prefix, '');
    await route.fulfill({ response: await route.fetch({ url }) });
  });
  await page.route('**/api/front-door/wikis', (route) =>
    route.fulfill({
      json: {
        wikis: [
          {
            key: 'github-1',
            hostKey: 'github',
            hostLabel: 'GitHub',
            fullName: 'a-rather-long-organisation/team-handbook',
            owner: 'a-rather-long-organisation',
            name: 'team-handbook',
            address: `${prefix}/`,
            admin: true,
            state: 'on',
            why: null,
            unread: 0,
          },
        ],
        hosts: '',
        addWikiPage: '/add-wiki',
        signInWith: [],
        severalHosts: false,
      },
    }),
  );
  await page.goto(`${prefix}/`);
  const label = page.getByTestId('web-project-name-label');
  await expect(label).toHaveText('team-handbook');
  const clipped = await label.evaluate((element) => element.scrollWidth > element.clientWidth);
  expect(clipped).toBe(false);
  await page.getByTestId('web-project-name').tap();
  await expect(page.getByTestId('wiki-menu-current')).toHaveText(
    'a-rather-long-organisation/team-handbook',
  );
});

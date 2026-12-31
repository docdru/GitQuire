import type { Page } from '@playwright/test';
import { expect, test } from './_helpers';

interface Favorite {
  kind: 'page' | 'folder';
  path: string;
}

const sidebar = (page: Page) => page.locator('[data-slot="sidebar-container"]');
const tab = (page: Page, name: string) => sidebar(page).getByRole('tab', { name });
const rows = (page: Page) => sidebar(page).getByTestId('favorite-row');
const treeRow = (page: Page, name: string) =>
  sidebar(page).getByRole('treeitem', { name, exact: true });

async function serveFavorites(page: Page): Promise<void> {
  let favorites: Favorite[] = [];
  const key = ({ kind, path }: Favorite) => `${kind}:${path}`;
  await page.route('**/api/gitquire/favorites', async (route) => {
    if (route.request().method() === 'POST') {
      const change = route.request().postDataJSON();
      if (change.action === 'order') favorites = change.favorites;
      else {
        favorites = favorites.filter((entry) => key(entry) !== key(change.favorite));
        if (change.action === 'add') favorites.push(change.favorite);
      }
    }
    await route.fulfill({ json: { enabled: true, favorites } });
  });
}

test('starred pages and folders are listed in the Favorites tab, in the order they are dragged to', async ({
  page,
  api,
}) => {
  await api.seedDocs([
    { name: 'fav-team/Roadmap', markdown: '# Roadmap\n' },
    { name: 'fav-team/Kickoff meeting', markdown: '# Kickoff meeting\n' },
    { name: 'fav-recipes/Bread', markdown: '# Bread\n' },
  ]);
  await serveFavorites(page);

  await page.goto('/#/fav-team/Roadmap');
  await page.getByTestId('favorite-button').click();
  await treeRow(page, 'Kickoff meeting.md').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to favorites' }).click();
  await treeRow(page, 'fav-recipes').click();
  await page.getByRole('heading', { name: 'fav-recipes' }).waitFor();
  await page.getByRole('button', { name: 'Add to favorites' }).click();

  await tab(page, 'Favorites').click();
  await expect(rows(page)).toHaveText([
    'Roadmapfav-team',
    'Kickoff meetingfav-team',
    'fav-recipes',
  ]);
  await expect(treeRow(page, 'fav-recipes')).toBeHidden();

  await rows(page).nth(2).hover();
  await page.mouse.down();
  await rows(page).nth(0).hover();
  await rows(page)
    .nth(0)
    .hover({ position: { x: 20, y: 2 } });
  await page.mouse.up();
  await expect(rows(page)).toHaveText([
    'fav-recipes',
    'Roadmapfav-team',
    'Kickoff meetingfav-team',
  ]);

  await expect(async () => {
    await rows(page)
      .nth(1)
      .getByRole('button', { name: /^Roadmap/ })
      .click();
    await expect(page).toHaveURL(/#\/fav-team\/Roadmap$/, { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await expect(rows(page).nth(1).locator('[aria-current="page"]')).toBeVisible();

  await page.reload();
  await expect(rows(page)).toHaveCount(3);
  await tab(page, 'Files').click();
  await expect(treeRow(page, 'Roadmap.md')).toBeVisible();
});

test('creating a file from the Favorites tab returns to the tree', async ({ page, api }) => {
  await api.seedDocs([{ name: 'fav-new/Start', markdown: '# Start\n' }]);
  await serveFavorites(page);
  await page.goto('/#/fav-new');
  await tab(page, 'Favorites').click();
  await expect(sidebar(page).getByText('No favorites yet')).toBeVisible();
  await page.getByRole('button', { name: 'fav-new/', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New file' }).click();
  await expect(tab(page, 'Files')).toHaveAttribute('aria-selected', 'true');
  await expect(treeRow(page, 'Untitled.md')).toBeVisible();
});

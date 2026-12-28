import type { Page } from '@playwright/test';
import { createPngBuffer, expect, test } from './_helpers';

const sidebar = (page: Page) => page.locator('[data-slot="sidebar-container"]');
const row = (page: Page, name: string) =>
  sidebar(page).getByRole('treeitem', { name, exact: true });

async function uploadTo(baseURL: string, parentDocName: string, name: string): Promise<string> {
  const form = new FormData();
  form.append('parentDocName', parentDocName);
  form.append('file', new Blob([new Uint8Array(createPngBuffer(name))]), name);
  const response = await fetch(`${baseURL}/api/upload`, { method: 'POST', body: form });
  expect(response.status).toBe(200);
  return ((await response.json()) as { path: string }).path;
}

test('asset folders stay out of the page tree until the paperclip button shows them', async ({
  page,
  api,
  baseURL,
}) => {
  await api.seedDocs([
    { name: 'asset-tree/Meeting', markdown: '# Meeting\n' },
    { name: 'asset-tree/Handbook.assets/Chapter', markdown: '# Chapter\n' },
  ]);
  expect(await uploadTo(baseURL as string, 'asset-tree/Meeting.md', 'photo.png')).toBe(
    'asset-tree/Meeting.assets/photo.png',
  );

  await page.goto('/#/asset-tree/Meeting');
  const assetFolder = row(page, 'Meeting.assets');
  const toggle = page.getByTestId('toggle-asset-folders');

  await expect(row(page, 'Meeting.md')).toBeVisible();
  await expect(row(page, 'Handbook.assets')).toBeVisible();
  await expect(assetFolder).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  await toggle.click();
  await expect(assetFolder).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await assetFolder.click();
  await expect(row(page, 'photo.png')).toBeVisible();
  await toggle.click();
  await expect(assetFolder).toHaveCount(0);
  await expect(row(page, 'photo.png')).toHaveCount(0);
  await expect(row(page, 'Meeting.md')).toBeVisible();
  await expect(row(page, 'Meeting.md')).not.toContainText('assets');
});

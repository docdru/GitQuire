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

test('the tree shows pages, and the Files tab lists what the open page uses', async ({
  page,
  api,
  baseURL,
}) => {
  await api.seedDocs([
    { name: 'page-files/Meeting', markdown: '# Meeting\n' },
    { name: 'page-files/Handbook.assets/Chapter', markdown: '# Chapter\n' },
  ]);
  const folder = 'page-files/Meeting.assets';
  for (const name of ['photo.png', 'old.png']) {
    expect(await uploadTo(baseURL as string, 'page-files/Meeting.md', name)).toBe(
      `${folder}/${name}`,
    );
  }
  await api.replaceDoc('page-files/Meeting', '# Meeting\n\n![](Meeting.assets/photo.png)\n');

  await page.goto('/#/page-files/Meeting');
  const assetFolder = row(page, 'Meeting.assets');
  const toggle = page.getByTestId('toggle-other-files');

  await expect(row(page, 'Meeting.md')).toBeVisible();
  await expect(row(page, 'Handbook.assets')).toBeVisible();
  await expect(assetFolder).toHaveCount(0);

  await page.locator('#tab-files').click();
  const files = page.locator('#panel-files');
  await expect(files.getByRole('link')).toHaveText(['photo.png', 'old.png']);
  await expect(files.getByText(folder)).toHaveCount(2);
  await expect(files.getByText('Stored but not used')).toBeVisible();

  await toggle.click();
  await assetFolder.click();
  await expect(row(page, 'photo.png')).toBeVisible();
  await toggle.click();
  await expect(assetFolder).toHaveCount(0);
  await expect(row(page, 'Meeting.md')).toBeVisible();
  await expect(row(page, 'Meeting.md')).not.toContainText('assets');

  await toggle.click();
  await expect(assetFolder).toBeVisible();
  await page.reload();
  await expect(row(page, 'Meeting.md')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(assetFolder).toHaveCount(0);

  await row(page, 'Meeting.md').click();
  await page.locator('#tab-files').click();
  await files.getByRole('link', { name: 'photo.png' }).click();
  await expect(page).toHaveURL(/photo\.png/);
  await expect(page.getByTestId('not-in-sidebar-flip-other-files')).toBeVisible();
});

test('a folder page lists the loose files the tree leaves out', async ({ page, api, baseURL }) => {
  await api.seedDocs([{ name: 'loose-files/Plan', markdown: '# Plan\n' }]);
  await uploadTo(baseURL as string, 'loose-files/Plan.md', 'inside.png');
  const form = new FormData();
  form.append('parentDocName', 'loose-files/Plan.md');
  form.append('placement', 'parent-dir');
  form.append('file', new Blob([new Uint8Array(createPngBuffer('loose'))]), 'loose.png');
  expect((await fetch(`${baseURL}/api/upload`, { method: 'POST', body: form })).status).toBe(200);

  await page.goto('/#/loose-files/');
  const table = page.getByRole('table');
  await expect(table.getByRole('link', { name: 'loose.png' })).toBeVisible();
  await expect(table.getByText('Plan.assets')).toHaveCount(0);
});

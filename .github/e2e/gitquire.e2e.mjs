import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';

const container = process.env.GITQUIRE_CONTAINER ?? 'gq-e2e';
const dataDir = process.env.GITQUIRE_DATA_DIR ?? '/data';
const state = process.env.GITQUIRE_STATE;

function inContainer(...args) {
  return execFileSync('docker', ['exec', '-u', 'node', container, ...args], { encoding: 'utf8' });
}

function writeOnDisk(path, text) {
  execFileSync('docker', ['exec', '-i', '-u', 'node', container, 'sh', '-c', `cat > ${dataDir}/${path}`], {
    input: text,
  });
}

function existsOnDisk(path) {
  try {
    inContainer('test', '-e', `${dataDir}/${path}`);
    return true;
  } catch {
    return false;
  }
}

function readOnDisk(path) {
  try {
    return inContainer('cat', `${dataDir}/${path}`);
  } catch {
    return '';
  }
}

function sidebar(page) {
  return page.locator('[data-slot="sidebar-container"]');
}

function treeItem(page, name) {
  return sidebar(page).getByRole('treeitem', { name, exact: true });
}

function editor(page) {
  return page.locator('.ProseMirror:not(.composer-prosemirror)').first();
}

async function openApp(page, hash = '') {
  await page.goto(hash === '' ? './' : hash);
  await expect(treeItem(page, 'welcome.md')).toBeVisible();
}

async function typeAtEnd(page, text) {
  const area = editor(page);
  await expect(area).toBeVisible();
  await area.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(text);
  await expect(area).toContainText(text);
}

async function describeState(page, label) {
  const items = await sidebar(page).getByRole('treeitem').allInnerTexts();
  const files = inContainer('ls', '-A', dataDir).split('\n').filter(Boolean);
  console.log(`${label}: tree=${JSON.stringify(items)} disk=${JSON.stringify(files)}`);
}

async function renameNewItem(page, placeholder, name) {
  const input = page.getByRole('textbox', { name: new RegExp(`rename ${placeholder}`, 'i') });
  await expect(input).toBeVisible();
  await input.fill(name);
  const response = page.waitForResponse(
    (res) => res.url().endsWith('/api/rename-path') && res.request().method() === 'POST',
  );
  await input.press('Enter');
  return response;
}

async function pickFromNewMenu(page, item) {
  await page
    .getByTestId('sidebar-toolbar')
    .getByRole('button', { name: 'New', exact: true })
    .click();
  await page
    .getByTestId('new-item-menu')
    .getByRole('menuitem', { name: new RegExp(`^${item}`) })
    .click();
}

test('a new page can be named right away', async ({ page }) => {
  await openApp(page);
  await pickFromNewMenu(page, 'New file');
  const response = await renameNewItem(page, 'Untitled', 'Meeting Notes');
  const body = await response.text();
  console.log(`rename page: ${response.request().postData()} -> ${response.status()} ${body}`);
  expect(response.status(), body).toBe(200);
  await describeState(page, 'after page rename');

  await expect(treeItem(page, 'Meeting Notes.md')).toBeVisible();
  await expect.poll(() => existsOnDisk('Meeting Notes.md')).toBe(true);
  expect(existsOnDisk('untitled.md')).toBe(false);
  expect(existsOnDisk('Untitled.md')).toBe(false);
});

test('a new folder can be named right away', async ({ page }) => {
  await openApp(page);
  await pickFromNewMenu(page, 'New folder');
  const response = await renameNewItem(page, 'New Folder', 'Project Plans');
  const body = await response.text();
  console.log(`rename folder: ${response.request().postData()} -> ${response.status()} ${body}`);
  expect(response.status(), body).toBe(200);
  await describeState(page, 'after folder rename');

  await expect(treeItem(page, 'Project Plans')).toBeVisible();
  await expect.poll(() => existsOnDisk('Project Plans')).toBe(true);
  expect(existsOnDisk('new-folder')).toBe(false);
});

test('typed text reaches the file and survives a reload', async ({ page }) => {
  const created = await page.request.post('api/create-page', {
    data: { path: 'saved-text.md' },
    headers: { origin: new URL(process.env.GITQUIRE_URL ?? 'http://127.0.0.1:8080').origin },
  });
  expect(created.status(), await created.text()).toBe(200);

  const sentinel = `Saved text ${Date.now()}`;
  await openApp(page, '#/saved-text');
  await typeAtEnd(page, sentinel);

  await expect.poll(() => readOnDisk('saved-text.md'), { timeout: 30_000 }).toContain(sentinel);

  await page.reload();
  await expect(editor(page)).toContainText(sentinel);
});

test('two windows see each other edit live', async ({ browser }) => {
  const first = await (await browser.newContext({ storageState: state })).newPage();
  const second = await (await browser.newContext({ storageState: state })).newPage();
  await openApp(first, '#/welcome');
  await openApp(second, '#/welcome');
  await expect(editor(first)).toContainText('Welcome');
  await expect(editor(second)).toContainText('Welcome');

  const fromFirst = `From the first window ${Date.now()}`;
  await typeAtEnd(first, fromFirst);
  await expect(editor(second)).toContainText(fromFirst);

  const fromSecond = `From the second window ${Date.now()}`;
  await typeAtEnd(second, fromSecond);
  await expect(editor(first)).toContainText(fromSecond);
});

test('Views → Mentions opens a page at the mention', async ({ page }) => {
  writeOnDisk(
    'mention-plan.md',
    '# Mention plan\n\nAsk @alice about the budget.\n\n## Later\n\nAnd @alice again, near the end.\n',
  );
  await openApp(page);
  await expect(treeItem(page, 'mention-plan.md')).toBeVisible({ timeout: 30_000 });
  const view = page.getByTestId('page-mentions-view');
  const row = view.getByRole('button', { name: /And @alice again/ });
  await expect(async () => {
    await openApp(page);
    await page.getByRole('button', { name: 'Views', exact: true }).click();
    await page.getByRole('tab', { name: 'Mentions', exact: true }).click();
    await view.getByRole('combobox', { name: 'Person' }).click();
    await page.getByRole('option', { name: 'Anyone', exact: true }).click();
    await expect(row).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expect(view).toContainText('Later');
  await row.click();
  await expect(editor(page)).toContainText('Mention plan');
  await expect(page.locator('.gq-mention-flash')).toHaveText('@alice');
  expect(readOnDisk('mention-plan.md')).toContain('Ask @alice about the budget.');
});

test('starting a comment puts the cursor in the comment field', async ({ page }) => {
  writeOnDisk('comment-focus.md', '# Comment focus\n\nThe budget needs a second look.\n');
  await expect(async () => {
    await openApp(page, '#/comment-focus');
    await expect(editor(page)).toContainText('The budget needs a second look.', {
      timeout: 5_000,
    });
  }).toPass({ timeout: 60_000 });
  await editor(page).locator('p', { hasText: 'The budget needs a second look.' }).selectText();
  await expect(page.getByTestId('bubble-menu-bar')).toBeVisible();
  await page.getByTestId('discussion-bubble-button').click();
  const field = page.getByTestId('discussion-card').getByLabel('Comment', { exact: true });
  await expect(field).toBeFocused();
  await page.keyboard.type('Typed without clicking');
  await expect(field).toHaveValue('Typed without clicking');
});

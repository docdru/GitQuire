import { expect, test } from './_helpers';

test('the browser tab names the open page and follows navigation', async ({ page, api }) => {
  await api.replaceDoc('notes/tab-title-a', '# First page\n\nText.\n');
  await api.replaceDoc('notes/tab-title-b', '# Second page\n\nText.\n');

  await page.goto('/#/notes/tab-title-a');
  await expect(page).toHaveTitle(/^First page · /);

  await page.evaluate(() => {
    window.location.hash = '#/notes/tab-title-b';
  });
  await expect(page).toHaveTitle(/^Second page · /);
});

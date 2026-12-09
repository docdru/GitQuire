export default async function stills(studio) {
  const page = await studio.open('alice', 'project-atlas-overview', { video: false });
  const editor = studio.editor(page);
  await editor.getByText('Show the price before the shop commits').waitFor({ timeout: 60_000 });
  await studio.hideAskBox(page);
  await page.getByRole('tab', { name: /^Comments/ }).click();
  await editor.getByText('Show the price before the shop commits').click();
  await studio.settle(page, 1200);
  await studio.still(page, 'editor-comments');

  await page.goto(studio.url('meetings/weekly-sync-2026-11-26'));
  await editor.getByText('freight costs rose 4 %').waitFor({ timeout: 60_000 });
  await studio.settle(page);
  await studio.still(page, 'meeting-action-items');

  await page.goto(studio.url('roadmap'));
  await editor.getByText('Every task of Project Atlas').waitFor({ timeout: 60_000 });
  await studio.settle(page, 1500);
  await studio.still(page, 'roadmap-board');

  await page.goto(studio.url('decisions/decision-14'));
  await editor.getByText('Prices are shown with tax').waitFor({ timeout: 60_000 });
  await page.getByRole('tab', { name: 'Links' }).click();
  await studio.settle(page, 1200);
  await studio.still(page, 'typed-links');

  await page.goto(studio.url('launch-plan'));
  await editor.getByText('Where we are and what comes next').waitFor({ timeout: 60_000 });
  await page.getByTestId('present-button').click();
  await studio.settle(page, 1200);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await studio.settle(page, 1200);
  await studio.still(page, 'slides');
}

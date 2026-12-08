export default async function gifLoop(studio) {
  const zoom = Math.max(1, studio.size.width / 1280);
  const page = await studio.open('alice', 'q4-report', {
    viewport: {
      width: Math.round(studio.size.width / zoom),
      height: Math.round(studio.size.height / zoom),
    },
    deviceScaleFactor: zoom,
  });
  const editor = studio.editor(page);
  const lastLine = editor.getByText('The public beta starts on 15 December');
  await lastLine.waitFor({ timeout: 60_000 });
  await studio.hideAskBox(page);
  await lastLine.scrollIntoViewIfNeeded();
  await studio.settle(page, 600);
  studio.cut();

  await studio.click(page, lastLine, { x: 0.98 });
  await page.keyboard.press('End');
  await studio.press(page, 'Enter', 150);
  await studio.type(page, '## Risks\nCarrier prices may rise in January.', { wpm: 190 });
  await studio.pause(300);

  await studio.selectText(page, editor, 'Carrier prices may rise');
  await studio.click(page, page.getByTestId('discussion-bubble-button'));
  const card = page.getByTestId('discussion-card');
  await card.getByLabel('Comment', { exact: true }).waitFor();
  await studio.type(page, 'Can we lock these rates?', { wpm: 190 });
  await studio.click(page, card.getByRole('button', { name: 'Comment', exact: true }));
  await studio.pause(300);

  await studio.click(page, page.getByRole('tab', { name: 'Timeline' }));
  const latest = page.getByTestId('timeline-entry-open').first();
  await latest.waitFor({ timeout: 20_000 });
  await studio.moveTo(page, latest);
  await studio.pause(1400);
  await studio.still(page, 'gif-loop-end', { restMouse: false });
}

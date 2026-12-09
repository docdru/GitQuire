export default async function smoke(studio) {
  const page = await studio.open('alice');
  await studio.still(page, 'home');
  await page.goto(studio.url('meetings/weekly-sync-2026-11-26'));
  await studio.editor(page).getByText('freight costs rose 4 %').waitFor({ timeout: 60_000 });
  await studio.settle(page);
  await studio.still(page, 'weekly-sync');
  const bob = await studio.open('bob', 'roadmap');
  await studio.editor(bob).waitFor({ timeout: 60_000 });
  await studio.still(bob, 'roadmap-as-bob');
}

export interface StopSteps {
  flushWiki: () => Promise<void>;
  stopDrafts: () => Promise<void>;
}

export async function stopWikiAndDrafts(steps: StopSteps): Promise<void> {
  await steps.stopDrafts();
  await steps.flushWiki();
}

#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { currentVersion, releaseSummary } from './release-version.mjs';

function normalize(text) {
  return text.replace(/\r\n/g, '\n').trim();
}

export function withoutOwner(notes, owner) {
  return notes
    .split('\n')
    .map((line) =>
      line.startsWith('* ') ? line.replace(` by @${owner} in https://`, ' in https://') : line,
    )
    .join('\n');
}

export function releaseNotes({ summary, image, owner, existing, generated }) {
  const top = normalize(summary);
  const written = normalize(existing);
  const imageLine = `Image: \`${image}\`. Upgrade notes: see "Versions and upgrades" in DEPLOY.md.`;
  if (written.includes(imageLine)) return `${written}\n`;
  const rest = withoutOwner(written || normalize(generated), owner);
  const parts = top && written.includes(top) ? [rest, imageLine] : [top, imageLine, rest];
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}

function main([image, owner, existingFile, generatedFile]) {
  if (!generatedFile) {
    process.stderr.write(
      'Usage: node scripts/release-notes.mjs <image> <owner> <existing.md> <generated.md>\n',
    );
    return 2;
  }
  process.stdout.write(
    releaseNotes({
      summary: releaseSummary(currentVersion()),
      image,
      owner,
      existing: readFileSync(existingFile, 'utf8'),
      generated: readFileSync(generatedFile, 'utf8'),
    }),
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

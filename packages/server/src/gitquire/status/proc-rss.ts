import { readFileSync } from 'node:fs';

const VM_RSS = /^VmRSS:\s+(\d+)\s+kB$/m;

export function rssFromProcStatus(text: string): number | undefined {
  const match = VM_RSS.exec(text);
  return match?.[1] === undefined ? undefined : Number(match[1]) * 1024;
}

export function readProcRss(pid: number): number | undefined {
  if (!Number.isInteger(pid) || pid <= 1) return undefined;
  try {
    return rssFromProcStatus(readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch {
    return undefined;
  }
}

import { spawn } from 'node:child_process';

export interface ToolLimits {
  timeoutMs: number;
  memoryKb: number;
  maxOutputBytes: number;
}

export const DEFAULT_LIMITS: ToolLimits = {
  timeoutMs: 10_000,
  memoryKb: 1024 * 1024,
  maxOutputBytes: 32 * 1024 * 1024,
};

export type ToolOutcome =
  | { ok: true; stdout: Buffer }
  | { ok: false; reason: 'timeout' | 'too-much-output' | 'failed' | 'missing'; detail: string };

export type RunTool = (
  command: string,
  args: readonly string[],
  limits?: ToolLimits,
) => Promise<ToolOutcome>;

export const runTool: RunTool = (command, args, limits = DEFAULT_LIMITS) =>
  new Promise((resolve) => {
    const child = spawn(
      '/bin/sh',
      ['-c', `ulimit -v ${limits.memoryKb} && exec "$0" "$@"`, command, ...args],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' },
      },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = '';
    let settled = false;
    const finish = (outcome: ToolOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({
        ok: false,
        reason: 'timeout',
        detail: `${command} ran longer than ${limits.timeoutMs} ms`,
      });
    }, limits.timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limits.maxOutputBytes) {
        child.kill('SIGKILL');
        finish({ ok: false, reason: 'too-much-output', detail: `${command} wrote too much` });
        return;
      }
      chunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => finish({ ok: false, reason: 'failed', detail: err.message }));
    child.on('close', (code, signal) => {
      if (code === 0) {
        finish({ ok: true, stdout: Buffer.concat(chunks) });
        return;
      }
      const missing = code === 127;
      finish({
        ok: false,
        reason: missing ? 'missing' : 'failed',
        detail: `${command} exited with ${code ?? signal}: ${stderr.trim().slice(0, 500)}`,
      });
    });
  });

export function parsePageCount(pdfinfo: string): number | undefined {
  const match = /^Pages:\s+(\d+)\s*$/m.exec(pdfinfo);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

export function isEncrypted(pdfinfo: string): boolean {
  return /^Encrypted:\s+yes/m.test(pdfinfo);
}

export function splitPages(text: string): string[] {
  const pages = text.split('\f');
  if (pages.length > 1 && pages[pages.length - 1]?.trim() === '') pages.pop();
  return pages.map((page) => page.replace(/\s+$/u, ''));
}

import { statSync } from 'node:fs';
import type { NamingRule } from '@gitquire/core/gitquire/naming';
import { resolveConfigPath } from '@gitquire/core/server';
import { namingRuleFromEnv, projectNamingRule } from './naming.ts';

let current: () => NamingRule = () => namingRuleFromEnv();

export function titleRule(): NamingRule {
  return current();
}

function changeStamp(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return -1;
  }
}

function namingRuleReader(projectDir: string): () => NamingRule {
  const path = resolveConfigPath('project', projectDir);
  let stamp: number | undefined;
  let rule: NamingRule = namingRuleFromEnv();
  return () => {
    const now = changeStamp(path);
    if (now !== stamp) {
      stamp = now;
      rule = projectNamingRule(projectDir);
    }
    return rule;
  };
}

export function followTitleRuleOf(projectDir: string): void {
  current = namingRuleReader(projectDir);
}

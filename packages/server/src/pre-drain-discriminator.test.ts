import { diffLinesFast, type MarkdownManager } from '@gitquire/core';
import { describe, expect, it } from 'vitest';
import { computeMapDrivenBodySplice } from './map-driven-splice.ts';
import { mdManager } from './md-manager.ts';
import { createDiscriminatorRig, type DiscriminatorRig } from './pre-drain-corpus.test-helper.ts';
import {
  type BodySpan,
  classifyPreDrain,
  extractComposeTargetSpan,
  type PreDrainVerdict,
  planPreDrain,
} from './pre-drain-discriminator.ts';

function drainRewriteRange(
  body: string,
  fragmentPmJson: ReturnType<typeof mdManager.parse>,
): BodySpan | null {
  const splice = computeMapDrivenBodySplice(body, fragmentPmJson, mdManager);
  return splice === null ? null : { start: splice.spliceStart, end: splice.spliceEnd };
}

const throwingMdManager = {
  parseToMdast: () => {
    throw new Error('localizer reached: parseToMdast should not run');
  },
  serialize: () => {
    throw new Error('localizer reached: serialize should not run');
  },
} as unknown as MarkdownManager;

const FIVE_PARA = [
  'para one alpha',
  'para two beta',
  'para three gamma',
  'para four delta',
  'para five epsilon',
].join('\n\n');

const canon = (md: string): string => mdManager.serialize(mdManager.parse(md));

interface Scenario {
  readonly id: string;
  readonly expectedPreDrain: boolean;
  readonly base: string;
  readonly stage: (rig: DiscriminatorRig) => PreDrainVerdict;
}

const SCENARIOS: readonly Scenario[] = [
  {
    id: 'E1 second agent append, pending appended paragraph',
    expectedPreDrain: true,
    base: FIVE_PARA,
    stage: (rig) => {
      rig.agentWrite('agent line', 'append');
      rig.stageKeystroke((md) => `${md.trimEnd()}\n\nfresh keystroke`);
      return rig.discriminateAgentWrite('second agent line', 'append');
    },
  },
  {
    id: 'E2 agent patch of the paragraph the user is typing in',
    expectedPreDrain: false,
    base: FIVE_PARA,
    stage: (rig) => {
      rig.stageKeystroke((md) => md.replace('para two beta', 'para two beta typed'));
      return rig.discriminateAgentWrite(
        canon(FIVE_PARA.replace('para two beta', 'para two beta AGENT')),
        'patch',
      );
    },
  },
];

async function runScenario(scenario: Scenario): Promise<PreDrainVerdict> {
  const rig = await createDiscriminatorRig(scenario.base);
  try {
    return scenario.stage(rig);
  } finally {
    await rig.cleanup();
  }
}

describe('cost gate: cheap fail-closed guards short-circuit before the localizer', () => {
  const baseInput = {
    body: 'para one\n\npara two',
    fragmentPmJson: {},
    mdManager: throwingMdManager,
    lineEnding: '\n',
    op: { kind: 'agent-write', composedBody: 'x', writeKind: 'prepend' } as const,
  };

  it('skips a clean paired op without touching the localizer', () => {
    const { verdict } = planPreDrain({
      ...baseInput,
      pendingDirty: false,
      witnessMatched: true,
    });
    expect(verdict).toEqual({ preDrain: false, reason: 'skip-no-pending' });
  });

  it('fails closed on a witness mismatch without touching the localizer', () => {
    const { verdict } = planPreDrain({
      ...baseInput,
      pendingDirty: true,
      witnessMatched: false,
    });
    expect(verdict).toEqual({ preDrain: false, reason: 'checkpoint-witness-mismatch' });
  });

  it('fails closed on a missing target without touching the localizer', () => {
    const { verdict } = planPreDrain({
      ...baseInput,
      pendingDirty: true,
      witnessMatched: true,
    });
    expect(verdict).toEqual({ preDrain: false, reason: 'checkpoint-no-target' });
  });

  it('flushes a pending keystroke into a CRLF body in CRLF (PRD-9139)', () => {
    const body = 'para one\r\n\r\npara two\r\n\r\npara three\r\n';
    const plan = planPreDrain({
      pendingDirty: true,
      witnessMatched: true,
      body,
      fragmentPmJson: mdManager.parse('para one!\n\npara two\n\npara three\n'),
      mdManager,
      lineEnding: '\r\n',
      op: { kind: 'agent-write', writeKind: 'append' },
    });

    expect(plan.preDrain).toBe(true);
    if (!plan.preDrain) return;
    expect(
      body.slice(0, plan.splice.spliceStart) +
        plan.splice.newSlice +
        body.slice(plan.splice.spliceEnd),
    ).toBe('para one!\r\n\r\npara two\r\n\r\npara three\r\n');
  });

  it('flushes added lines into a body with no line ending in the ending it is given (PRD-9139)', () => {
    const body = 'Alpha.';
    const plan = planPreDrain({
      pendingDirty: true,
      witnessMatched: true,
      body,
      fragmentPmJson: mdManager.parse('Alpha.\n\nBeta.\n'),
      mdManager,
      lineEnding: '\r\n',
      op: { kind: 'agent-write', writeKind: 'append' },
    });

    expect(plan.preDrain).toBe(true);
    if (!plan.preDrain) return;
    expect(
      body.slice(0, plan.splice.spliceStart) +
        plan.splice.newSlice +
        body.slice(plan.splice.spliceEnd),
    ).toBe('Alpha.\r\n\r\nBeta.\r\n');
  });
});

describe('same-block discriminator corpus (splice+graze)', () => {
  it.each(SCENARIOS)('$id → classified as measured', async (scenario) => {
    const verdict = await runScenario(scenario);
    expect(verdict.preDrain).toBe(scenario.expectedPreDrain);
  });
});

describe('classifyPreDrain — pure overlap core', () => {
  const body = 'para one\n\npara two\n\npara three';

  it('admits disjoint splice and target to pre-drain', () => {
    const verdict = classifyPreDrain({ start: 0, end: 8 }, { start: 20, end: 30 }, body);
    expect(verdict).toEqual({ preDrain: true, reason: 'pre-drain-disjoint' });
  });

  it('routes a substantive overlap to checkpoint', () => {
    const verdict = classifyPreDrain({ start: 0, end: 12 }, { start: 8, end: 18 }, body);
    expect(verdict).toEqual({ preDrain: false, reason: 'checkpoint-substantive-overlap' });
  });

  it('admits an all-whitespace intersection via the graze relaxation', () => {
    const verdict = classifyPreDrain({ start: 0, end: 10 }, { start: 8, end: 18 }, body);
    expect(verdict).toEqual({ preDrain: true, reason: 'pre-drain-whitespace-graze' });
  });

  it('fails closed on a null splice', () => {
    expect(classifyPreDrain(null, { start: 0, end: 5 }, body)).toEqual({
      preDrain: false,
      reason: 'checkpoint-null-splice',
    });
  });

  it('fails closed on a null target', () => {
    expect(classifyPreDrain({ start: 0, end: 5 }, null, body)).toEqual({
      preDrain: false,
      reason: 'checkpoint-no-target',
    });
  });

  it('checkpoints a zero-width target strictly inside the rewrite', () => {
    const verdict = classifyPreDrain({ start: 0, end: 12 }, { start: 6, end: 6 }, body);
    expect(verdict).toEqual({ preDrain: false, reason: 'checkpoint-substantive-overlap' });
  });

  it('admits a zero-width target on the rewrite boundary (not strictly inside)', () => {
    const atStart = classifyPreDrain({ start: 6, end: 12 }, { start: 6, end: 6 }, body);
    const atEnd = classifyPreDrain({ start: 0, end: 6 }, { start: 6, end: 6 }, body);
    expect(atStart).toEqual({ preDrain: true, reason: 'pre-drain-disjoint' });
    expect(atEnd).toEqual({ preDrain: true, reason: 'pre-drain-disjoint' });
  });

  it('admits a zero-width splice (pure insertion) against a positive target', () => {
    const verdict = classifyPreDrain({ start: 10, end: 10 }, { start: 0, end: 20 }, body);
    expect(verdict).toEqual({ preDrain: true, reason: 'pre-drain-disjoint' });
  });
});

describe('the drain rewrite range localizes the flush to the changed block', () => {
  it('localizes an appended block to its region, disjoint from an untouched prefix', () => {
    const body = 'para one alpha\n\npara two beta';
    const fragment = mdManager.parse(`${body}\n\npara three gamma`);
    const splice = drainRewriteRange(body, fragment);
    expect(splice).not.toBeNull();
    expect((splice as BodySpan).start).toBeGreaterThanOrEqual(body.indexOf('para two'));
  });

  it('localizes an edited middle block away from the prefix', () => {
    const body = 'para one alpha\n\npara two beta\n\npara three gamma';
    const fragment = mdManager.parse(body.replace('para two beta', 'para two beta EDIT'));
    const splice = drainRewriteRange(body, fragment);
    expect(splice).not.toBeNull();
    const s = splice as BodySpan;
    expect(s.start).toBeGreaterThan(0);
    expect(s.end).toBeLessThanOrEqual(body.length);
  });
});

describe('extractComposeTargetSpan — agent-write target', () => {
  const body = 'para one\n\npara two\n\npara three';

  it('targets the trailing seam for an append', () => {
    const withTrailing = `${body}\n`;
    const span = extractComposeTargetSpan(withTrailing, 'append');
    expect(span).toEqual({ start: body.length, end: withTrailing.length });
  });

  it('fails closed (null) for every non-append position', () => {
    expect(extractComposeTargetSpan(body, 'prepend')).toBeNull();
    expect(extractComposeTargetSpan(body, 'replace')).toBeNull();
    expect(extractComposeTargetSpan(body, 'patch')).toBeNull();
  });
});

describe('full-body-overwrite positions are structurally inert', () => {
  const body = 'alpha one\n\nbeta two\n';
  const pendingFragment = mdManager.parse(`${body}\ngamma three appended\n`);

  for (const position of ['replace', 'patch'] as const) {
    it(`declines a ${position} write outright`, () => {
      const plan = planPreDrain({
        pendingDirty: true,
        body,
        fragmentPmJson: pendingFragment,
        witnessMatched: true,
        op: { kind: 'agent-write', writeKind: position },
        mdManager,
        lineEnding: '\n',
      });
      expect(plan.verdict.preDrain).toBe(false);
      expect(plan.verdict.reason).toBe('checkpoint-full-overwrite');
      expect(plan.splice).toBeNull();
    });
  }

  it('still admits the localized append it is meant to serve', () => {
    const plan = planPreDrain({
      pendingDirty: true,
      body,
      fragmentPmJson: pendingFragment,
      witnessMatched: true,
      op: { kind: 'agent-write', writeKind: 'append' },
      mdManager,
      lineEnding: '\n',
    });
    expect(plan.verdict.preDrain).toBe(true);
    expect(plan.splice).not.toBeNull();
  });
});

function hunksOnlyAdmitsFlush(body: string, pendingBody: string, target: BodySpan): boolean {
  let offset = 0;
  const removed: BodySpan[] = [];
  for (const change of diffLinesFast(body, pendingBody)) {
    if (change.removed) {
      removed.push({ start: offset, end: offset + change.value.length });
      offset += change.value.length;
    } else if (!change.added) {
      offset += change.value.length;
    }
  }
  const overlaps = (a: BodySpan, b: BodySpan): boolean =>
    Math.max(a.start, b.start) < Math.min(a.end, b.end);
  return !removed.some((h) => overlaps(h, target));
}

describe('hunks-only localizer is refuted (non-contiguous pending leaks)', () => {
  it('the splice model checkpoints a target between two non-contiguous pending edits while hunks admit it', () => {
    const body = 'alpha one\n\nbeta two\n\ngamma three\n\ndelta four\n\nepsilon five';
    const target: BodySpan = (() => {
      const start = body.indexOf('gamma three');
      return { start, end: start + 'gamma three'.length };
    })();
    const pendingBody = body
      .replace('alpha one', 'alpha one EDIT')
      .replace('epsilon five', 'epsilon five EDIT');
    const pendingFragment = mdManager.parse(pendingBody);
    const spliceRange = drainRewriteRange(body, pendingFragment);

    expect(classifyPreDrain(spliceRange, target, body).preDrain).toBe(false);
    expect(hunksOnlyAdmitsFlush(body, pendingBody, target)).toBe(true);
  });
});

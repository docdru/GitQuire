import { z } from 'zod';
import type { SessionUser } from '../../gitquire/access-gate.ts';
import { proxiedUser } from '../../gitquire/request-person.ts';
import { liveReviewApi, type ReviewApi } from '../../gitquire/reviews/agent-api.ts';
import { describeWorkspace, resolveWorkspace } from '../../gitquire/workspace.ts';
import type { ServerInstance } from './shared.ts';
import {
  looseObjectArray,
  outputSchemaWithText,
  ROUTED_CWD_DESCRIPTION,
  textPlusStructured,
} from './shared.ts';
import { REVIEW_ACTIONS, type ReviewAction, runReview } from './workspace-review.ts';

const DESCRIPTION = [
  'Say where this session reads and writes: the live wiki, or a draft (a proposal on its own branch that is published later), with the branch name. Without `review` it is a pure read.',
  'Call it before the first change when the person names a draft, a branch or a pull request, and whenever they ask where you are working. If the answer differs from what they asked for, stop and tell them instead of editing.',
  'Review threads on a draft: `review: "list"` shows them with every comment, the quoted passage, any suggested change and whether each is resolved or outdated; `"comment"` starts a thread on a passage of a page the draft changes (`page`, exact `quote`, `body`); `"suggest"` proposes new wording for that passage (`page`, `quote`, `replace`, optional `body`); `"reply"` answers a thread (`thread`, `body`). `draft` names the draft; it defaults to the draft this session works in.',
  'Review threads are separate from page comments (the `[^c-…]` footnotes) and are never written into pages. Before changing a passage in a draft, read its review threads; afterwards reply saying what you changed. Do not resolve threads: assistants cannot resolve, approve, accept suggestions or publish.',
].join('\n');

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

interface WorkspaceDeps {
  resolveCwd: (explicit?: string) => Promise<string>;
  reviewApi?: () => ReviewApi | undefined;
}

const InputSchema = {
  cwd: z.string().optional().describe(ROUTED_CWD_DESCRIPTION),
  review: z
    .enum(REVIEW_ACTIONS)
    .optional()
    .describe('Work with the review threads of a draft instead of only saying where you are.'),
  draft: z
    .string()
    .regex(SLUG_RE)
    .optional()
    .describe('The draft whose review to use (its short name). Default: the draft you work in.'),
  page: z
    .string()
    .max(1000)
    .optional()
    .describe('A page the draft changes, as a file path (`notes/plan.md`). Filters `list`.'),
  quote: z
    .string()
    .max(10_000)
    .optional()
    .describe('The exact passage, copied from the draft’s version of the page.'),
  prefix: z
    .string()
    .max(1000)
    .optional()
    .describe('Text just before `quote`, only when the passage appears more than once.'),
  suffix: z
    .string()
    .max(1000)
    .optional()
    .describe('Text just after `quote`, only when the passage appears more than once.'),
  thread: z
    .string()
    .regex(/^r-[0-9a-f]{6}$/)
    .optional()
    .describe('The thread to reply to (r-…).'),
  body: z.string().max(10_000).optional().describe('Your comment or reply, in Markdown.'),
  replace: z
    .string()
    .max(10_000)
    .optional()
    .describe('For `suggest`: the new wording that would replace `quote`.'),
} as const;

const OutputSchema = outputSchemaWithText({
  kind: z
    .enum(['live', 'draft'])
    .describe('`live` is the wiki everyone sees; `draft` is a proposal.'),
  branch: z.string().nullable().describe('Checked-out Git branch; null when HEAD is detached.'),
  draft: z
    .object({
      slug: z.string(),
      title: z.string(),
      base: z.string().nullable().describe('Branch the draft started from.'),
      namedByChanges: z
        .literal(true)
        .optional()
        .describe('The title follows the changed pages, so `title` may be out of date.'),
    })
    .nullable()
    .describe('The draft this session works in; null in the live wiki.'),
  review: z
    .object({
      draft: z.string(),
      action: z.enum(REVIEW_ACTIONS),
      threads: looseObjectArray.optional().describe('`list`: the review threads.'),
      thread: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('`comment`, `suggest`, `reply`: the thread as it is now.'),
    })
    .optional()
    .describe('Present when `review` was given.'),
});

interface WorkspaceArgs {
  cwd?: string;
  review?: ReviewAction;
  draft?: string;
  page?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  thread?: string;
  body?: string;
  replace?: string;
}

interface ToolExtra {
  requestInfo?: { headers?: Record<string, string | string[] | undefined> };
}

function errorResult(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: `Error: ${message}` }] };
}

function personOf(extra: ToolExtra | undefined): SessionUser | undefined {
  const headers = extra?.requestInfo?.headers;
  return headers === undefined ? undefined : proxiedUser({ headers });
}

export function register(server: ServerInstance, deps: WorkspaceDeps): void {
  const reviewApi = deps.reviewApi ?? (() => liveReviewApi(process.env));
  server.registerTool(
    'workspace',
    {
      description: DESCRIPTION,
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
    },
    async (args: WorkspaceArgs, extra?: ToolExtra) => {
      let cwd: string;
      try {
        cwd = await deps.resolveCwd(args.cwd);
      } catch (err) {
        return errorResult(err instanceof Error ? err.message : String(err));
      }
      const workspace = resolveWorkspace(process.env, cwd);
      if (args.review === undefined) {
        return textPlusStructured(describeWorkspace(workspace), { ...workspace });
      }
      const draft = args.draft ?? workspace.draft?.slug;
      if (draft === undefined) {
        return errorResult(
          'This session works in the live wiki. Name the draft whose review threads you want in `draft`.',
        );
      }
      const api = reviewApi();
      if (api === undefined) {
        return errorResult('Review threads need a GitQuire server with drafts; this one has none.');
      }
      const person = personOf(extra);
      if (person === undefined) {
        return errorResult(
          'Review threads need to know who you work for. Connect through GitQuire’s /mcp address.',
        );
      }
      const outcome = await runReview(api, person, { ...args, review: args.review, draft });
      if (!outcome.ok) return errorResult(outcome.text);
      return textPlusStructured(outcome.text, {
        ...workspace,
        ...(outcome.structured === undefined ? {} : { review: outcome.structured }),
      });
    },
  );
}

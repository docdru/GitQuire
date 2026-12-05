import {
  type ComponentEntryFull,
  getAgentCanonicalDescriptors,
  PREVIEW_EMBED_STARTERS,
  PREVIEW_THEME_TOKENS,
  previewEmbedFence,
  projectFull,
} from '@gitquire/core';
import { z } from 'zod';
import { PAGE_FEATURE_FORMS } from '../../gitquire/authoring-guide.ts';
import type { ConfigOrResolver, ServerInstance } from './shared.ts';
import { outputSchemaWithText, ROUTED_CWD_DESCRIPTION, textPlusStructured } from './shared.ts';

const DESCRIPTION = [
  'Read the authoring palette: markdown-native components/examples/guidance, themed html preview embedPatterns (charts, stat cards, SVG, interactive controls), and CSS tokens. Optional components:[ids] adds full JSX props in componentDetails plus notFound; ids are case-sensitive, max 32. cwd selects project.',
  "GitQuire's own page features are components too: Properties (frontmatter objects), View (gitquire-view blocks), ActionItem, Mention, TypedLink, CommentThread and Mirror. Read their entry before writing one.",
  'Prefer native forms: > [!NOTE], <details>, mermaid fences, $math$. For interactive HTML/JS/CSS use html preview starters and var(--chart-1)/var(--foreground) tokens for light/dark themes. Inside SVG use style="fill: var(--chart-1)", not a fill presentation attribute.',
  'Delimiters are live even in ordinary prose: ==highlight==, $inline math$/$$block math$$, %%hidden note%% and <!-- hidden note --> (HIDES text), ~~strikethrough~~. Keep literal pairs in an inline code span or backslash-escape either delimiter. For ~~ escape BOTH tildes on both sides; one-sided escaping is rewritten on save.',
  'Preview iframes have open network access for external HTTPS resources/fetch/fonts/maps. They are sandboxed null-origin frames and cannot access the knowledge base, cookies or auth.',
].join('\n');

interface GetAuthoringPaletteDeps {
  resolveCwd: (explicit?: string) => Promise<string>;
  config: ConfigOrResolver;
}

const InputSchema = {
  components: z
    .array(z.string().min(1))
    .max(32)
    .optional()
    .describe(
      'Canonical ids to expand to full JSX-form detail (max 32, case-sensitive). Returns `componentDetails` + `notFound`.',
    ),
  cwd: z.string().optional().describe(ROUTED_CWD_DESCRIPTION),
} as const;

const OutputSchema = outputSchemaWithText({
  version: z.literal(1).describe('Schema version stamp — bump for breaking shape changes.'),
  components: z
    .array(
      z.object({
        id: z.string(),
        displayName: z.string(),
        description: z.string(),
        authoring: z
          .enum(['markdown', 'jsx'])
          .describe(
            '`markdown` — write the markdown-native form GitQuire auto-promotes; `jsx` — write the JSX tag directly (no markdown-native form exists).',
          ),
        example: z.string().describe('Copy-ready source for the authoring form.'),
        guidance: z.string().describe('One line on when / how to use this construct.'),
      }),
    )
    .describe('Canonical authoring constructs, keyed by the form an agent should write.'),
  embedPatterns: z
    .array(
      z.object({
        id: z.string(),
        title: z.string(),
        description: z.string(),
        snippet: z.string().describe('A complete, theme-wired ```html preview fenced block.'),
      }),
    )
    .describe('Copy-ready themed `html preview` starters.'),
  tokens: z
    .array(
      z.object({
        name: z.string().describe('CSS custom-property name, e.g. `--chart-1`.'),
        light: z.string(),
        dark: z.string(),
      }),
    )
    .describe('Theme tokens injected into every preview iframe — reference with `var(--name)`.'),
  componentDetails: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe('Full JSX-form prop schema for the requested `components` ids (when provided).'),
  notFound: z
    .array(z.string())
    .optional()
    .describe('Requested `components` ids that did not match any canonical.'),
});

interface AuthoringFormSeed {
  id: string;
  registryName?: string;
  fallbackDisplayName: string;
  description: string;
  authoring: 'markdown' | 'jsx';
  example: string;
  guidance: string;
}

const AUTHORING_FORMS: readonly AuthoringFormSeed[] = [
  {
    id: 'Callout',
    registryName: 'Callout',
    fallbackDisplayName: 'Callout',
    description: 'Alert / admonition box in one of 13 themed type variants.',
    authoring: 'markdown',
    example: '> [!NOTE]\n> Body text. Swap NOTE for TIP, IMPORTANT, WARNING, CAUTION, …',
    guidance:
      'Write the GFM alert form; GitQuire shows it as a themed Callout. Prefer the five types GitHub also shows (NOTE, TIP, IMPORTANT, WARNING, CAUTION); ABSTRACT, INFO, SUCCESS, QUESTION, FAILURE, DANGER, BUG and EXAMPLE show only in GitQuire and Obsidian. Any other type, such as QUOTE or TODO, shows as a plain quote. For a section that folds, use a Toggle, not a foldable callout.',
  },
  {
    id: 'Toggle',
    registryName: 'Toggle',
    fallbackDisplayName: 'Toggle',
    description: 'Collapsible block: a title row that expands to show the content below it.',
    authoring: 'markdown',
    example: '<details>\n<summary>Section title</summary>\n\nHidden body content.\n\n</details>',
    guidance:
      'Write `<details>` with a `<summary>` and a blank line before the markdown body, so GitHub shows it too. For a heading title write `<summary><h2>Title</h2></summary>` (h1 to h3). Add `open` to start expanded. `<Toggle title="…">` is still read.',
  },
  {
    id: 'Mermaid',
    fallbackDisplayName: 'Mermaid diagram',
    description: 'Flowchart / sequence / class / state / ER / gantt / pie diagram.',
    authoring: 'markdown',
    example:
      '```mermaid\ngraph LR\n  A["Start (label with punctuation)"] --> B[End]\n```\n\n```mermaid\nsequenceDiagram\n    A->>B: request queued #59; retried\n    B-->>A: done\n```',
    guidance:
      'Write a ` ```mermaid ` fenced block — it renders as a themed diagram. Sharp edge 1: raw `;` and `#` END message/label text in sequence-family grammars — use commas, or the entity escapes `#59;` / `#35;`. Sharp edge 2: quote flowchart labels containing punctuation (`A["label (with) punctuation"]`). Feedback: parse failures come back as `warnings` entries (kind `mermaid-parse-error`) on write/edit — fix the fence and re-edit.',
  },
  {
    id: 'Math',
    registryName: 'Math',
    fallbackDisplayName: 'Math',
    description: 'LaTeX math, rendered with KaTeX.',
    authoring: 'markdown',
    example: 'Inline: $E = mc^2$\n\nBlock:\n\n$$\n\\int_0^1 x^2 \\, dx\n$$',
    guidance:
      'Write LaTeX in `$…$` (inline) or `$$…$$` (block) — GitQuire auto-promotes it to Math. `$` is live in ordinary prose too, so a currency pair like `Cost $5$ each` parses as math; write `` `$5` `` or `\\$5` to keep a literal dollar sign.',
  },
  {
    id: 'Highlight',
    fallbackDisplayName: 'Highlight',
    description: 'Marked / highlighted inline text.',
    authoring: 'markdown',
    example: 'The ==key phrase== stands out.',
    guidance:
      'Write `==text==` — GitQuire auto-promotes it to a highlight. `==` is live anywhere in prose, so to show a literal pair use an inline code span (`` `==x==` ``) or escape either side (`\\==x\\==`).',
  },
  {
    id: 'HiddenNote',
    fallbackDisplayName: 'Hidden note',
    description:
      'A note for authors, hidden from readers. Not a comment: comments are threads (see CommentThread).',
    authoring: 'markdown',
    example: '%%Not shown to readers.%%\n\n<!-- Also not shown to readers. -->',
    guidance:
      'Write `%%text%%` or `<!-- text -->` — both render hidden and are dropped from the clipboard. Because they are live in prose, an accidental pair HIDES the text between it; to show a literal pair use an inline code span (`` `%%x%%` ``) or escape either side (`\\%\\%x\\%\\%`).',
  },
  {
    id: 'TableOfContents',
    fallbackDisplayName: 'Table of contents',
    description: 'A list of the headings on the page, kept up to date as they change.',
    authoring: 'markdown',
    example: '<!-- toc -->',
    guidance:
      'Write `<!-- toc -->` on its own line where the list should go. GitQuire shows the headings there; GitHub and other readers hide it as a comment.',
  },
  {
    id: 'wiki-embed',
    fallbackDisplayName: 'Wiki embed',
    description: 'Embed an asset, or point at another document, by name.',
    authoring: 'markdown',
    example: '![[diagram.png]]\n\n![[document-name]]',
    guidance:
      'Write a `![[file]]` wiki-embed to show an uploaded image inline. A `![[document]]` embed of another page shows as a chip that opens it, not as its content; to show shared text in several pages use a mirror.',
  },
  {
    id: 'Tabs',
    registryName: 'Tabs',
    fallbackDisplayName: 'Tabs',
    description: 'Tabbed panels — a pill strip with one panel visible at a time.',
    authoring: 'jsx',
    example:
      '<Tabs>\n  <Tab label="First">First panel content.</Tab>\n  <Tab label="Second">Second panel content.</Tab>\n</Tabs>',
    guidance: 'Tabs has no markdown-native form — write the JSX directly.',
  },
  ...PAGE_FEATURE_FORMS,
];

interface AuthoringComponent {
  id: string;
  displayName: string;
  description: string;
  authoring: 'markdown' | 'jsx';
  example: string;
  guidance: string;
}

function buildComponents(): AuthoringComponent[] {
  const byName = new Map(getAgentCanonicalDescriptors().map((d) => [d.name, d]));
  return AUTHORING_FORMS.map((form) => {
    const descriptor = form.registryName ? byName.get(form.registryName) : undefined;
    return {
      id: form.id,
      displayName: descriptor?.displayName ?? descriptor?.name ?? form.fallbackDisplayName,
      description: form.description,
      authoring: form.authoring,
      example: form.example,
      guidance: form.guidance,
    };
  });
}

export function register(server: ServerInstance, _deps: GetAuthoringPaletteDeps): void {
  server.registerTool(
    'palette',
    {
      description: DESCRIPTION,
      inputSchema: InputSchema,
      outputSchema: OutputSchema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
      },
    },
    async (args: { components?: string[]; cwd?: string }) => {
      void args.cwd;
      const payload: {
        version: 1;
        components: ReturnType<typeof buildComponents>;
        embedPatterns: Array<{ id: string; title: string; description: string; snippet: string }>;
        tokens: Array<{ name: string; light: string; dark: string }>;
        componentDetails?: ComponentEntryFull[];
        notFound?: string[];
      } = {
        version: 1,
        components: buildComponents(),
        embedPatterns: PREVIEW_EMBED_STARTERS.map((s) => ({
          id: s.id,
          title: s.title,
          description: s.description,
          snippet: previewEmbedFence(s),
        })),
        tokens: PREVIEW_THEME_TOKENS.map((t) => ({ name: t.name, light: t.light, dark: t.dark })),
      };
      if (args.components && args.components.length > 0) {
        const byId = new Map(getAgentCanonicalDescriptors().map((d) => [d.name, d]));
        const details: ComponentEntryFull[] = [];
        const notFound: string[] = [];
        const seen = new Set<string>();
        for (const id of args.components) {
          if (seen.has(id)) continue;
          seen.add(id);
          const descriptor = byId.get(id);
          if (descriptor === undefined) {
            notFound.push(id);
            continue;
          }
          details.push(projectFull(descriptor));
        }
        payload.componentDetails = details;
        payload.notFound = notFound;
      }
      return textPlusStructured(JSON.stringify(payload, null, 2), payload);
    },
  );
}

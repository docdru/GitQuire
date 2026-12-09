import { type Config, type ConfigBinding, OKF_RULE_GROUPS, OKF_RULE_IDS } from '@gitquire/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { isLintPluginOffered } from '@/lib/gitquire/settings-visibility';
import { LINT_PLUGIN_META } from './lint-plugin-meta';
import { describedTextOf } from './settings-a11y.test-helper';

type WindowGlobals = { NodeFilter?: typeof NodeFilter };
type GlobalWithDomShims = typeof globalThis &
  WindowGlobals & { window?: WindowGlobals; ResizeObserver?: unknown };
const globalWithDomShims = globalThis as GlobalWithDomShims;
if (
  globalWithDomShims.NodeFilter === undefined &&
  globalWithDomShims.window?.NodeFilter !== undefined
) {
  globalWithDomShims.NodeFilter = globalWithDomShims.window.NodeFilter;
}
if (globalWithDomShims.ResizeObserver === undefined) {
  class NoopResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalWithDomShims.ResizeObserver = NoopResizeObserver;
}

let mockProjectConfig: Config | null = null;
let mockUserConfig: Config | null = null;
let mockProjectSynced = true;
let mockProjectBinding: ConfigBinding | null = null;
vi.doMock('@/lib/config-provider', () => ({
  useConfigContext: () => ({
    userBinding: null,
    userSynced: false,
    projectBinding: mockProjectBinding,
    projectLocalBinding: null,
    okignoreBinding: null,
    okignoreSynced: false,
    userConfig: mockUserConfig,
    projectConfig: mockProjectConfig,
    projectSynced: mockProjectSynced,
    projectLocalConfig: null,
    projectLocalSynced: false,
    merged: null,
  }),
}));

let mockProjectLintData: unknown = null;
const writeMarkdownlintRuleCalls: Array<[string, unknown]> = [];
function projectDataWithMarkdownlintRules(
  rules: Record<string, unknown>,
  configFile?: string,
): unknown {
  return {
    ...(configFile ? { configFile } : {}),
    effective: {
      enabled: true,
      plugins: {
        markdownlint: { enabled: true, rules },
      },
    },
  };
}
vi.doMock('@/editor/lint-config-client', () => ({
  emitLintConfigChanged: () => {},
  subscribeToLintConfigChanged: () => () => {},
  runLintAudit: async () => null,
  useDocLintConfig: () => ({ data: null }),
  useProjectLintConfig: () => ({ data: mockProjectLintData }),
  fetchEffectiveLintConfig: async () => null,
  writeMarkdownlintRule: async (ruleId: string, value: unknown) => {
    writeMarkdownlintRuleCalls.push([ruleId, value]);
    return { ok: true, response: mockProjectLintData };
  },
}));

interface ToastOptions {
  id?: string;
  description?: string;
  duration?: number;
  action?: { label: string; onClick: () => void };
}
interface CapturedToast extends ToastOptions {
  message: string;
}
const successToasts: CapturedToast[] = [];
const errorToasts: string[] = [];
vi.doMock('sonner', () => ({
  toast: {
    success: (message: string, options?: ToastOptions) => {
      successToasts.push({ message, ...options });
    },
    error: (message: string) => {
      errorToasts.push(message);
    },
  },
}));

const {
  ProjectPluginsManageSection,
  UserPluginsManageSection,
  MarkdownlintPluginSection,
  OkfPluginSection,
} = await import('./LintingSection');

interface SliceOverrides {
  markdownlint?: Record<string, unknown>;
  okf?: Record<string, unknown>;
}

function configWith(linter: SliceOverrides): Config {
  return {
    contentRules: {
      markdownlint: { enabled: true, ...linter.markdownlint },
      ...(linter.okf === undefined ? {} : { okf: { enabled: true, ...linter.okf } }),
    },
  } as unknown as Config;
}

function makeBinding(options: { ok?: boolean } = {}): {
  binding: ConfigBinding;
  calls: unknown[];
} {
  const calls: unknown[] = [];
  const ok = options.ok !== false;
  const binding = {
    current: () => ({}),
    patch: (patch: unknown) => {
      calls.push(patch);
      return ok
        ? { ok: true, value: { applied: [], effective: {} } }
        : { ok: false, error: { code: 'invalid' } };
    },
    subscribe: () => () => {},
  } as unknown as ConfigBinding;
  return { binding, calls };
}

function configWithNoPluginsEnabled(): Config {
  return { contentRules: {} } as unknown as Config;
}

beforeEach(() => {
  mockProjectConfig = configWith({});
  mockUserConfig = null;
  mockProjectSynced = true;
  mockProjectBinding = null;
  mockProjectLintData = null;
  writeMarkdownlintRuleCalls.length = 0;
  successToasts.length = 0;
  errorToasts.length = 0;
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ProjectPluginsManageSection', () => {
  test('renders the project plugin toggles and points project audits at the Problems panel', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);
    expect(screen.getByTestId('settings-plugin-toggle-markdownlint')).toBeDefined();
    expect(screen.queryByTestId('settings-plugin-toggle-theme')).toBeNull();
    expect(screen.queryByTestId('settings-linting-audit')).toBeNull();
    expect(screen.getByTestId('settings-plugins-audit-pointer').textContent).toContain(
      'Run a project audit from the Problems panel',
    );
    const list = screen.getByTestId('settings-plugins-list');
    const labelled = (badge: HTMLElement) => badge.closest('label')?.textContent ?? '';
    const tagged = within(list).queryAllByText('Beta').map(labelled).sort();
    const expected = LINT_PLUGIN_META.filter(isLintPluginOffered)
      .filter((plugin) => plugin.beta)
      .map((plugin) => plugin.label);
    expect(tagged).toHaveLength(expected.length);
    for (const label of expected) {
      expect(tagged.some((text) => text.includes(label))).toBe(true);
    }
    expect(tagged.some((text) => text.includes('markdownlint'))).toBe(false);
  });

  test('every plugin toggle is described by its own row description', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);

    expect(describedTextOf('settings-plugin-toggle-markdownlint')).toContain(
      'Common markdown issues',
    );
    expect(describedTextOf('settings-plugin-toggle-frontmatter')).toContain(
      'Validate document frontmatter',
    );
  });

  test('toggling a project plugin writes the per-plugin enabled patch', async () => {
    const { binding, calls } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);
    await userEvent.click(screen.getByTestId('settings-plugin-toggle-markdownlint'));
    expect(calls).toContainEqual({
      contentRules: { markdownlint: { enabled: false } },
    });
  });

  test('the OKF plugin is not offered in GitQuire', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);
    expect(screen.queryByTestId('settings-plugin-toggle-okf')).toBeNull();
  });

  test('enabling a plugin offers its settings panel, and the offer deep-links there', async () => {
    mockProjectConfig = configWithNoPluginsEnabled();
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);

    await userEvent.click(screen.getByTestId('settings-plugin-toggle-frontmatter'));

    expect(successToasts).toHaveLength(1);
    expect(successToasts[0]?.message).toBe('Frontmatter schemas enabled');
    successToasts[0]?.action?.onClick();
    expect(window.location.hash).toBe('#settings/plugin:frontmatter');
  });

  test('the notice carries a per-plugin id so repeat toggles replace rather than stack', async () => {
    mockProjectConfig = configWithNoPluginsEnabled();
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);

    await userEvent.click(screen.getByTestId('settings-plugin-toggle-frontmatter'));
    await userEvent.click(screen.getByTestId('settings-plugin-toggle-markdownlint'));

    expect(successToasts.map((toast) => toast.id)).toEqual([
      'plugin-enabled-frontmatter',
      'plugin-enabled-markdownlint',
    ]);
    expect(successToasts[0]?.description).toBe('Set it up on its own page under Plugins.');
    expect(successToasts[0]?.duration).toBe(8000);
  });

  test('disabling a plugin says nothing (nothing new to configure)', async () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);
    await userEvent.click(screen.getByTestId('settings-plugin-toggle-markdownlint'));
    expect(successToasts).toHaveLength(0);
  });

  test('a rejected write does not claim the plugin was enabled', async () => {
    mockProjectConfig = configWithNoPluginsEnabled();
    const { binding } = makeBinding({ ok: false });
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);
    await userEvent.click(screen.getByTestId('settings-plugin-toggle-frontmatter'));
    expect(successToasts).toHaveLength(0);
  });

  test('disables controls until the binding is ready', () => {
    mockProjectBinding = null;
    mockProjectSynced = false;
    render(<ProjectPluginsManageSection />);
    expect(
      (screen.getByTestId('settings-plugin-toggle-markdownlint') as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('UserPluginsManageSection', () => {
  test('renders only the user-scope Themes toggle, not project plugins', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<UserPluginsManageSection userBinding={null} />);
    expect(screen.getByTestId('settings-plugin-toggle-theme')).toBeDefined();
    expect(screen.queryByTestId('settings-plugin-toggle-markdownlint')).toBeNull();
  });

  test('every user-scope toggle is described by its row description, like the project rows', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<UserPluginsManageSection userBinding={null} />);

    expect(describedTextOf('settings-plugin-toggle-theme')).toContain(
      'A personal color-theme picker',
    );
  });

  test('the Themes toggle writes the user-scope enabled patch', async () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    const { binding: userBinding, calls: userCalls } = makeBinding();
    render(<UserPluginsManageSection userBinding={userBinding} />);
    await userEvent.click(screen.getByTestId('settings-plugin-toggle-theme'));
    expect(userCalls).toContainEqual({ appearance: { colorThemeEnabled: false } });
    expect(successToasts).toHaveLength(0);
  });

  test('re-enabling Themes offers its panel too (the user-scope plugin is not special-cased)', async () => {
    const { binding: userBinding } = makeBinding();
    mockUserConfig = { appearance: { colorThemeEnabled: false } } as unknown as Config;
    render(<UserPluginsManageSection userBinding={userBinding} />);

    await userEvent.click(screen.getByTestId('settings-plugin-toggle-theme'));

    expect(successToasts).toHaveLength(1);
    expect(successToasts[0]?.message).toBe('Themes enabled');
    successToasts[0]?.action?.onClick();
    expect(window.location.hash).toBe('#settings/plugin:theme');
  });
});

describe('MarkdownlintPluginSection', () => {
  test('renders the full-catalog rule browser', () => {
    mockProjectLintData = projectDataWithMarkdownlintRules({ default: true });
    render(
      <TooltipProvider>
        <MarkdownlintPluginSection />
      </TooltipProvider>,
    );
    expect(screen.getByTestId('settings-plugin-markdownlint')).toBeDefined();
    expect(screen.getByTestId('settings-linting-markdownlint-rules')).toBeDefined();
    expect(screen.getByTestId('markdownlint-rule-search')).toBeDefined();
    expect(screen.getByTestId('markdownlint-rule-row-MD001')).toBeDefined();
    expect(screen.getByTestId('settings-scope-badge-project')).toBeDefined();
    expect(screen.queryByTestId('settings-scope-badge-user')).toBeNull();
  });

  test('links its docs page from the panel header', () => {
    mockProjectLintData = projectDataWithMarkdownlintRules({ default: true });
    render(
      <TooltipProvider>
        <MarkdownlintPluginSection />
      </TooltipProvider>,
    );
    const docs = screen.getByTestId(
      'settings-plugin-markdownlint-title-docs-link',
    ) as HTMLAnchorElement;
    expect(docs.getAttribute('href')).toBe(
      'https://docdru.github.io/GitQuire/docs/advanced/content-rules/markdownlint',
    );
    expect(docs.getAttribute('aria-label')).toBe('Learn more about markdownlint');
  });

  test('names the project config file in the description when one is present', () => {
    mockProjectLintData = projectDataWithMarkdownlintRules({ MD010: false }, '.markdownlint.json');
    render(
      <TooltipProvider>
        <MarkdownlintPluginSection />
      </TooltipProvider>,
    );
    const rules = screen.getByTestId('settings-linting-markdownlint-rules');
    expect(rules.textContent).toContain('.markdownlint.json');
    expect(rules.textContent).toContain('governs linting');
  });
});

describe('OkfPluginSection', () => {
  function renderPanel() {
    render(
      <TooltipProvider>
        <OkfPluginSection />
      </TooltipProvider>,
    );
  }

  test('renders the okf plugin panel with its identity header and concise description', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    renderPanel();
    const panel = screen.getByTestId('settings-plugin-okf');
    expect(panel).toBeDefined();
    expect(within(panel).getByText('OKF')).toBeDefined();
    expect(screen.getByTestId('settings-scope-badge-project')).toBeDefined();
    expect(screen.queryByTestId('settings-scope-badge-user')).toBeNull();
    expect(panel.textContent).toContain(
      'Keeps your knowledge base aligned with the Open Knowledge Format.',
    );
  });

  test('the header carries the Beta tag and a link to the plugin docs', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    renderPanel();
    const panel = screen.getByTestId('settings-plugin-okf');
    expect(within(panel).getByText('Beta')).toBeDefined();
    const docsLink = screen.getByTestId('settings-plugin-okf-title-docs-link');
    expect(docsLink.getAttribute('href')).toBe(
      LINT_PLUGIN_META.find((plugin) => plugin.id === 'okf')?.docUrl,
    );
  });

  test('renders a switch per registered rule, all on when config says nothing', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    renderPanel();
    const list = screen.getByTestId('settings-okf-rules-list');
    for (const id of OKF_RULE_IDS) {
      const toggle = within(list).getByTestId(`settings-okf-rule-toggle-${id}`);
      expect(toggle.getAttribute('aria-checked')).toBe('true');
    }
    expect(screen.getByTestId('settings-plugin-okf').textContent).toContain(
      `${OKF_RULE_IDS.length}/${OKF_RULE_IDS.length} on`,
    );
  });

  test('rules render inside their declared group, and every rule is reachable through one', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    renderPanel();

    const seen: string[] = [];
    for (const group of OKF_RULE_GROUPS) {
      const block = screen.getByTestId(`settings-okf-rule-group-${group.id}`);
      for (const id of group.ids) {
        expect(within(block).getByTestId(`settings-okf-rule-toggle-${id}`)).toBeDefined();
        seen.push(id);
      }
      expect(block.textContent?.length ?? 0).toBeGreaterThan(group.ids.join('').length);
    }
    expect([...seen].sort()).toEqual([...OKF_RULE_IDS].sort());
    expect(new Set(seen).size).toBe(seen.length);
  });

  test('a rule set to false in config renders off, its siblings stay on', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    mockProjectConfig = configWith({ okf: { rules: { 'no-wiki-links': false } } });
    renderPanel();
    expect(
      screen.getByTestId('settings-okf-rule-toggle-no-wiki-links').getAttribute('aria-checked'),
    ).toBe('false');
    expect(
      screen.getByTestId('settings-okf-rule-toggle-index-shape').getAttribute('aria-checked'),
    ).toBe('true');
    expect(screen.getByTestId('settings-plugin-okf').textContent).toContain(
      `${OKF_RULE_IDS.length - 1}/${OKF_RULE_IDS.length} on`,
    );
  });

  test('turning a rule off sends that rule as false', async () => {
    const { binding, calls } = makeBinding();
    mockProjectBinding = binding;
    mockProjectConfig = configWith({ okf: { rules: { 'log-shape': false } } });
    renderPanel();
    await userEvent.click(screen.getByTestId('settings-okf-rule-toggle-index-shape'));
    expect(calls).toContainEqual({
      contentRules: { okf: { rules: { 'index-shape': false } } },
    });
  });

  test('turning a rule back on sends null, which deletes the key', async () => {
    const { binding, calls } = makeBinding();
    mockProjectBinding = binding;
    mockProjectConfig = configWith({ okf: { rules: { 'index-shape': false } } });
    renderPanel();
    await userEvent.click(screen.getByTestId('settings-okf-rule-toggle-index-shape'));
    expect(calls).toContainEqual({
      contentRules: { okf: { rules: { 'index-shape': null } } },
    });
  });

  test('rule switches are disabled until the config binding is ready', () => {
    mockProjectBinding = null;
    mockProjectSynced = false;
    renderPanel();
    const toggle = screen.getByTestId('settings-okf-rule-toggle-index-shape') as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
  });
});

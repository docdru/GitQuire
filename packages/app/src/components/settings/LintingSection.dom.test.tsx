import type { Config, ConfigBinding } from '@gitquire/core';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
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
vi.doMock('@/editor/lint-config-client', () => ({
  emitLintConfigChanged: () => {},
  subscribeToLintConfigChanged: () => () => {},
  runLintAudit: async () => null,
  useDocLintConfig: () => ({ data: null }),
  useProjectLintConfig: () => ({ data: mockProjectLintData }),
  fetchEffectiveLintConfig: async () => null,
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

const { ProjectPluginsManageSection, UserPluginsManageSection } = await import('./LintingSection');

interface SliceOverrides {
  frontmatter?: Record<string, unknown>;
}

function configWith(linter: SliceOverrides): Config {
  return {
    contentRules: {
      frontmatter: { enabled: true, ...linter.frontmatter },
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
    expect(screen.getByTestId('settings-plugin-toggle-frontmatter')).toBeDefined();
    expect(screen.queryByTestId('settings-plugin-toggle-theme')).toBeNull();
    expect(screen.queryByTestId('settings-linting-audit')).toBeNull();
    expect(screen.getByTestId('settings-plugins-audit-pointer').textContent).toContain(
      'Run a project audit from the Problems panel',
    );
    const list = screen.getByTestId('settings-plugins-list');
    const labelled = (badge: HTMLElement) => badge.closest('label')?.textContent ?? '';
    const tagged = within(list).queryAllByText('Beta').map(labelled).sort();
    const expected = LINT_PLUGIN_META.filter((plugin) => plugin.beta).map((plugin) => plugin.label);
    expect(tagged).toHaveLength(expected.length);
    for (const label of expected) {
      expect(tagged.some((text) => text.includes(label))).toBe(true);
    }
  });

  test('every plugin toggle is described by its own row description', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);

    expect(describedTextOf('settings-plugin-toggle-frontmatter')).toContain(
      'Validate document frontmatter',
    );
  });

  test('toggling a project plugin writes the per-plugin enabled patch', async () => {
    const { binding, calls } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);
    await userEvent.click(screen.getByTestId('settings-plugin-toggle-frontmatter'));
    expect(calls).toContainEqual({
      contentRules: { frontmatter: { enabled: false } },
    });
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
    await userEvent.click(screen.getByTestId('settings-plugin-toggle-frontmatter'));

    expect(successToasts.map((toast) => toast.id)).toEqual([
      'plugin-enabled-frontmatter',
      'plugin-enabled-frontmatter',
    ]);
    expect(successToasts[0]?.description).toBe('Set it up on its own page under Plugins.');
    expect(successToasts[0]?.duration).toBe(8000);
  });

  test('disabling a plugin says nothing (nothing new to configure)', async () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<ProjectPluginsManageSection />);
    await userEvent.click(screen.getByTestId('settings-plugin-toggle-frontmatter'));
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
      (screen.getByTestId('settings-plugin-toggle-frontmatter') as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe('UserPluginsManageSection', () => {
  test('renders only the user-scope Themes toggle, not project plugins', () => {
    const { binding } = makeBinding();
    mockProjectBinding = binding;
    render(<UserPluginsManageSection userBinding={null} />);
    expect(screen.getByTestId('settings-plugin-toggle-theme')).toBeDefined();
    expect(screen.queryByTestId('settings-plugin-toggle-frontmatter')).toBeNull();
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

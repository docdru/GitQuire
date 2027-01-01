import type { AiServer } from './ai-server.ts';

export const CHAT_PROVIDERS = ['claude', 'mistral', 'custom', 'own'] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

type ModelTier = 'balanced' | 'capable' | 'fast';

interface ChatModel {
  id: string;
  label: string;
  tier?: ModelTier;
}

export interface ProviderInfo {
  label: string;
  models: readonly ChatModel[];
  defaultModel: string;
  keyUrl?: string;
  limitsUrl?: string;
}

const BUILT_IN: Record<Exclude<ChatProvider, 'custom' | 'own'>, ProviderInfo> = {
  claude: {
    label: 'Claude (Anthropic)',
    models: [
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tier: 'balanced' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', tier: 'capable' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', tier: 'fast' },
    ],
    defaultModel: 'claude-sonnet-5-5',
    keyUrl: 'https://platform.claude.com/settings/keys',
    limitsUrl: 'https://platform.claude.com/settings/limits',
  },
  mistral: {
    label: 'Mistral (La Plateforme)',
    models: [
      { id: 'mistral-medium-latest', label: 'Mistral Medium', tier: 'balanced' },
      { id: 'mistral-large-latest', label: 'Mistral Large', tier: 'capable' },
      { id: 'mistral-small-latest', label: 'Mistral Small', tier: 'fast' },
    ],
    defaultModel: 'mistral-medium-latest',
    keyUrl: 'https://console.mistral.ai/api-keys',
    limitsUrl: 'https://admin.mistral.ai/organization/billing',
  },
};

export function isChatProvider(value: unknown): value is ChatProvider {
  return typeof value === 'string' && (CHAT_PROVIDERS as readonly string[]).includes(value);
}

export type AiServers = Partial<Record<'custom' | 'own', AiServer>>;

export function providerInfo(provider: ChatProvider, servers: AiServers): ProviderInfo | undefined {
  if (provider !== 'custom' && provider !== 'own') return BUILT_IN[provider];
  const aiServer = servers[provider];
  const first = aiServer?.models[0];
  if (aiServer === undefined || first === undefined) return undefined;
  return { label: aiServer.label, models: aiServer.models, defaultModel: first.id };
}

export function resolveModel(info: ProviderInfo, requested: unknown): string {
  if (typeof requested === 'string' && info.models.some((model) => model.id === requested)) {
    return requested;
  }
  return info.defaultModel;
}

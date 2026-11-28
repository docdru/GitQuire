import { DESKTOP_PRODUCTS } from './product.ts';

export const MCP_SERVER_NAME = DESKTOP_PRODUCTS.stable.mcpServerName;

export const SERVER_UNREACHABLE_ERROR_PREFIX = 'Server unreachable:';

export const SERVER_TIMEOUT_ERROR_PREFIX = 'Server timed out:';

export const OPEN_KNOWLEDGE_MCP_TOOLS = [
  'exec',
  'search',
  'history',
  'links',
  'config',
  'palette',
  'workspace',
  'preview_url',
  'share_link',
  'lint',
  'audit',
  'write',
  'edit',
  'delete',
  'move',
  'checkpoint',
  'restore_version',
] as const;

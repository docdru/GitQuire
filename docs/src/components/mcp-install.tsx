import Link from 'next/link';
import type { ReactNode } from 'react';
import type { SerializerApi } from '@/lib/mdx-serializer';

const CONNECTING_AGENTS_HREF = '/docs/gitquire/connect-ai';

interface McpInstallMarkdownApi extends Pick<SerializerApi, 'url'> {
  link(label: string, url: string): string;
}

export function mcpInstallMarkdown(editor: string, api: McpInstallMarkdownApi): string {
  return [
    `GitQuire runs on a server, so ${editor} connects to it as a remote MCP server: the server's address with \`/mcp/\` and the Git host's key at the end, such as \`https://wiki.example.org/mcp/github\`. See ${api.link('Connect AI', api.url(CONNECTING_AGENTS_HREF))} for the setup.`,
  ].join('\n');
}

export function McpInstall({ editor, children }: { editor: string; children?: ReactNode }) {
  return (
    <>
      <p>
        GitQuire runs on a server, so {editor} connects to it as a remote MCP server: the server's
        address with <code>/mcp/</code> and the Git host's key at the end, such as{' '}
        <code>https://wiki.example.org/mcp/github</code>. See{' '}
        <Link href={CONNECTING_AGENTS_HREF}>Connect AI</Link> for the setup.
      </p>
      {children}
    </>
  );
}

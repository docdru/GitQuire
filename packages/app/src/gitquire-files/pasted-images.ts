import { isManagedArtifactDocName } from '@gitquire/core/constants/cc1';
import { plural, t } from '@lingui/core/macro';
import { toast } from 'sonner';
import { getSharedMarkdownManager } from '@/editor/utils/md-singleton';
import { downloadPageImages } from './download-images';

const OFFER_DURATION_MS = 20_000;
const IMAGE_COMPONENTS = new Set(['img', 'Image', 'CommonMarkImage']);

const offered = new Map<string, Set<string>>();

interface ContentNode {
  type?: unknown;
  url?: unknown;
  name?: unknown;
  attributes?: ReadonlyArray<{ name?: unknown; value?: unknown }>;
  attrs?: Record<string, unknown> | null;
  children?: readonly unknown[];
  content?: readonly unknown[];
}

function imageAddress({ type, url, name, attributes, attrs }: ContentNode): unknown {
  if (type === 'image') return url ?? attrs?.src;
  if (IMAGE_COMPONENTS.has(String(name))) {
    return attributes?.find((attribute) => attribute.name === 'src')?.value;
  }
  if (!IMAGE_COMPONENTS.has(String(attrs?.componentName))) return undefined;
  return (attrs?.props as Record<string, unknown> | undefined)?.src;
}

export function webImagesInContent(content: unknown): string[] {
  const urls = new Set<string>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    const node = value as ContentNode;
    const address = imageAddress(node);
    if (typeof address === 'string' && /^(?:https?:)?\/\//i.test(address)) urls.add(address);
    for (const child of node.children ?? node.content ?? []) visit(child);
  };
  visit(content);
  return [...urls];
}

export function offerPastedMarkdownImages(markdown: string, docName: string): void {
  if (!/!\[|<img\b/i.test(markdown)) return;
  let content: unknown;
  try {
    content = getSharedMarkdownManager().parseToMdast(markdown);
  } catch (err) {
    console.warn('[pasted-images] could not read the pasted Markdown:', err);
    return;
  }
  offerPastedImages(content, docName);
}

export function offerPastedImages(content: unknown, docName: string | null | undefined): void {
  if (!docName || isManagedArtifactDocName(docName)) return;
  const pasted = webImagesInContent(content);
  if (pasted.length === 0) return;
  const urls = new Set([...(offered.get(docName) ?? []), ...pasted]);
  offered.set(docName, urls);
  const forget = () => {
    if (offered.get(docName) === urls) offered.delete(docName);
  };
  const question = plural(urls.size, {
    one: 'Download the pasted image?',
    other: 'Download the # pasted images?',
  });
  toast(question, {
    id: `pasted-images-${docName}`,
    description: t`They stay on the original website until you save them in this wiki.`,
    duration: OFFER_DURATION_MS,
    onDismiss: forget,
    onAutoClose: forget,
    action: {
      label: t`Download`,
      onClick: () => {
        forget();
        void downloadPageImages(docName, [...urls]);
      },
    },
  });
}

import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';

export type SlashGroupKey = 'text' | 'lists' | 'structure' | 'pages' | 'media' | 'advanced';

export const SLASH_GROUPS: readonly { key: SlashGroupKey; label: MessageDescriptor }[] = [
  { key: 'text', label: msg`Text` },
  { key: 'lists', label: msg`Lists` },
  { key: 'structure', label: msg`Structure` },
  { key: 'pages', label: msg`Pages and people` },
  { key: 'media', label: msg`Media and files` },
  { key: 'advanced', label: msg`Advanced` },
];

export const SLASH_GROUP_ORDER: readonly string[] = SLASH_GROUPS.map((group) => group.key);

export function slashGroupLabel(key: string): MessageDescriptor | undefined {
  return SLASH_GROUPS.find((group) => group.key === key)?.label;
}

const DESCRIPTOR_GROUPS: Readonly<Record<string, SlashGroupKey>> = {
  Callout: 'structure',
  Toggle: 'structure',
  Tabs: 'structure',
  Mirror: 'pages',
  MirrorSource: 'pages',
  img: 'media',
  video: 'media',
  audio: 'media',
  PdfEmbed: 'media',
  File: 'media',
  Excalidraw: 'media',
  Embed: 'media',
  Math: 'advanced',
  MermaidFence: 'advanced',
  HtmlAlignBlock: 'advanced',
};

export function slashGroupForDescriptor(name: string): SlashGroupKey {
  return DESCRIPTOR_GROUPS[name] ?? 'advanced';
}

import { Trans, useLingui } from '@lingui/react/macro';
import type { JSONContent } from '@tiptap/core';
import { EditorContent, useEditor } from '@tiptap/react';
import { ChevronLeft, ChevronRight, Link2, Maximize, Minimize, X } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useLiveDocText } from '@/editor/components/live-doc-pool';
import { setEditorDocName } from '@/editor/extensions/doc-context';
import { scopeExtensionsToDocument } from '@/editor/extensions/shared';
import { getSharedMarkdownManager } from '@/editor/utils/md-singleton';
import { closePresentation, presentationLink } from '@/gitquire-presentation/presentation-route';
import { splitIntoSlides } from '@/gitquire-presentation/split-slides';
import { diffExtensions } from '@/lib/rendered-diff/diff-extensions';
import { scheduleClipboardWrite } from '@/lib/share/clipboard-adapter';

export const SLIDE_BASE_WIDTH = 760;
const SLIDE_MAX_SCALE = 2.4;
const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter']);
const PREVIOUS_KEYS = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace']);
const INTERACTIVE_SELECTOR = 'a, button, input, textarea, select, summary, [role="button"]';

export function nextSlideIndexForKey(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (NEXT_KEYS.has(key)) return Math.min(index + 1, count - 1);
  if (PREVIOUS_KEYS.has(key)) return Math.max(index - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

export function fitSlideScale(
  viewport: { width: number; height: number },
  slideHeight: number,
): number {
  if (viewport.width <= 0 || viewport.height <= 0) return 1;
  const byWidth = viewport.width / SLIDE_BASE_WIDTH;
  const byHeight = slideHeight > 0 ? viewport.height / slideHeight : byWidth;
  return Math.max(0.1, Math.min(byWidth, byHeight, SLIDE_MAX_SCALE));
}

function useElementSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setSize({ width: element.offsetWidth, height: element.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function SlideCanvas({ docName, slide }: { docName: string; slide: JSONContent }) {
  const editor = useEditor(
    {
      editable: false,
      extensions: scopeExtensionsToDocument(diffExtensions, docName),
      content: slide,
      onBeforeCreate: ({ editor }) => setEditorDocName(editor, docName),
    },
    [docName],
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.commands.setContent(slide, { emitUpdate: false });
  }, [editor, slide]);

  const [portalTarget] = useState(() => {
    const element = document.createElement('div');
    element.style.display = 'contents';
    return element;
  });
  const portalSlotRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const slot = portalSlotRef.current;
    if (!slot) return;
    slot.appendChild(portalTarget);
    return () => {
      if (portalTarget.parentNode === slot) slot.removeChild(portalTarget);
    };
  }, [portalTarget]);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const viewport = useElementSize(viewportRef);
  const content = useElementSize(contentRef);
  const scale = fitSlideScale(viewport, content.height);

  return (
    <div
      ref={viewportRef}
      className="flex min-h-0 flex-1 items-center justify-center overflow-hidden"
      data-testid="presentation-viewport"
    >
      <div
        ref={contentRef}
        className="tiptap-editor shrink-0 origin-center [&_.ProseMirror]:outline-none"
        style={{ width: SLIDE_BASE_WIDTH, transform: `scale(${scale})` }}
        data-testid="presentation-slide"
      >
        <div ref={portalSlotRef} style={{ display: 'contents' }} />
      </div>
      {createPortal(
        // oxlint-disable-next-line gq/no-unportaled-editor-content -- portaled site — view.dom parent is the exclusively-owned portalTarget per the H6 contract (PRECEDENTS.md #44)
        <EditorContent editor={editor} className="tiptap-editor-portal-content" />,
        portalTarget,
      )}
    </div>
  );
}

function useFullscreen(target: React.RefObject<HTMLElement | null>) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setIsFullscreen(document.fullscreenElement !== null);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  const toggle = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    target.current?.requestFullscreen?.().catch(() => {});
  };
  return { isFullscreen, toggle };
}

export function PresentationView({ docName }: { docName: string }) {
  const { t } = useLingui();
  const live = useLiveDocText(docName);
  const text = live.kind === 'ready' ? live.text : '';
  const deck = splitIntoSlides(text, getSharedMarkdownManager());
  const count = deck.slides.length;
  const [requestedIndex, setIndex] = useState(0);
  const index = Math.min(requestedIndex, Math.max(count - 1, 0));
  const slide = deck.slides[index] ?? null;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fullscreen = useFullscreen(rootRef);
  const title = docName.split('/').pop() ?? docName;

  useEffect(() => {
    const root = rootRef.current;
    root?.focus();
    if (root?.requestFullscreen && !document.fullscreenElement) {
      root.requestFullscreen().catch(() => {});
    }
    return () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  const goTo = (next: number) => setIndex(Math.max(0, Math.min(next, Math.max(count - 1, 0))));

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePresentation();
      return;
    }
    if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      fullscreen.toggle();
      return;
    }
    const activatesTarget = event.key === ' ' || event.key === 'Enter';
    if (activatesTarget && (event.target as HTMLElement).closest(INTERACTIVE_SELECTOR)) return;
    const next = nextSlideIndexForKey(event.key, index, count);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    goTo(next);
  };

  const handleKey = useEffectEvent(onKeyDown);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKey(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest(INTERACTIVE_SELECTOR)) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const onLeftThird = event.clientX - bounds.left < bounds.width / 3;
    goTo(onLeftThird ? index - 1 : index + 1);
  };

  const copyLink = () => {
    void scheduleClipboardWrite(presentationLink(docName))
      .then(() => toast.success(t`Copied presentation link`))
      .catch(() => toast.error(t`Could not copy the link`));
  };

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t`Presenting ${title}`}
      tabIndex={-1}
      className="group/presentation fixed inset-0 z-[1000] flex flex-col bg-background text-foreground outline-none"
      data-testid="presentation-view"
    >
      <div
        role="presentation"
        onClick={onClick}
        className="flex min-h-0 flex-1 flex-col px-[4vw] py-[4vh]"
        data-testid="presentation-stage"
      >
        {slide ? (
          <SlideCanvas docName={docName} slide={slide} />
        ) : (
          <div className="flex flex-1 items-center justify-center text-muted-foreground">
            {live.kind === 'loading' ? (
              <Trans>Loading</Trans>
            ) : live.kind === 'unreachable' || live.kind === 'at-capacity' ? (
              <Trans>This page could not be loaded.</Trans>
            ) : (
              <Trans>This page is empty.</Trans>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 px-4 pb-3 opacity-30 transition-opacity focus-within:opacity-100 group-hover/presentation:opacity-100">
        <span className="truncate text-sm text-muted-foreground">{title}</span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => goTo(index - 1)}
            disabled={index === 0}
            aria-label={t`Previous slide`}
            data-testid="presentation-previous"
          >
            <ChevronLeft />
          </Button>
          <span
            className="min-w-16 text-center text-sm tabular-nums text-muted-foreground"
            data-testid="presentation-counter"
          >
            {count === 0 ? '0 / 0' : `${index + 1} / ${count}`}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => goTo(index + 1)}
            disabled={index >= count - 1}
            aria-label={t`Next slide`}
            data-testid="presentation-next"
          >
            <ChevronRight />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={copyLink}
            aria-label={t`Copy presentation link`}
            data-testid="presentation-copy-link"
          >
            <Link2 />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={fullscreen.toggle}
            aria-label={fullscreen.isFullscreen ? t`Exit full screen` : t`Full screen`}
            data-testid="presentation-fullscreen"
          >
            {fullscreen.isFullscreen ? <Minimize /> : <Maximize />}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={closePresentation}
            aria-label={t`Stop presenting`}
            data-testid="presentation-close"
          >
            <X />
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

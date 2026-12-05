import { useLingui } from '@lingui/react/macro';
import { TextSelection } from '@tiptap/pm/state';
import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useJsxComponentHost } from './jsx-host-context.tsx';
import { resolveLucideIcon } from './lucide-icon-allowlist.ts';

export const TOGGLE_FOCUS_TITLE_EVENT = 'gq-toggle-focus-title';

const TOGGLE_HEADINGS = ['none', '1', '2', '3'] as const;
type ToggleHeading = (typeof TOGGLE_HEADINGS)[number];

function toggleHeading(value: unknown): ToggleHeading {
  return TOGGLE_HEADINGS.includes(value as ToggleHeading) ? (value as ToggleHeading) : 'none';
}

interface ToggleProps {
  title?: string;
  defaultOpen?: boolean;
  icon?: string;
  description?: string;
  id?: string;
  name?: string;
  heading?: string;
  summaryHtml?: string;
  children?: React.ReactNode;
}

export function Toggle(props: ToggleProps) {
  const { t } = useLingui();
  const host = useJsxComponentHost();
  const setProp = host?.setProp ?? null;
  const IconOverride = resolveLucideIcon(props.icon);
  const heading = toggleHeading(props.heading);
  const title = props.title ?? '';
  const canStyleTitle = host?.hasProp('heading') ?? false;
  const titleIsMarkup = Boolean(props.summaryHtml) || (!canStyleTitle && /[<&]/.test(title));

  const [open, setOpen] = useState(props.defaultOpen === true);
  const [draft, setDraft] = useState(title);
  const editingRef = useRef(false);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const bodyId = useId();

  useEffect(() => {
    setOpen(props.defaultOpen === true);
  }, [props.defaultOpen]);

  useEffect(() => {
    if (!editingRef.current) setDraft(title);
  }, [title]);

  useEffect(() => {
    if (!root) return;
    const focusTitle = () => {
      setOpen(true);
      inputRef.current?.focus();
    };
    root.addEventListener(TOGGLE_FOCUS_TITLE_EVENT, focusTitle);
    return () => root.removeEventListener(TOGGLE_FOCUS_TITLE_EVENT, focusTitle);
  }, [root]);

  const focusBody = () => {
    if (!host) return;
    setOpen(true);
    requestAnimationFrame(() => {
      const { editor } = host;
      if (editor.isDestroyed) return;
      const pos = host.getPos();
      if (pos === undefined) return;
      const node = editor.state.doc.nodeAt(pos);
      if (!node) return;
      let tr = editor.state.tr;
      if (node.childCount === 0) {
        tr = tr.insert(pos + 1, editor.state.schema.nodes.paragraph.create());
      }
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)));
      editor.view.dispatch(tr.scrollIntoView());
      editor.view.focus();
    });
  };

  const commitTitle = (value: string) => {
    setDraft(value);
    setProp?.('title', value === '' ? undefined : value);
  };

  const leaveTitle = () => {
    inputRef.current?.blur();
    if (!host) return;
    const { editor } = host;
    if (editor.isDestroyed) return;
    const pos = host.getPos();
    const node = pos === undefined ? null : editor.state.doc.nodeAt(pos);
    if (pos === undefined || !node) {
      editor.view.focus();
      return;
    }
    const after = editor.state.doc.resolve(
      Math.min(pos + node.nodeSize, editor.state.doc.content.size),
    );
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(after)));
    editor.view.focus();
  };

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      focusBody();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      leaveTitle();
    }
  };

  const headingLabels: Record<ToggleHeading, string> = {
    none: t`Text`,
    '1': t`Heading 1`,
    '2': t`Heading 2`,
    '3': t`Heading 3`,
  };

  const chevron = <ChevronRight size={14} className="toggle-chevron" aria-hidden="true" />;
  const icon = IconOverride ? (
    <IconOverride size={16} className="toggle-icon" aria-hidden="true" />
  ) : null;
  const description = props.description ? (
    <span className="toggle-description">{props.description}</span>
  ) : null;

  if (!setProp) {
    return (
      <details
        ref={setRoot}
        className="toggle-block"
        data-toggle-icon={IconOverride ? 'custom' : undefined}
        data-toggle-heading={heading}
        open={open}
        onToggle={(e) => setOpen(e.currentTarget.open)}
        id={props.id}
        name={props.name}
      >
        <summary
          className="toggle-summary"
          contentEditable={false}
          onClick={(e) => {
            e.preventDefault();
            setOpen((value) => !value);
          }}
        >
          {chevron}
          {icon}
          <span className="toggle-title-group">
            <span className="toggle-title">{title || t`Toggle`}</span>
            {description}
          </span>
        </summary>
        <div className="toggle-body">{props.children}</div>
      </details>
    );
  }

  return (
    <div
      ref={setRoot}
      className="toggle-block"
      data-toggle-icon={IconOverride ? 'custom' : undefined}
      data-toggle-heading={heading}
      data-open={open ? 'true' : 'false'}
      data-toggle-title={title}
      id={props.id}
    >
      <div className="toggle-summary" contentEditable={false}>
        <button
          type="button"
          className="toggle-chevron-button"
          aria-expanded={open}
          aria-controls={bodyId}
          aria-label={open ? t`Collapse` : t`Expand`}
          onClick={() => setOpen((value) => !value)}
        >
          {chevron}
        </button>
        {icon}
        <span className="toggle-title-group">
          {titleIsMarkup ? (
            <span className="toggle-title">{title}</span>
          ) : (
            <input
              ref={inputRef}
              type="text"
              className="toggle-title toggle-title-input"
              value={draft}
              placeholder={t`Toggle title`}
              aria-label={t`Toggle title`}
              spellCheck
              onFocus={() => {
                editingRef.current = true;
              }}
              onBlur={() => {
                editingRef.current = false;
                setDraft(title);
              }}
              onChange={(e) => commitTitle(e.target.value)}
              onKeyDown={handleTitleKeyDown}
            />
          )}
          {description}
        </span>
        {canStyleTitle && !props.summaryHtml && (
          <select
            className="toggle-style-select"
            aria-label={t`Title style`}
            value={heading}
            onChange={(e) => {
              const next = toggleHeading(e.target.value);
              setProp('heading', next === 'none' ? undefined : next);
            }}
          >
            {TOGGLE_HEADINGS.map((value) => (
              <option key={value} value={value}>
                {headingLabels[value]}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="toggle-body" id={bodyId}>
        {props.children}
      </div>
    </div>
  );
}

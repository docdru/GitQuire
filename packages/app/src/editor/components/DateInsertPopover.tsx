import { useLingui } from '@lingui/react/macro';
import type { Editor } from '@tiptap/react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import {
  addDays,
  DATE_PICKER_OPEN_EVENT,
  type DatePickerOpenDetail,
  dateTextFor,
  isoDate,
  nextMonday,
} from '@/editor/slash-command/date-picker-event';

export function insertDateAtCaret(editor: Editor, date: string): void {
  if (editor.isDestroyed) return;
  const text = dateTextFor(editor.state, date);
  editor.chain().focus().insertContent({ type: 'text', text }).run();
}

interface OpenState {
  editor: Editor;
  left: number;
  top: number;
  bottom: number;
}

export function DateInsertPopover() {
  const { t } = useLingui();
  const [state, setState] = useState<OpenState | null>(null);
  const [value, setValue] = useState('');

  useEffect(() => {
    function onOpen(event: Event): void {
      const detail = (event as CustomEvent<DatePickerOpenDetail>).detail;
      if (!detail?.editor || detail.editor.isDestroyed) return;
      let coords: { left: number; top: number; bottom: number };
      try {
        coords = detail.editor.view.coordsAtPos(detail.editor.state.selection.from);
      } catch {
        return;
      }
      setValue(isoDate(new Date()));
      setState({
        editor: detail.editor,
        left: coords.left,
        top: coords.top,
        bottom: coords.bottom,
      });
    }
    document.addEventListener(DATE_PICKER_OPEN_EVENT, onOpen);
    return () => document.removeEventListener(DATE_PICKER_OPEN_EVENT, onOpen);
  }, []);

  if (!state) return null;

  function choose(date: string): void {
    if (!state) return;
    const { editor } = state;
    setState(null);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) insertDateAtCaret(editor, date);
  }

  function close(refocus: boolean): void {
    if (!state) return;
    const { editor } = state;
    setState(null);
    if (refocus && !editor.isDestroyed) editor.commands.focus();
  }

  const today = new Date();
  const quick: { label: string; date: string }[] = [
    { label: t`Today`, date: isoDate(today) },
    { label: t`Tomorrow`, date: isoDate(addDays(today, 1)) },
    { label: t`Next Monday`, date: isoDate(nextMonday(today)) },
    { label: t`In a week`, date: isoDate(addDays(today, 7)) },
  ];

  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) close(false);
      }}
    >
      <PopoverAnchor asChild>
        <span
          aria-hidden
          data-testid="date-picker-anchor"
          className="pointer-events-none fixed"
          style={{ left: state.left, top: state.top, height: state.bottom - state.top }}
        />
      </PopoverAnchor>
      <PopoverContent
        className="flex w-60 flex-col gap-2 p-2"
        align="start"
        aria-label={t`Insert a date`}
        data-testid="date-picker-popover"
        onEscapeKeyDown={() => close(true)}
        onInteractOutside={() => close(false)}
      >
        <form
          className="flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            choose(value);
          }}
        >
          <Input
            type="date"
            aria-label={t`Date`}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoFocus
          />
          <Button type="submit" size="sm">
            {t`Insert`}
          </Button>
        </form>
        <div className="grid grid-cols-2 gap-1">
          {quick.map((item) => (
            <Button
              key={item.label}
              type="button"
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => choose(item.date)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

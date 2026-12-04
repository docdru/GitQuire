import { useLingui } from '@lingui/react/macro';
import { FileText } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { MentionItem } from './mention-items';
import { PersonOption } from './PersonOption';

export function PeopleSuggestionMenu({
  items,
  selectedIndex,
  onSelect,
  onHover,
}: {
  items: readonly MentionItem[];
  selectedIndex: number;
  onSelect: (item: MentionItem) => void;
  onHover: (index: number) => void;
}) {
  const { t } = useLingui();
  const listId = useId();
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const option = containerRef.current?.querySelectorAll('[role="option"]').item(selectedIndex);
    option?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  if (items.length === 0) return null;
  const firstPage = items.findIndex((item) => item.kind === 'page');
  return (
    <div
      ref={containerRef}
      role="listbox"
      aria-label={t`People and pages`}
      aria-activedescendant={`${listId}-${selectedIndex}`}
      tabIndex={-1}
      className="w-64 overflow-y-auto subtle-scrollbar rounded-lg border bg-popover p-1 shadow-md"
      style={{ maxHeight: 'var(--suggestion-menu-max-height, 40vh)' }}
      onMouseDown={(event) => event.preventDefault()}
      data-testid="people-suggestion"
    >
      {items.map((item, index) =>
        item.kind === 'person' ? (
          <PersonOption
            key={`person-${item.person.login}`}
            id={`${listId}-${index}`}
            person={item.person}
            selected={index === selectedIndex}
            onPick={() => onSelect(item)}
            onHover={() => onHover(index)}
          />
        ) : (
          <div key={`page-${item.page.docName}`}>
            {index === firstPage ? (
              <div className="px-2 pt-2 pb-1 text-muted-foreground text-xs" aria-hidden="true">
                {t`Pages`}
              </div>
            ) : null}
            <Button
              variant="ghost"
              id={`${listId}-${index}`}
              type="button"
              role="option"
              aria-selected={index === selectedIndex}
              data-testid={`mention-page-${item.page.docName}`}
              className={cn(
                'h-auto w-full justify-start gap-2 rounded-md px-2 py-1.5 text-start font-normal',
                index === selectedIndex && 'bg-accent text-accent-foreground',
              )}
              onMouseDown={(event) => {
                event.preventDefault();
                onSelect(item);
              }}
              onPointerMove={() => onHover(index)}
            >
              <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{item.page.title}</span>
            </Button>
          </div>
        ),
      )}
    </div>
  );
}

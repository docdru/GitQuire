import { doneTaskParts, openTaskParts } from '@/lib/gitquire/task-resolution';

export function ActionItemText({ text, done }: { text: string; done: boolean }) {
  if (!done) {
    return (
      <>
        {openTaskParts(text).map((part) => {
          const slice = text.slice(part.from, part.to);
          if (!part.mention) return <span key={`text:${part.from}`}>{slice}</span>;
          return (
            <span
              key={`mention:${part.from}`}
              className="gq-mention-solid font-medium text-primary"
              data-mention="task"
            >
              {slice}
            </span>
          );
        })}
      </>
    );
  }
  return (
    <>
      {doneTaskParts(text).map((part) => {
        const slice = text.slice(part.from, part.to);
        const key = `${part.kind}:${part.from}`;
        if (part.kind === 'done') {
          return (
            <span key={key} className="text-muted-foreground line-through">
              {slice}
            </span>
          );
        }
        if (part.kind === 'mention') {
          return (
            <span key={key} className="font-medium text-primary" data-mention="task-done">
              {slice}
            </span>
          );
        }
        if (part.kind === 'arrow') {
          return (
            <span key={key} className="text-primary">
              {part.from > 0 ? ' →' : '→'}
            </span>
          );
        }
        return (
          <span key={key} className="text-foreground">
            {slice}
          </span>
        );
      })}
    </>
  );
}

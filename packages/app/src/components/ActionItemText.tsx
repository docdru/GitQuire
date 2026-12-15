import { doneTaskParts } from '@/lib/gitquire/task-resolution';

export function ActionItemText({ text, done }: { text: string; done: boolean }) {
  if (!done) return <>{text}</>;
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
            <span key={key} className="text-muted-foreground">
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

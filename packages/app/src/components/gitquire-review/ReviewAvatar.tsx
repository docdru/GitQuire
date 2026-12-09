import { cn } from '@/lib/utils';

function initials(label: string): string {
  const words = label
    .replace(/^@/, '')
    .split(/[\s._-]+/)
    .filter((word) => word !== '');
  const first = words[0] ?? '?';
  const second = words[1];
  return (second === undefined ? first.slice(0, 2) : `${first[0]}${second[0]}`).toUpperCase();
}

function hue(login: string): number {
  let hash = 0;
  for (const char of login.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

export function ReviewAvatar({
  login,
  name,
  className,
}: {
  login: string;
  name?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-5 shrink-0 items-center justify-center rounded-full font-semibold text-[0.6rem] text-white',
        className,
      )}
      style={{ backgroundColor: `hsl(${hue(login)} 55% 42%)` }}
    >
      {initials(name ?? login)}
    </span>
  );
}

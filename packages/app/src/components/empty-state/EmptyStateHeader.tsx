interface EmptyStateHeaderProps {
  readonly title: string;
  readonly subtitle?: string;
}

export function EmptyStateHeader({ title, subtitle }: EmptyStateHeaderProps) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-2xl font-light tracking-tighter text-balance">{title}</h2>
      {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
    </div>
  );
}

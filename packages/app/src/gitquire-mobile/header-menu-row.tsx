import { createContext, type ReactNode, use } from 'react';

interface HeaderMenuRow {
  readonly closeMenu: () => void;
}

const HeaderMenuRowContext = createContext<HeaderMenuRow | null>(null);

export const HEADER_MENU_ROW_CLASS =
  'relative h-11 w-full justify-start gap-3 px-3 font-normal text-foreground text-sm [&>svg]:size-4';

export function HeaderMenuRows({
  closeMenu,
  children,
}: {
  readonly closeMenu: () => void;
  readonly children: ReactNode;
}) {
  return (
    <HeaderMenuRowContext value={{ closeMenu }}>
      <div data-header-menu-rows="" className="flex w-full flex-col">
        {children}
      </div>
    </HeaderMenuRowContext>
  );
}

export function useHeaderMenuRow(): HeaderMenuRow | null {
  return use(HeaderMenuRowContext);
}

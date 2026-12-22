import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import type { MeResponse } from '@ahal/contracts';


import { InstallationSwitcher } from './InstallationSwitcher';
import { RepoSwitcher } from './RepoSwitcher';
import { ThemeToggle } from './ThemeToggle';
import { UserMenu } from './UserMenu';

import { Delayed } from '@/components/common/Delayed';
import { Skeleton } from '@/components/ui/skeleton';

function TopBarFrame({ children }: { children: ReactNode }) {
  return (
    <header className="bg-background/95 sticky top-0 z-40 border-b backdrop-blur">
      <div className="mx-auto flex h-14 max-w-screen-2xl items-center gap-2 px-4">{children}</div>
    </header>
  );
}

function Logo() {
  return (
    <Link to="/repos" className="mr-2 text-lg font-bold tracking-tight">
      AHAL
    </Link>
  );
}

/** Top bar (spec §7) + page area. */
export function AppShell({ me, children }: { me: MeResponse; children: ReactNode }) {
  return (
    <div className="min-h-svh">
      <TopBarFrame>
        <Logo />
        <nav aria-label="Workspace" className="flex min-w-0 shrink items-center gap-2">
          <InstallationSwitcher installations={me.installations} />
          <RepoSwitcher />
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <ThemeToggle />
          <UserMenu user={me.user} />
        </div>
      </TopBarFrame>
      <main id="main" tabIndex={-1} className="mx-auto max-w-screen-2xl px-4 py-6 outline-none">
        {children}
      </main>
    </div>
  );
}

/** Shell skeleton while `/me` loads (spec §5.5). */
export function ShellSkeleton() {
  return (
    <Delayed>
    <div className="min-h-svh" role="status" aria-label="Loading">
      <TopBarFrame>
        <span className="mr-2 text-lg font-bold tracking-tight">AHAL</span>
        <Skeleton className="h-8 w-40" />
        <div className="ml-auto flex gap-2">
          <Skeleton className="size-8 rounded-full" />
          <Skeleton className="size-8 rounded-full" />
        </div>
      </TopBarFrame>
      <div className="mx-auto max-w-screen-2xl space-y-4 px-4 py-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-40" />
      </div>
    </div>
    </Delayed>
  );
}

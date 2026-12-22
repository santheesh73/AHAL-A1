import { LogOut } from 'lucide-react';

import type { MeResponse } from '@ahal/contracts';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useLogout } from '@/features/auth/hooks/useLogout';
import { ANALYTICS } from '@/lib/analytics';

export function UserMenu({ user }: { user: MeResponse['user'] }) {
  const logout = useLogout();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="rounded-full">
          <img src={user.avatarUrl} alt="" className="size-7 rounded-full" />
          <span className="sr-only">Account menu for {user.githubLogin}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>
          <span className="block">{user.name ?? user.githubLogin}</span>
          <span className="text-muted-foreground block text-xs font-normal">
            @{user.githubLogin}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={logout.isPending}
          data-analytics={ANALYTICS.signOut}
          onSelect={() => logout.mutate()}
        >
          <LogOut aria-hidden="true" />
          Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

import { Link } from '@tanstack/react-router';
import { Globe, Lock } from 'lucide-react';

import { BackfillProgress } from './BackfillProgress';

import { RelativeTime } from '@/components/common/RelativeTime';
import { TierBadge } from '@/components/common/TierBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { isBackfilling } from '@/features/repos/hooks/useRepos';
import { formatCount } from '@/lib/format';
import type { Schemas } from '@/lib/types';

type Repo = Schemas['Repo'];

/**
 * S2 table, rows in API order. The whole row is clickable through a stretched link: the repo name's
 * `::after` covers the row (`relative` on the `<tr>`), so there is no click handler to duplicate for
 * the keyboard. Controls inside a row (the failed-status tooltip) sit above it with `z-10`.
 */
export function RepoTable({ repos }: { repos: Repo[] }) {
  const indexing = repos.filter(isBackfilling).length;
  return (
    <>
      {/* Polling updates progress in place; announce the count so the change is not silent (spec §12). */}
      <p className="sr-only" aria-live="polite" role="status">
        {indexing > 0
          ? `Indexing history for ${formatCount(indexing)} ${indexing === 1 ? 'repository' : 'repositories'}`
          : ''}
      </p>
      <Table aria-label="Repositories">
        <TableHeader>
          <TableRow>
            <TableHead>Repository</TableHead>
            <TableHead className="hidden sm:table-cell">History</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="hidden sm:table-cell">Last activity</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {repos.map((repo) => (
            <TableRow key={repo.id} className="relative">
              <TableCell>
                <Link
                  to="/repos/$repoId"
                  params={{ repoId: repo.id }}
                  className="inline-flex items-center gap-2 font-medium hover:underline after:absolute after:inset-0"
                >
                  {repo.private ? (
                    <Lock aria-label="Private" className="size-4" />
                  ) : (
                    <Globe aria-label="Public" className="size-4" />
                  )}
                  {repo.fullName}
                </Link>
                {/* Below 640 px the History and Last activity columns fold into this cell. */}
                <div className="relative z-10 mt-1 flex flex-wrap items-center gap-2 sm:hidden">
                  <TierBadge tier={repo.tier} />
                  <span className="text-muted-foreground text-xs">
                    <RelativeTime iso={repo.lastActivityAt} />
                  </span>
                </div>
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                <TierBadge tier={repo.tier} />
              </TableCell>
              <TableCell>
                <span className="relative z-10 inline-flex">
                  <BackfillProgress backfill={repo.backfill} />
                </span>
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                <RelativeTime iso={repo.lastActivityAt} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

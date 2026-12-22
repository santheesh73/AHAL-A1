import { useNavigate, useParams } from '@tanstack/react-router';
import { ChevronsUpDown, FolderGit2 } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { useRepos } from '@/features/repos/hooks/useRepos';

/** Searchable repo switcher over E05 (spec §7). */
export function RepoSwitcher() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const params: { repoId?: string } = useParams({ strict: false });
  const repos = useRepos({});
  const all = repos.data?.pages.flatMap((p) => p.data) ?? [];
  // The current repo comes from E06 (already cached by the repo layout), not only from the first E05
  // page, so a repo beyond that page still names the switcher.
  const currentRepo = useRepo(params.repoId ?? '');
  const current = currentRepo.data ?? all.find((r) => r.id === params.repoId);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          role="combobox"
          aria-expanded={open}
          aria-label={current ? `Repository: ${current.fullName}` : 'Choose a repository'}
          className="min-w-0 max-w-72 shrink justify-between gap-2"
        >
          <FolderGit2 aria-hidden="true" />
          <span className="truncate">{current?.fullName ?? 'Repositories'}</span>
          <ChevronsUpDown aria-hidden="true" className="shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search repositories" />
          <CommandList>
            <CommandEmpty>{repos.isPending ? 'Loading…' : 'No repositories found.'}</CommandEmpty>
            <CommandGroup>
              {all.map((repo) => (
                <CommandItem
                  key={repo.id}
                  value={repo.fullName}
                  onSelect={() => {
                    setOpen(false);
                    void navigate({ to: '/repos/$repoId', params: { repoId: repo.id } });
                  }}
                >
                  {repo.fullName}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

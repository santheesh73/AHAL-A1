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
import { useRepos } from '@/features/repos/hooks/useRepos';

/** Searchable repo switcher over E05 (spec §7). */
export function RepoSwitcher() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const params: { repoId?: string } = useParams({ strict: false });
  const repos = useRepos({});
  const all = repos.data?.pages.flatMap((p) => p.data) ?? [];
  const current = all.find((r) => r.id === params.repoId);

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
          className="max-w-56 justify-between gap-2"
        >
          <FolderGit2 aria-hidden="true" />
          <span className="truncate">{current?.fullName ?? 'Repositories'}</span>
          <ChevronsUpDown aria-hidden="true" className="opacity-60" />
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

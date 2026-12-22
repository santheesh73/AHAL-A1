import { useNavigate, useSearch } from '@tanstack/react-router';

import type { MeResponse } from '@ahal/contracts';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const ALL = 'all';

/** Hidden when the user has one installation (spec §7). Filters the repo list via `?installationId=`. */
export function InstallationSwitcher({ installations }: { installations: MeResponse['installations'] }) {
  const navigate = useNavigate();
  const search: { installationId?: string } = useSearch({ strict: false });
  if (installations.length <= 1) return null;
  return (
    <Select
      value={search.installationId ?? ALL}
      onValueChange={(value) =>
        void navigate({
          to: '/repos',
          search: value === ALL ? {} : { installationId: value },
        })
      }
    >
      <SelectTrigger aria-label="Installation" className="h-8 w-44">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All installations</SelectItem>
        {installations.map((inst) => (
          <SelectItem key={inst.id} value={inst.id}>
            {inst.accountLogin}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

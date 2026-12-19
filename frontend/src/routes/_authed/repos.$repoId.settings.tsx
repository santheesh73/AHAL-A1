import { createFileRoute } from '@tanstack/react-router';
import { Lock } from 'lucide-react';

import { FieldList, PlaceholderCard } from '@/components/common/PlaceholderCard';
import { QueryView } from '@/components/common/QueryView';
import { RelativeTime } from '@/components/common/RelativeTime';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { settingsQueryOptions, useSettings } from '@/features/settings/hooks/useSettings';
import { formatCount, formatMinutes } from '@/lib/format';
import { REPO_MODE_LABEL } from '@/lib/labels';

export const Route = createFileRoute('/_authed/repos/$repoId/settings')({
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(settingsQueryOptions(params.repoId));
  },
  staticData: { crumb: 'Settings' },
  component: SettingsPage,
});

/** S9 · Settings. F4 builds the form (RHF + contract Zod schema), save, 409/412/422 handling. */
function SettingsPage() {
  const { repoId } = Route.useParams();
  const settings = useSettings(repoId);
  const repo = useRepo(repoId);
  const readOnly = repo.data ? !repo.data.permissions.canAdmin : false;

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-semibold">Settings</h2>
      {readOnly && (
        <Alert>
          <Lock aria-hidden="true" />
          <AlertDescription>Only repo admins and maintainers can change settings.</AlertDescription>
        </Alert>
      )}
      <QueryView query={settings}>
        {({ data }) => (
          <div className="grid gap-4 md:grid-cols-2">
            <PlaceholderCard title="Behaviour" milestone="F4">
              <FieldList
                fields={[
                  ['Mode', REPO_MODE_LABEL[data.mode]],
                  ['Comment threshold', String(data.commentThreshold)],
                  ['Enforce test selection', data.enforceTestSelection ? 'On' : 'Off'],
                  ['Eligible', data.enforceTestSelectionEligible ? 'Yes' : 'No'],
                  ['LLM summary', data.llmSummary ? 'On' : 'Off'],
                ]}
              />
            </PlaceholderCard>
            <PlaceholderCard title="Budget and usage" milestone="F4">
              <FieldList
                fields={[
                  [
                    'Compute',
                    `${formatMinutes(data.usage.computeMinutesThisMonth)} of ${formatMinutes(data.budget.computeMinutesPerMonth)}`,
                  ],
                  [
                    'LLM tokens',
                    `${formatCount(data.usage.llmTokensThisMonth)} of ${formatCount(data.budget.llmTokensPerMonth)}`,
                  ],
                  [
                    'Last updated',
                    <span key="u">
                      {data.updatedBy ? `${data.updatedBy.login}, ` : ''}
                      <RelativeTime iso={data.updatedAt} />
                    </span>,
                  ],
                ]}
              />
            </PlaceholderCard>
          </div>
        )}
      </QueryView>
    </div>
  );
}

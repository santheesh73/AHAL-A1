import { createFileRoute } from '@tanstack/react-router';

import { QueryView } from '@/components/common/QueryView';
import { useAccuracy } from '@/features/accuracy/hooks/useAccuracy';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { SettingsForm } from '@/features/settings/components/SettingsForm';
import { settingsQueryOptions, useSettings } from '@/features/settings/hooks/useSettings';

export const Route = createFileRoute('/_authed/repos/$repoId/settings')({
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(settingsQueryOptions(params.repoId));
  },
  staticData: { crumb: 'Settings' },
  component: SettingsPage,
});

/** S9 · Settings: E15 form, E16 save with If-Match; read-only for non-admins. */
function SettingsPage() {
  const { repoId } = Route.useParams();
  const settings = useSettings(repoId);
  const repo = useRepo(repoId);
  // E14 gives the reason when enforced test selection is not available yet.
  const accuracy = useAccuracy(repoId);
  const canAdmin = repo.data?.permissions.canAdmin;

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-semibold">Settings</h2>
      <QueryView query={settings}>
        {(entry) => (
          <SettingsForm
            repoId={repoId}
            entry={entry}
            canAdmin={canAdmin}
            gateReason={accuracy.data?.gates.reason}
            onReload={async () => {
              const r = await settings.refetch();
              return r.isError ? { error: r.error } : { entry: r.data };
            }}
          />
        )}
      </QueryView>
    </div>
  );
}

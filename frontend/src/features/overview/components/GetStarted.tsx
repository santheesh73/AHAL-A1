import { useInfiniteQuery, useQuery, type QueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleCheck, CircleDashed, CircleHelp, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAccuracy } from '@/features/accuracy/hooks/useAccuracy';
import { useMe } from '@/features/auth/hooks/useMe';
import { prsQueryOptions } from '@/features/prs/hooks/usePrs';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { isBackfilling } from '@/features/repos/hooks/useRepos';
import { settingsQueryOptions } from '@/features/settings/hooks/useSettings';
import { ANALYTICS } from '@/lib/analytics';
import { readStored, writeStored } from '@/lib/storage';

export const onboardingKey = (repoId: string) => `ahal-onboarding-dismissed:${repoId}`;

type Target = 'repos' | 'accuracy' | 'prs' | 'settings';
type Status = 'done' | 'todo' | 'unknown';

interface Step {
  label: string;
  status: Status;
  /** The screen where this step is completed or checked; none when the user cannot act. */
  target: Target | null;
  action: string;
}

const ALL_PRS = { state: 'all', sort: 'updated' } as const;

/** Whether the card is already known to be hidden for this repo (dismissed or all done). */
export const onboardingHidden = (repoId: string) => {
  const v = readStored(onboardingKey(repoId));
  return v === '1' || v === 'done';
};

/** The card's own reads (E08, E15), for the route loader to start with the page's others. */
export function prefetchOnboarding(queryClient: QueryClient, repoId: string) {
  if (onboardingHidden(repoId)) return;
  void queryClient.prefetchInfiniteQuery(prsQueryOptions(repoId, ALL_PRS));
  void queryClient.prefetchQuery(settingsQueryOptions(repoId));
}
const STATUS_TEXT: Record<Status, string> = {
  done: 'Done',
  todo: 'To do',
  unknown: "Couldn't check",
};

function StepLink({ step, repoId }: { step: Step; repoId: string }) {
  const props = {
    className: 'text-sm underline',
    'data-analytics': ANALYTICS.onboardingStep,
  };
  switch (step.target) {
    case null:
      return <span className="text-muted-foreground text-sm">{step.action}</span>;
    case 'repos':
      return (
        <Link to="/repos" {...props}>
          {step.action}
        </Link>
      );
    case 'accuracy':
      return (
        <Link to="/repos/$repoId/accuracy" params={{ repoId }} {...props}>
          {step.action}
        </Link>
      );
    case 'prs':
      return (
        <Link to="/repos/$repoId/prs" params={{ repoId }} search={ALL_PRS} {...props}>
          {step.action}
        </Link>
      );
    case 'settings':
      return (
        <Link to="/repos/$repoId/settings" params={{ repoId }} {...props}>
          {step.action}
        </Link>
      );
  }
}

interface QueryState {
  data: unknown;
  isError: boolean;
  errorUpdatedAt: number;
  failureCount: number;
}
// Judged from what the query has ever returned, not isPending: mounting another observer of a
// failed query refetches it and reads "pending" again, which would flip the card back and forth.
const failed = (q: QueryState) =>
  q.data === undefined ? q.errorUpdatedAt > 0 || q.failureCount > 0 : q.isError;
/** Settled for the card: data, or a failure (the step then reads "Couldn't check"). */
const settled = (q: QueryState) => q.data !== undefined || failed(q);

export type Onboarding =
  | { state: 'hidden' }
  | { state: 'pending' }
  | { state: 'shown'; steps: Step[]; dismiss: () => void };

/**
 * F6 onboarding state for S3, built only from data the app already reads (E04, E06, E08, E14, E15);
 * no endpoint of its own. "hidden" once dismissed or every step is done (both remembered per repo,
 * and then E08/E15 are not requested at all). The overview waits while "pending", so the card and
 * the page appear together and nothing shifts. A step whose source failed is "Couldn't check",
 * never a guess.
 */
export function useOnboarding(repoId: string): Onboarding {
  // Re-read on a repo switch (the overview route stays mounted).
  const [memo, setMemo] = useState(() => ({ repoId, value: readStored(onboardingKey(repoId)) }));
  if (memo.repoId !== repoId) setMemo({ repoId, value: readStored(onboardingKey(repoId)) });
  const stored = memo.repoId === repoId ? memo.value : readStored(onboardingKey(repoId));
  const hidden = stored === '1' || stored === 'done';
  const me = useMe();
  const repo = useRepo(repoId);
  const accuracy = useAccuracy(repoId);
  // The card's own reads: off once hidden, and no polling from the overview.
  const prs = useInfiniteQuery({
    ...prsQueryOptions(repoId, ALL_PRS),
    enabled: !hidden,
    refetchInterval: false,
  });
  const settings = useQuery({ ...settingsQueryOptions(repoId), enabled: !hidden });

  const steps = ((): Step[] | null => {
    if (hidden || !me.data || !repo.data) return null;
    if (![accuracy, prs, settings].every(settled)) return null;
    const backtest = accuracy.data?.backtest;
    const from = (q: QueryState, done: boolean): Status =>
      failed(q) ? 'unknown' : done ? 'done' : 'todo';
    const canAdmin = repo.data.permissions.canAdmin;
    return [
      {
        label: 'Install the GitHub App',
        status: me.data.installations.some((i) => i.id === repo.data.installationId)
          ? 'done'
          : 'todo',
        target: 'repos',
        action: 'View repositories',
      },
      {
        label: 'Index the history',
        status:
          !isBackfilling(repo.data) && repo.data.backfill.status === 'completed' ? 'done' : 'todo',
        target: 'repos',
        action: 'View indexing progress',
      },
      {
        label: 'Run the backtest',
        status: from(accuracy, backtest?.status === 'completed'),
        target: 'accuracy',
        action: 'View accuracy',
      },
      {
        label: 'Analyse a first pull request',
        status: from(
          prs,
          Boolean(
            prs.data?.pages.some((p) =>
              p.data.some(
                (pr) =>
                  pr.latestAnalysis?.status === 'completed' ||
                  pr.latestAnalysis?.status === 'partial',
              ),
            ),
          ),
        ),
        target: 'prs',
        action: 'View pull requests',
      },
      {
        label: 'Review the settings',
        status: from(settings, Boolean(settings.data?.data.updatedBy)),
        target: canAdmin ? 'settings' : null,
        action: canAdmin ? 'Open settings' : 'Ask a repo admin',
      },
      {
        label: 'Become eligible for enforced test selection',
        status: from(accuracy, Boolean(accuracy.data?.gates.enforcedTestSelectionEligible)),
        target: 'accuracy',
        action: 'View the gate',
      },
    ];
  })();

  const complete = steps?.every((st) => st.status === 'done') ?? false;
  useEffect(() => {
    // Every step done: remember it, so later visits skip the card's requests.
    if (complete) writeStored(onboardingKey(repoId), 'done');
  }, [complete, repoId]);

  if (hidden || complete) return { state: 'hidden' };
  // E04 or E06 failing is the page's own error; the card just stays out of the way.
  if (failed(me) || failed(repo)) return { state: 'hidden' };
  if (!steps) return { state: 'pending' };
  return {
    state: 'shown',
    steps,
    dismiss: () => {
      writeStored(onboardingKey(repoId), '1');
      setMemo({ repoId, value: '1' });
    },
  };
}

/** The "Get started" card (S3). */
export function GetStarted({
  repoId,
  steps,
  onDismiss,
}: {
  repoId: string;
  steps: Step[];
  onDismiss: () => void;
}) {
  const doneCount = steps.filter((st) => st.status === 'done').length;
  return (
    <Card className="gap-3" role="region" aria-labelledby="get-started-title">
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="space-y-1">
          <CardTitle>
            <h3 id="get-started-title" className="text-base font-semibold">
              Get started
            </h3>
          </CardTitle>
          <p className="text-muted-foreground text-sm">
            {doneCount} of {steps.length} done
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Dismiss get started"
          data-analytics={ANALYTICS.onboardingDismiss}
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </Button>
      </CardHeader>
      <CardContent>
        <ol className="space-y-2">
          {steps.map((step) => (
            <li key={step.label} className="flex items-start gap-3">
              {step.status === 'done' ? (
                <CircleCheck
                  aria-hidden="true"
                  className="text-status-success mt-0.5 size-4 shrink-0"
                />
              ) : step.status === 'unknown' ? (
                <CircleHelp
                  aria-hidden="true"
                  className="text-muted-foreground mt-0.5 size-4 shrink-0"
                />
              ) : (
                <CircleDashed
                  aria-hidden="true"
                  className="text-muted-foreground mt-0.5 size-4 shrink-0"
                />
              )}
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="text-sm">{step.label}</span>
                <span className="text-muted-foreground text-xs">{STATUS_TEXT[step.status]}</span>
                {step.status === 'todo' && <StepLink step={step} repoId={repoId} />}
              </div>
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

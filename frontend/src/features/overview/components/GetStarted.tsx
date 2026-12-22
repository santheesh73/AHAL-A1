import { Link } from '@tanstack/react-router';
import { CircleCheck, CircleDashed, X } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAccuracy } from '@/features/accuracy/hooks/useAccuracy';
import { useMe } from '@/features/auth/hooks/useMe';
import { usePrs } from '@/features/prs/hooks/usePrs';
import { useRepo } from '@/features/repos/hooks/useRepo';
import { isBackfilling } from '@/features/repos/hooks/useRepos';
import { useSettings } from '@/features/settings/hooks/useSettings';
import { ANALYTICS } from '@/lib/analytics';
import { readStored, writeStored } from '@/lib/storage';

export const onboardingKey = (repoId: string) => `ahal-onboarding-dismissed:${repoId}`;

type Target = 'repos' | 'accuracy' | 'prs' | 'settings';

interface Step {
  label: string;
  done: boolean;
  /** The screen where this step is completed or checked. */
  target: Target;
  action: string;
}

const ALL_PRS = { state: 'all', sort: 'updated' } as const;

function StepLink({ step, repoId }: { step: Step; repoId: string }) {
  const props = {
    className: 'text-sm underline',
    'data-analytics': ANALYTICS.onboardingStep,
  };
  switch (step.target) {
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

/**
 * F6 onboarding: a "Get started" card on S3 until every step is done or it is dismissed.
 * Built only from data the app already reads (E04, E06, E08, E14, E15); no endpoint of its own.
 * Renders nothing until those reads settle, so the page does not jump.
 */
export function GetStarted({ repoId, onDismiss }: { repoId: string; onDismiss?: () => void }) {
  const [dismissed, setDismissed] = useState(() => readStored(onboardingKey(repoId)) === '1');
  const me = useMe();
  const repo = useRepo(repoId);
  const accuracy = useAccuracy(repoId);
  const prs = usePrs(repoId, ALL_PRS);
  const settings = useSettings(repoId);

  if (dismissed) return null;
  const pending = [me, repo, accuracy, prs, settings].some((q) => q.isPending);
  if (pending || !me.data || !repo.data) return null;

  const backtest = accuracy.data?.backtest;
  const steps: Step[] = [
    {
      label: 'Install the GitHub App',
      done: me.data.installations.some((i) => i.id === repo.data.installationId),
      target: 'repos',
      action: 'View repositories',
    },
    {
      label: 'Index the history',
      done: !isBackfilling(repo.data) && repo.data.backfill.status === 'completed',
      target: 'repos',
      action: 'View indexing progress',
    },
    {
      label: 'Run the backtest',
      done: backtest?.status === 'completed',
      target: 'accuracy',
      action: 'View accuracy',
    },
    {
      label: 'Analyse a first pull request',
      done: Boolean(
        prs.data?.pages.some((p) => p.data.some((pr) => pr.latestAnalysis?.status === 'completed')),
      ),
      target: 'prs',
      action: 'View pull requests',
    },
    {
      label: 'Review the settings',
      done: Boolean(settings.data?.data.updatedBy),
      target: 'settings',
      action: 'Open settings',
    },
    {
      label: 'Become eligible for enforced test selection',
      done: Boolean(accuracy.data?.gates.enforcedTestSelectionEligible),
      target: 'accuracy',
      action: 'View the gate',
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;

  const dismiss = () => {
    writeStored(onboardingKey(repoId), '1');
    setDismissed(true);
    onDismiss?.();
  };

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
          onClick={dismiss}
        >
          <X aria-hidden="true" />
        </Button>
      </CardHeader>
      <CardContent>
        <ol className="space-y-2">
          {steps.map((step) => (
            <li key={step.label} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {step.done ? (
                <CircleCheck aria-hidden="true" className="text-status-success size-4 shrink-0" />
              ) : (
                <CircleDashed
                  aria-hidden="true"
                  className="text-muted-foreground size-4 shrink-0"
                />
              )}
              <span className="text-sm">{step.label}</span>
              <span className="text-muted-foreground text-xs">{step.done ? 'Done' : 'To do'}</span>
              {!step.done && <StepLink step={step} repoId={repoId} />}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

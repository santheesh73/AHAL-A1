import { format } from 'date-fns';

import type { RepoOverviewData } from '@/lib/types';

export type TrendRow = RepoOverviewData['riskTrend'][number];

/** "2026-11-02" → "Nov 2". Built from the date's parts so the time zone cannot shift the day. */
export function formatWeek(weekStart: string): string {
  const [y, m, d] = weekStart.split('-').map(Number);
  if (!y || !m || !d) return weekStart;
  return format(new Date(y, m - 1, d), 'MMM d');
}

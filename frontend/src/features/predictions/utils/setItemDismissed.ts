import type { PredictionReportData as PredictionReport } from '@/lib/types';

export type ItemDismissed = PredictionReport['items'][number]['dismissed'];

/** Returns a copy of the report with one item's `dismissed` replaced (or the report unchanged). */
export function setItemDismissed(
  report: PredictionReport | undefined,
  itemId: string,
  dismissed: ItemDismissed,
): PredictionReport | undefined {
  if (!report) return report;
  return {
    ...report,
    items: report.items.map((item) => (item.id === itemId ? { ...item, dismissed } : item)),
  };
}

export function findItemDismissed(
  report: PredictionReport | undefined,
  itemId: string,
): ItemDismissed | undefined {
  return report?.items.find((item) => item.id === itemId)?.dismissed;
}

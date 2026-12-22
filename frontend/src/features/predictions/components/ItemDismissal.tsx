import { useEffect, useRef, useState } from 'react';

import { DismissDialog } from './DismissDialog';

import { Button } from '@/components/ui/button';
import { PENDING_DISMISSAL_ID, useDismissItem } from '@/features/predictions/hooks/useDismissItem';
import { useUndoDismissal } from '@/features/predictions/hooks/useUndoDismissal';
import { ANALYTICS } from '@/lib/analytics';
import { DISMISSAL_REASON_LABEL, labelFor } from '@/lib/labels';
import type { PredictionReportData } from '@/lib/types';

type Item = PredictionReportData['items'][number];

/**
 * S6/S7 item feedback: **Mark as wrong** (DismissDialog → E12, optimistic, toast with Undo) or
 * "Marked wrong · reason" with **Undo** (E13). After either action, focus moves to the control that
 * replaced the one used, so keyboard users keep their place.
 */
export function ItemDismissal({ predictionId, item }: { predictionId: string; item: Item }) {
  const dismiss = useDismissItem(predictionId);
  const undo = useUndoDismissal(predictionId);
  const [open, setOpen] = useState(false);
  const markButton = useRef<HTMLButtonElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  // Set once the user acts on this item; a later flip (success, rollback, 410 restore) keeps focus
  // on whichever control is now shown when the old one was removed.
  const acted = useRef(false);
  const dismissed = item.dismissed;
  const label = item.ref.symbol.split('#').pop() ?? item.ref.symbol;

  const isDismissed = Boolean(dismissed);
  useEffect(() => {
    if (
      !acted.current ||
      (document.activeElement !== document.body && document.activeElement !== null)
    )
      return;
    (isDismissed ? undoButton : markButton).current?.focus();
  }, [isDismissed]);

  const pending = dismissed?.dismissalId === PENDING_DISMISSAL_ID;
  const busy = pending || undo.isPending;

  return (
    <>
      {dismissed ? (
        <span className="flex flex-wrap items-center gap-2 text-xs">
          Marked wrong · {labelFor(DISMISSAL_REASON_LABEL, dismissed.reason)}
          <Button
            ref={undoButton}
            type="button"
            variant="outline"
            size="sm"
            // aria-disabled, not disabled: focus can land here while E12 is still in flight.
            aria-disabled={busy}
            aria-label={`Undo marking ${label} as wrong`}
            data-analytics={ANALYTICS.undoDismissal}
            className="aria-disabled:opacity-50"
            onClick={() => {
              if (busy) return;
              acted.current = true;
              undo.mutate({ dismissalId: dismissed.dismissalId, itemId: item.id });
            }}
          >
            Undo
          </Button>
        </span>
      ) : (
        <Button
          ref={markButton}
          type="button"
          variant="outline"
          size="sm"
          // While E13 is in flight the item may come back dismissed; a second dismissal would race it.
          aria-disabled={undo.isPending}
          aria-label={`Mark as wrong: ${label}`}
          className="aria-disabled:opacity-50"
          onClick={() => {
            if (undo.isPending) return;
            setOpen(true);
          }}
        >
          Mark as wrong
        </Button>
      )}
      {/* Mounted outside the branch so closing it is not cut short when the row flips. */}
      <DismissDialog
        open={open}
        onOpenChange={setOpen}
        itemLabel={label}
        onSubmit={(values) => {
          acted.current = true;
          dismiss.mutate({ itemId: item.id, ...values });
        }}
        onCloseAutoFocus={(e) => {
          // Focus whichever control is shown now (Undo once the optimistic mark lands).
          e.preventDefault();
          (undoButton.current ?? markButton.current)?.focus();
        }}
      />
    </>
  );
}

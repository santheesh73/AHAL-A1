import { zodResolver } from '@hookform/resolvers/zod';
import { useId } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';

import {
  CreateDismissalRequestSchema,
  DismissalReasonSchema,
  type CreateDismissalRequest,
} from '@ahal/contracts';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { ANALYTICS } from '@/lib/analytics';
import { DISMISSAL_REASON_LABEL } from '@/lib/labels';

export const NOTE_MAX = 500;

/**
 * The form's values, piped through the contract's request schema: client rules are the server's
 * (reason required; note 1–500 chars, required for Other). An empty note is sent as no note.
 */
const formSchema = z
  .object({ reason: DismissalReasonSchema, note: z.string() })
  .transform(({ reason, note }) =>
    note.trim() === '' ? { reason } : { reason, note: note.trim() },
  )
  .pipe(CreateDismissalRequestSchema);

type FormInput = z.input<typeof formSchema>;

/** Spec §9 DismissDialog: reasons (radio), note required for Other with a counter. */
export function DismissDialog({
  open,
  onOpenChange,
  itemLabel,
  onSubmit,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  itemLabel: string;
  onSubmit: (values: CreateDismissalRequest) => void;
  onCloseAutoFocus?: (e: Event) => void;
}) {
  const id = useId();
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<FormInput, unknown, CreateDismissalRequest>({
    resolver: zodResolver(formSchema),
    defaultValues: { reason: undefined, note: '' },
  });
  const note = useWatch({ control, name: 'note' });
  const reason = useWatch({ control, name: 'reason' });
  const noteLength = note.trim().length;
  const noteError = errors.note
    ? noteLength > NOTE_MAX
      ? `Keep the note to ${NOTE_MAX} characters.`
      : 'Add a note to explain "Other".'
    : undefined;

  const change = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <form
          noValidate
          onSubmit={(e) =>
            void handleSubmit((values) => {
              onSubmit(values);
              change(false);
            })(e)
          }
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>Mark as wrong</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">
              Tell AHAL why {itemLabel} should not be in this prediction. This feeds its
              calibration.
            </DialogDescription>
          </DialogHeader>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Reason</legend>
            <Controller
              control={control}
              name="reason"
              render={({ field }) => (
                <RadioGroup
                  value={field.value ?? ''}
                  onValueChange={(v) => field.onChange(v)}
                  aria-invalid={errors.reason ? true : undefined}
                  aria-describedby={errors.reason ? `${id}-reason-error` : undefined}
                  className="gap-2"
                >
                  {DismissalReasonSchema.options.map((r, i) => (
                    <div key={r} className="flex items-center gap-2">
                      {/* The first radio takes the ref so a failed submit focuses the group. */}
                      <RadioGroupItem
                        ref={i === 0 ? field.ref : undefined}
                        value={r}
                        id={`${id}-${r}`}
                      />
                      <Label htmlFor={`${id}-${r}`} className="font-normal">
                        {DISMISSAL_REASON_LABEL[r]}
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              )}
            />
            {errors.reason && (
              <p id={`${id}-reason-error`} className="text-destructive text-sm" aria-live="polite">
                Choose a reason.
              </p>
            )}
          </fieldset>

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-note`}>
              Note{' '}
              <span className="text-muted-foreground font-normal">
                ({reason === 'other' ? 'required' : 'optional'})
              </span>
            </Label>
            <Textarea
              id={`${id}-note`}
              rows={3}
              aria-invalid={noteError ? true : undefined}
              aria-describedby={`${id}-note-count${noteError ? ` ${id}-note-error` : ''}`}
              {...register('note')}
            />
            <div className="flex justify-between gap-2 text-xs">
              <span id={`${id}-note-error`} className="text-destructive">
                {noteError}
              </span>
              <span
                id={`${id}-note-count`}
                className={noteLength > NOTE_MAX ? 'text-destructive' : 'text-muted-foreground'}
              >
                {noteLength} / {NOTE_MAX}
              </span>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => change(false)}>
              Cancel
            </Button>
            <Button type="submit" data-analytics={ANALYTICS.markAsWrong}>
              Mark as wrong
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

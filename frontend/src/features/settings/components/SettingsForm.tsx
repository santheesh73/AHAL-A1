import { Link, useBlocker } from '@tanstack/react-router';
import { Lock } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Controller, useForm, useWatch, type FieldPath } from 'react-hook-form';
import { toast } from 'sonner';

import {
  RepoModeSchema,
  RepoSettingsPatchSchema,
  SETTINGS_LIMITS,
  type RepoSettings,
  type RepoSettingsPatch,
} from '@ahal/contracts';

import { useSaveSettings, type SettingsEntry } from '../hooks/useSaveSettings';
import { diffPatch } from '../utils/diffPatch';
import { settingsResolver } from '../utils/settingsResolver';
import { UsageMeters } from './UsageMeters';

import { RelativeTime } from '@/components/common/RelativeTime';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Switch } from '@/components/ui/switch';
import { ANALYTICS } from '@/lib/analytics';
import { isReloadingForNewUser } from '@/lib/api';
import { isApiError } from '@/lib/errors';
import { formatCount } from '@/lib/format';
import { REPO_MODE_LABEL, labelFor } from '@/lib/labels';
import type { RepoSettingsData } from '@/lib/types';
import { notifyApiError } from '@/lib/useApiErrorHandler';

export type { SettingsEntry };

/**
 * The form is typed with the contract's Zod type: the generated OpenAPI types mark timestamps
 * nullable although the schema never sends null (API request filed in F0).
 */
const asSettings = (d: RepoSettingsData) => d as RepoSettings;

type Path = FieldPath<RepoSettings>;

const MODE_HELP: Record<RepoSettings['mode'], string> = {
  advisory: 'Never blocks merges',
  required_high: "High-risk PRs need one reviewer to acknowledge AHAL's report",
};

const L = SETTINGS_LIMITS;
const n = (v: number) => formatCount(v);
/** Field copy for client-side rule failures (the rules themselves are the contract schema's). */
const RANGE_MESSAGE: Partial<Record<Path, string>> = {
  commentThreshold: `Enter a whole number from ${L.commentThreshold.min} to ${L.commentThreshold.max}.`,
  'budget.computeMinutesPerMonth': `Enter a whole number from ${n(L.computeMinutesPerMonth.min)} to ${n(L.computeMinutesPerMonth.max)}.`,
  'budget.llmTokensPerMonth': `Enter a whole number from ${n(L.llmTokensPerMonth.min)} to ${n(L.llmTokensPerMonth.max)}.`,
};
const LLM_NEEDS_TOKENS = 'LLM summary needs a token budget above 0.';
const WRITABLE = [
  'mode',
  'commentThreshold',
  'enforceTestSelection',
  'llmSummary',
  'budget.computeMinutesPerMonth',
  'budget.llmTokensPerMonth',
] as const satisfies readonly Path[];

type FieldValue = string | number | boolean;

/** A patch as field paths and values. */
function patchFields(patch: RepoSettingsPatch | null): [Path, FieldValue][] {
  const { budget = {}, ...top } = patch ?? {};
  return [
    ...Object.entries(top),
    ...Object.entries(budget).map(([k, v]) => [`budget.${k}`, v] as const),
  ] as [Path, FieldValue][];
}

function shownValue(value: FieldValue): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number') return formatCount(value);
  return labelFor<string>(REPO_MODE_LABEL, value);
}

/** The settings the form is built from, and unsaved edits to put back on top after a 412 reload. */
interface FormBase {
  entry: SettingsEntry;
  edits: RepoSettingsPatch | null;
}

/**
 * S9 settings form. Values are the whole E15 body; the changed fields are validated with the
 * contract's patch schema (client rules = server rules). Save sends only the changed writable fields with `If-Match` set to
 * the ETag the form was built from.
 */
export function SettingsForm({
  repoId,
  entry,
  canAdmin,
  gateReason,
  onReload,
}: {
  repoId: string;
  entry: SettingsEntry;
  /** E06 `permissions.canAdmin`; undefined while it loads (read-only, no banner yet). */
  canAdmin: boolean | undefined;
  /** E14 `gates.reason`, shown when enforced test selection is not available. */
  gateReason: string | null | undefined;
  /** Refetches E15; `error` when that failed. */
  onReload: () => Promise<{ entry?: SettingsEntry; error?: unknown }>;
}) {
  const id = useId();
  const save = useSaveSettings(repoId);
  const [{ entry: base, edits }, setForm] = useState<FormBase>({ entry, edits: null });
  const setBase = (next: SettingsEntry) => setForm({ entry: next, edits: null });
  /** Set after a reload kept the edits: what someone else saved in the fields being edited. */
  const [kept, setKept] = useState<ReadonlyMap<Path, FieldValue> | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [staleDialog, setStaleDialog] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const readOnly = canAdmin !== true || forbidden;
  const showReadOnlyBanner = canAdmin === false || forbidden;
  const formRef = useRef<HTMLFormElement>(null);

  const form = useForm<RepoSettings, SettingsEntry['data']>({
    resolver: settingsResolver,
    context: base.data,
    defaultValues: asSettings(entry.data),
    mode: 'onChange',
  });
  const {
    control,
    register,
    handleSubmit,
    reset,
    setError,
    getValues,
    setValue,
    formState: { errors, isDirty, dirtyFields, isSubmitting },
  } = form;

  // A background refetch moves the form only while it has no edits; otherwise the old base (and its
  // ETag) stays, so a save over someone else's change gets the 412 that reports it.
  const [seen, setSeen] = useState(entry);
  if (entry !== seen) {
    setSeen(entry);
    if (!isDirty) {
      setBase(entry);
      setKept(null);
    }
  }
  useEffect(() => {
    reset(asSettings(base.data));
    for (const [path, value] of patchFields(edits))
      setValue(path, value, { shouldDirty: true, shouldValidate: true });
  }, [base, edits, reset, setValue]);

  const blocker = useBlocker({
    shouldBlockFn: () => isDirty && !readOnly,
    // The edits belong to a user who is no longer signed in: the reload must not be cancelled.
    enableBeforeUnload: () => isDirty && !readOnly && !isReloadingForNewUser(),
    withResolver: true,
  });

  const threshold = useWatch({ control, name: 'commentThreshold' });
  const eligible = base.data.enforceTestSelectionEligible;

  const message = (path: Path): string | undefined => {
    const e = path
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], errors) as
      { message?: string; type?: string } | undefined;
    if (!e) return undefined;
    if (e.type === 'server') return e.message;
    if (path === 'budget.llmTokensPerMonth' && e.message?.startsWith('llmSummary'))
      return LLM_NEEDS_TOKENS;
    return RANGE_MESSAGE[path] ?? e.message;
  };
  /** What someone else saved in this field, while the user's own value differs from it. */
  const savedByOther = (path: Path): FieldValue | undefined =>
    path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dirtyFields)
      ? kept?.get(path)
      : undefined;
  const described = (path: Path, help?: string) =>
    [
      help,
      savedByOther(path) !== undefined ? `${id}-${path}-saved` : undefined,
      message(path) ? `${id}-${path}-error` : undefined,
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  /** The notes below a field: someone else's saved value, then the error. */
  const fieldNotes = (path: Path) => {
    const m = message(path);
    const saved = savedByOther(path);
    return (
      <>
        {saved !== undefined && (
          <p id={`${id}-${path}-saved`} className="text-status-warning text-sm">
            Someone else saved {shownValue(saved)}. Saving replaces it with your value.
          </p>
        )}
        {m && (
          <p id={`${id}-${path}-error`} className="text-destructive text-sm" aria-live="polite">
            {m}
          </p>
        )}
      </>
    );
  };

  /** Puts the unsaved edits on top of newly loaded settings, and notes the fields both sides changed. */
  const rebase = (fresh: SettingsEntry) => {
    const mine = diffPatch(base.data, getValues());
    const theirs = new Map(patchFields(diffPatch(base.data, asSettings(fresh.data))));
    setForm({ entry: fresh, edits: mine });
    setKept(
      new Map(
        patchFields(mine).flatMap(([path]) => {
          // A conflict noted by an earlier reload stands while the field is still unsaved.
          const saved = theirs.get(path) ?? kept?.get(path);
          return saved === undefined ? [] : [[path, saved] as const];
        }),
      ),
    );
  };

  /** A save without an answer in time may or may not have been stored: compare with E15. */
  const checkWhatWasSaved = async (sent: RepoSettings) => {
    const { entry: fresh, error } = await onReload();
    if (!fresh || error) {
      setFormError('No answer in time. Your changes may not be saved. Try again in a moment.');
      return;
    }
    const missing = new Map(patchFields(diffPatch(fresh.data, sent)));
    if (patchFields(diffPatch(base.data, sent)).every(([path]) => !missing.has(path))) {
      // Stored. What was typed while waiting stays unsaved on top.
      setForm({ entry: fresh, edits: diffPatch(sent, getValues()) });
      setKept(null);
      toast.success('Settings saved');
      return;
    }
    rebase(fresh);
    setFormError('No answer in time. Your changes are not saved yet. Save again to apply them.');
  };

  const onSubmit = handleSubmit(
    async (values) => {
      setFormError(null);
      const patch = diffPatch(base.data, values);
      if (!patch) return;
      const parsed = RepoSettingsPatchSchema.safeParse(patch);
      if (!parsed.success) {
        setFormError('These settings cannot be saved together. Check the fields above.');
        return;
      }
      try {
        const saved = await save.mutateAsync({ patch: parsed.data, etag: base.etag ?? '' });
        setBase(saved); // the effect resets the form to it
        setKept(null);
        toast.success('Settings saved');
      } catch (error) {
        if (!isApiError(error)) return notifyApiError(error);
        if (error.timedOut) return checkWhatWasSaved(values);
        switch (error.code) {
          case 'gate_not_met':
            setError(
              'enforceTestSelection',
              { type: 'server', message: error.detail },
              { shouldFocus: true },
            );
            return;
          case 'precondition_failed':
            setStaleDialog(true);
            return;
          case 'validation_failed': {
            const unmapped: string[] = [];
            let focused = false;
            for (const fe of error.errors ?? []) {
              if ((WRITABLE as readonly string[]).includes(fe.path)) {
                setError(
                  fe.path as Path,
                  { type: 'server', message: fe.message },
                  { shouldFocus: !focused },
                );
                focused = true;
              } else unmapped.push(fe.message);
            }
            if (unmapped.length > 0 || !error.errors?.length)
              setFormError(unmapped.join(' ') || error.detail);
            return;
          }
          case 'forbidden':
            // The edits were not saved: show the stored settings, locked.
            reset(asSettings(base.data));
            setForbidden(true);
            return;
          default:
            notifyApiError(error);
        }
      }
    },
  );

  const reload = async () => {
    const { entry: fresh, error } = await onReload();
    if (!fresh || error) {
      notifyApiError(error); // keep the dialog open; the edits stay until a reload works
      return;
    }
    setStaleDialog(false);
    rebase(fresh);
  };

  // Discard goes to the newest settings seen, not an older base kept while editing (its ETag would
  // make the next save fail with 412).
  const discard = () => {
    setKept(null);
    if (seen !== base) setBase(seen);
    else reset(asSettings(base.data));
  };

  return (
    <div className="space-y-6">
      {showReadOnlyBanner && (
        <Alert>
          <Lock aria-hidden="true" />
          <AlertDescription>Only repo admins and maintainers can change settings.</AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <form
          ref={formRef}
          tabIndex={-1}
          noValidate
          onSubmit={(e) => void onSubmit(e)}
          aria-label="Repository settings"
          className="outline-none"
        >
          <fieldset disabled={readOnly} className="min-w-0 space-y-6 rounded-lg border p-4">
            <legend className="sr-only">Repository settings{readOnly ? ' (read-only)' : ''}</legend>

            <fieldset className="space-y-2">
              <legend className="font-medium">Mode</legend>
              <Controller
                control={control}
                name="mode"
                render={({ field }) => (
                  <RadioGroup
                    value={field.value}
                    onValueChange={field.onChange}
                    disabled={readOnly}
                    aria-describedby={described('mode')}
                  >
                    {RepoModeSchema.options.map((m) => (
                      <div key={m} className="flex items-start gap-2">
                        <RadioGroupItem
                          value={m}
                          id={`${id}-mode-${m}`}
                          aria-describedby={`${id}-mode-${m}-help`}
                          className="mt-0.5"
                        />
                        <div>
                          <Label htmlFor={`${id}-mode-${m}`}>{REPO_MODE_LABEL[m]}</Label>
                          <p id={`${id}-mode-${m}-help`} className="text-muted-foreground text-sm">
                            {MODE_HELP[m]}
                          </p>
                        </div>
                      </div>
                    ))}
                  </RadioGroup>
                )}
              />
              {fieldNotes('mode')}
            </fieldset>

            <div className="space-y-2">
              <Label htmlFor={`${id}-threshold`}>Comment threshold</Label>
              <Controller
                control={control}
                name="commentThreshold"
                render={({ field }) => (
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      aria-label="Comment threshold slider"
                      aria-invalid={message('commentThreshold') ? true : undefined}
                      aria-describedby={described('commentThreshold', `${id}-threshold-help`)}
                      min={L.commentThreshold.min}
                      max={L.commentThreshold.max}
                      step={1}
                      value={Number.isFinite(field.value) ? field.value : 0}
                      onChange={(e) => field.onChange(Number(e.target.value))}
                      disabled={readOnly}
                      className="accent-foreground w-48"
                    />
                    <Input
                      ref={field.ref}
                      id={`${id}-threshold`}
                      type="number"
                      inputMode="numeric"
                      min={L.commentThreshold.min}
                      max={L.commentThreshold.max}
                      className="w-20"
                      value={Number.isFinite(field.value) ? field.value : ''}
                      onChange={(e) =>
                        field.onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))
                      }
                      onBlur={field.onBlur}
                      aria-invalid={message('commentThreshold') ? true : undefined}
                      aria-describedby={described('commentThreshold', `${id}-threshold-help`)}
                    />
                  </div>
                )}
              />
              <p id={`${id}-threshold-help`} className="text-muted-foreground text-sm">
                {Number.isFinite(threshold)
                  ? `PRs scoring below ${threshold} get a check but no comment.`
                  : 'PRs scoring below the threshold get a check but no comment.'}
              </p>
              {fieldNotes('commentThreshold')}
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <Controller
                  control={control}
                  name="enforceTestSelection"
                  render={({ field }) => (
                    <Switch
                      ref={field.ref}
                      id={`${id}-enforce`}
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={readOnly || (!eligible && !field.value)}
                      aria-invalid={message('enforceTestSelection') ? true : undefined}
                      aria-describedby={described('enforceTestSelection', `${id}-enforce-help`)}
                    />
                  )}
                />
                <Label htmlFor={`${id}-enforce`}>Enforce test selection</Label>
              </div>
              <p id={`${id}-enforce-help`} className="text-muted-foreground text-sm">
                {eligible ? (
                  'CI runs only the selected tests.'
                ) : (
                  <>
                    Not available yet{gateReason ? `: ${gateReason}` : '.'}{' '}
                    <Link to="/repos/$repoId/accuracy" params={{ repoId }} className="underline">
                      See accuracy
                    </Link>
                  </>
                )}
              </p>
              {fieldNotes('enforceTestSelection')}
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <Controller
                  control={control}
                  name="llmSummary"
                  render={({ field }) => (
                    <Switch
                      ref={field.ref}
                      id={`${id}-llm`}
                      checked={field.value}
                      onCheckedChange={(v) => {
                        field.onChange(v);
                        void form.trigger('budget.llmTokensPerMonth');
                      }}
                      disabled={readOnly}
                      aria-invalid={message('llmSummary') ? true : undefined}
                      aria-describedby={described('llmSummary', `${id}-llm-help`)}
                    />
                  )}
                />
                <Label htmlFor={`${id}-llm`}>LLM summary</Label>
              </div>
              <p id={`${id}-llm-help`} className="text-muted-foreground text-sm">
                Sends computed facts (symbol names, file paths, scores) to the LLM provider. Never
                source code. Needs an LLM token budget above 0.
              </p>
              {fieldNotes('llmSummary')}
            </div>

            <fieldset className="grid gap-4 sm:grid-cols-2">
              <legend className="mb-2 font-medium">Monthly budget</legend>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-compute`}>Compute minutes</Label>
                <Input
                  id={`${id}-compute`}
                  type="number"
                  inputMode="numeric"
                  min={L.computeMinutesPerMonth.min}
                  max={L.computeMinutesPerMonth.max}
                  aria-invalid={message('budget.computeMinutesPerMonth') ? true : undefined}
                  aria-describedby={described('budget.computeMinutesPerMonth')}
                  {...register('budget.computeMinutesPerMonth', { valueAsNumber: true })}
                />
                {fieldNotes('budget.computeMinutesPerMonth')}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-tokens`}>LLM tokens</Label>
                <Input
                  id={`${id}-tokens`}
                  type="number"
                  inputMode="numeric"
                  min={L.llmTokensPerMonth.min}
                  max={L.llmTokensPerMonth.max}
                  aria-invalid={message('budget.llmTokensPerMonth') ? true : undefined}
                  aria-describedby={described('budget.llmTokensPerMonth')}
                  {...register('budget.llmTokensPerMonth', { valueAsNumber: true })}
                />
                {fieldNotes('budget.llmTokensPerMonth')}
              </div>
            </fieldset>

            {kept && isDirty && (
              <Alert role="status">
                <AlertDescription>
                  <p>
                    These are the latest settings with your unsaved changes on top. Save to apply
                    them, or Discard to drop them.
                  </p>
                </AlertDescription>
              </Alert>
            )}

            {formError && (
              <Alert variant="destructive">
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <p className="text-muted-foreground text-sm">
                Last updated{base.data.updatedBy ? ` by ${base.data.updatedBy.login}` : ''}{' '}
                <RelativeTime iso={base.data.updatedAt} />
              </p>
              {!readOnly && (
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!isDirty || isSubmitting}
                    onClick={discard}
                  >
                    Discard
                  </Button>
                  <Button
                    type="submit"
                    disabled={!isDirty || isSubmitting}
                    data-analytics={ANALYTICS.saveSettings}
                  >
                    {isSubmitting ? 'Saving…' : 'Save changes'}
                  </Button>
                </div>
              )}
            </div>
          </fieldset>
        </form>
        <UsageMeters settings={base.data} />
      </div>

      <AlertDialog open={staleDialog}>
        <AlertDialogContent
          onCloseAutoFocus={(e) => {
            // Put focus on the form, not the page, so the kept edits can be reviewed from the top.
            e.preventDefault();
            formRef.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Settings changed</AlertDialogTitle>
            <AlertDialogDescription>
              Someone else changed these settings. Reload to see their changes. Your edits are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={() => void reload()}>Reload</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={blocker.status === 'blocked'}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your changes to these settings have not been saved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => blocker.reset?.()}>Stay</AlertDialogCancel>
            <AlertDialogAction onClick={() => blocker.proceed?.()}>
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

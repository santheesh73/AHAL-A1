import { cn } from '@/lib/utils';

export interface MultiToggleOption<V extends string> {
  value: V;
  label: string;
}

/**
 * Multi-select as a group of toggle buttons. The URL carries the selection as a comma list in
 * option order (the contract's `commaList` format); an empty selection is `undefined`.
 */
export function MultiToggle<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly MultiToggleOption<V>[];
  value: string | undefined;
  onChange: (next: string | undefined) => void;
}) {
  const selected = new Set(value ? value.split(',') : []);
  const toggle = (v: V) => {
    const next = new Set(selected);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    const list = options.filter((o) => next.has(o.value)).map((o) => o.value);
    onChange(list.length > 0 ? list.join(',') : undefined);
  };
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      <span aria-hidden="true" className="text-muted-foreground text-sm">
        {label}
      </span>
      {options.map((option) => {
        const on = selected.has(option.value);
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(option.value)}
            className={cn(
              'rounded-md border px-2.5 py-1 text-sm font-medium',
              on ? 'bg-foreground text-background border-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

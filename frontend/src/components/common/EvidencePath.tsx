import { ArrowDown } from 'lucide-react';

import { FileLink } from './FileLink';

import { formatCount, formatRate } from '@/lib/format';
import { EDGE_KIND_LABEL, RESOLUTION_LABEL, labelFor } from '@/lib/labels';
import type { Schemas } from '@/lib/types';
import { cn } from '@/lib/utils';


type Evidence = Schemas['Evidence'];

function ResolutionTag({ resolution }: { resolution: Evidence['resolution'] }) {
  if (!resolution) return null;
  const unresolved = resolution === 'UNRESOLVED';
  return (
    <span
      className={cn(
        'rounded border px-1 py-0.5 font-mono text-[0.625rem] leading-none',
        unresolved ? 'border-unresolved text-unresolved font-semibold' : 'text-muted-foreground',
      )}
    >
      {labelFor(RESOLUTION_LABEL, resolution)}
    </span>
  );
}

/** "changed together in 34 commits, 81% of the time" */
export function cochangeText(stats: NonNullable<Evidence['cochange']>): string {
  return `changed together in ${formatCount(stats.support)} commits, ${formatRate(stats.confidence)} of the time`;
}

/**
 * Vertical chain of FileLink steps with edge labels (spec §9). Each evidence entry is one edge;
 * UNRESOLVED steps use the unresolved colour, co-change steps show support and confidence.
 */
export function EvidencePath({ evidence, className }: { evidence: Evidence[]; className?: string }) {
  if (evidence.length === 0) {
    return <p className="text-muted-foreground text-xs">Changed in this pull request.</p>;
  }
  return (
    <ol className={cn('space-y-1', className)} aria-label="Evidence path">
      <li className="min-w-0">
        <FileLink target={evidence[0]!.from} />
      </li>
      {evidence.map((e, i) => {
        const unresolved = e.resolution === 'UNRESOLVED';
        return (
          <li key={i} className="min-w-0 space-y-1">
            <div
              className={cn(
                'flex flex-wrap items-center gap-1.5 pl-1 text-xs',
                unresolved ? 'text-unresolved' : 'text-muted-foreground',
              )}
            >
              <ArrowDown aria-hidden="true" className="size-3" />
              <span>{labelFor(EDGE_KIND_LABEL, e.edgeKind)}</span>
              <ResolutionTag resolution={e.resolution} />
              {e.cochange && <span>{cochangeText(e.cochange)}</span>}
            </div>
            <FileLink target={e.to} />
          </li>
        );
      })}
    </ol>
  );
}

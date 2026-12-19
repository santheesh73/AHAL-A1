import type { ReactNode } from 'react';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

/**
 * Labelled stand-in for a section a later milestone builds (F0 skeleton). `milestone` says which;
 * `children` shows the loaded fields so the mock data is visible.
 */
export function PlaceholderCard({
  title,
  milestone,
  children,
}: {
  title: string;
  milestone: string;
  children?: ReactNode;
}) {
  return (
    <Card className="border-dashed">
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2 text-base">
          {title}
          <span className="text-muted-foreground rounded border px-1.5 py-0.5 font-mono text-xs font-normal">
            {milestone}
          </span>
        </CardTitle>
      </CardHeader>
      {children && <CardContent className="text-sm">{children}</CardContent>}
    </Card>
  );
}

/** Small key/value list for placeholder bodies. */
export function FieldList({ fields }: { fields: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
      {fields.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

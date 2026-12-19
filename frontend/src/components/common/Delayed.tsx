import { type ReactNode, useEffect, useState } from 'react';

/** Renders children only after `ms` (spec §10: skeletons appear after 200 ms, never as a flash). */
export function Delayed({ ms = 200, children }: { ms?: number; children: ReactNode }) {
  const [show, setShow] = useState(ms <= 0);
  useEffect(() => {
    if (ms <= 0) return;
    const timer = window.setTimeout(() => setShow(true), ms);
    return () => window.clearTimeout(timer);
  }, [ms]);
  return show ? <>{children}</> : null;
}

import { useQueryClient } from '@tanstack/react-query';
import { FlaskConical, X } from 'lucide-react';
import { useCallback, useEffect, useId, useState, useSyncExternalStore } from 'react';

import { mockEndpoints, statesFor } from './registry';
import {
  getMockState,
  getMockStates,
  resetMockStates,
  setMockState,
  subscribeMockState,
} from './state';

import { Button } from '@/components/ui/button';
import { ENDPOINT_QUERY_ROOT } from '@/lib/query';


/** Dev-only switcher for each endpoint's mock state (spec §5.6). Toggle with Ctrl+Shift+M. */
export function MockPanel() {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const headingId = useId();
  // Re-render on any state change; the snapshot is a stable string.
  useSyncExternalStore(subscribeMockState, () => JSON.stringify(getMockStates()));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault();
        setOpen((o) => !o);
      }
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const invalidate = useCallback(
    (endpointId?: string) => {
      const root = endpointId ? ENDPOINT_QUERY_ROOT[endpointId] : undefined;
      if (endpointId && !root) return;
      void queryClient.invalidateQueries(root ? { queryKey: [root] } : undefined);
    },
    [queryClient],
  );

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-dev-only=""
        className="fixed right-4 bottom-4 z-50 shadow-md"
        onClick={() => setOpen(true)}
        aria-keyshortcuts="Control+Shift+M"
      >
        <FlaskConical aria-hidden="true" />
        Mocks
      </Button>
    );
  }

  return (
    <section
      data-dev-only=""
      aria-labelledby={headingId}
      className="bg-popover text-popover-foreground fixed right-4 bottom-4 z-50 flex max-h-[80vh] w-80 flex-col rounded-lg border shadow-lg"
    >
      <header className="flex items-center justify-between border-b px-3 py-2">
        <h2 id={headingId} className="text-sm font-semibold">
          Mock states
        </h2>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              resetMockStates();
              invalidate();
            }}
          >
            Reset all
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close mock states"
            onClick={() => setOpen(false)}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      </header>
      <ul className="space-y-2 overflow-y-auto p-3">
        {mockEndpoints.map((endpoint) => {
          const selectId = `mock-${endpoint.id}`;
          return (
            <li key={endpoint.id} className="grid grid-cols-[1fr_9rem] items-center gap-2">
              <label htmlFor={selectId} className="truncate font-mono text-xs" title={endpoint.path}>
                {endpoint.id} {endpoint.method} {endpoint.path}
              </label>
              <select
                id={selectId}
                className="border-input bg-background h-8 rounded-md border px-2 text-xs"
                value={getMockState(endpoint.id)}
                onChange={(event) => {
                  setMockState(endpoint.id, event.target.value);
                  invalidate(endpoint.id);
                }}
              >
                {statesFor(endpoint.id).map((state) => (
                  <option key={state} value={state}>
                    {state}
                  </option>
                ))}
              </select>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

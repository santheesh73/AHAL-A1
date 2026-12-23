import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import report from '../../../../../shared/contracts/mocks/E10/high.json';
import { useDismissItem } from './useDismissItem';
import { useUndoDismissal } from './useUndoDismissal';

import { bindQueryClient } from '@/lib/api';
import { apiBaseUrl } from '@/lib/env';
import { queryKeys } from '@/lib/query';
import type { PredictionReportData } from '@/lib/types';
import { server } from '@/mocks/server';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), info: vi.fn(), error: vi.fn() }) }));
const { toast } = await import('sonner');

const body = report.body as unknown as PredictionReportData;
const predictionId = body.id ?? 'pred_missing';
const itemId = body.items[0]!.id;

const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  HttpResponse.json(
    { type: 'about:blank', title: code, status, code, detail: code, instance: '/', requestId: 'r', ...extra },
    { status },
  );

let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>{children}</QueryClientProvider>
);
const dismissedOf = () =>
  qc.getQueryData<PredictionReportData>(queryKeys.prediction(predictionId))?.items[0]?.dismissed;

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  bindQueryClient(qc);
  qc.setQueryData(queryKeys.prediction(predictionId), {
    ...body,
    items: body.items.map((i) => ({ ...i, dismissed: null })),
  });
});
afterEach(() => {
  vi.clearAllMocks();
  bindQueryClient(null);
});

const dismissUrl = `${apiBaseUrl}/predictions/${predictionId}/items/${itemId}/dismissals`;

/** Puts E07 (two windows) and E14 of this and another repo in the cache; says which became stale. */
const watchMetrics = () => {
  const keys = [
    queryKeys.overview(body.repoId, '7d'),
    queryKeys.overview(body.repoId, '30d'),
    queryKeys.accuracy(body.repoId),
    queryKeys.overview('repo_other', '30d'),
  ];
  for (const k of keys) qc.setQueryData(k, {});
  return () => keys.map((k) => qc.getQueryState(k)?.isInvalidated);
};

describe('useDismissItem', () => {
  it('sets dismissed optimistically, then to the real id, with an Undo toast', async () => {
    server.use(
      http.post(dismissUrl, async () => {
        await new Promise((r) => setTimeout(r, 300));
        return HttpResponse.json(
          {
            id: 'dis_real',
            predictionId,
            itemId,
            reason: 'test_only',
            note: null,
            createdAt: '2026-12-01T00:00:00Z',
            undoableUntil: '2026-12-02T00:00:00Z',
          },
          { status: 201 },
        );
      }),
    );
    const stale = watchMetrics();
    const { result } = renderHook(() => useDismissItem(predictionId), { wrapper });
    act(() => result.current.mutate({ itemId, reason: 'test_only' }));
    await waitFor(() => expect(dismissedOf()?.reason).toBe('test_only'));
    expect(dismissedOf()?.dismissalId).toBe('dis_pending');
    await waitFor(() => expect(dismissedOf()?.dismissalId).toBe('dis_real'));
    expect(stale()).toEqual([true, true, true, false]);
    expect(toast.success).toHaveBeenCalledWith(
      'Marked as wrong',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
    );
  });

  it('rolls back on error', async () => {
    server.use(http.post(dismissUrl, () => problem(500, 'internal')));
    const stale = watchMetrics();
    const { result } = renderHook(() => useDismissItem(predictionId), { wrapper });
    act(() => result.current.mutate({ itemId, reason: 'other', note: 'n' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(dismissedOf()).toBeNull();
    expect(toast.error).toHaveBeenCalled();
    expect(stale()).toEqual([false, false, false, false]);
  });

  it('on 409 keeps it dismissed under existingDismissalId', async () => {
    server.use(
      http.post(dismissUrl, () => problem(409, 'conflict', { existingDismissalId: 'dis_existing' })),
    );
    const { result } = renderHook(() => useDismissItem(predictionId), { wrapper });
    act(() => result.current.mutate({ itemId, reason: 'not_relevant' }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(dismissedOf()).toEqual({ dismissalId: 'dis_existing', reason: 'not_relevant' });
    expect(toast.info).toHaveBeenCalledWith('You already marked this');
  });
});

describe('useUndoDismissal', () => {
  beforeEach(() => {
    qc.setQueryData<PredictionReportData>(queryKeys.prediction(predictionId), (r) =>
      r && {
        ...r,
        items: r.items.map((i, n) =>
          n === 0 ? { ...i, dismissed: { dismissalId: 'dis_1', reason: 'test_only' } } : i,
        ),
      },
    );
  });

  it('clears dismissed', async () => {
    const stale = watchMetrics();
    server.use(http.delete(`${apiBaseUrl}/dismissals/dis_1`, () => new HttpResponse(null, { status: 204 })));
    const { result } = renderHook(() => useUndoDismissal(predictionId), { wrapper });
    act(() => result.current.mutate({ dismissalId: 'dis_1', itemId }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(dismissedOf()).toBeNull();
    expect(stale()).toEqual([true, true, true, false]);
  });

  it('the toast does nothing once the row has undone the same dismissal', async () => {
    let deletes = 0;
    server.use(
      http.delete(`${apiBaseUrl}/dismissals/dis_1`, () => {
        deletes += 1;
        return deletes === 1 ? new HttpResponse(null, { status: 204 }) : problem(404, 'not_found');
      }),
    );
    const { result } = renderHook(
      () => ({ row: useUndoDismissal(predictionId), toast: useUndoDismissal(predictionId) }),
      { wrapper },
    );
    act(() => result.current.row.mutate({ dismissalId: 'dis_1', itemId }));
    await waitFor(() => expect(result.current.row.isSuccess).toBe(true));
    act(() => result.current.toast.mutate({ dismissalId: 'dis_1', itemId }));
    await new Promise((r) => setTimeout(r, 50));
    expect(deletes).toBe(1);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('marked again under the same id, it can be undone again', async () => {
    let deletes = 0;
    server.use(
      http.delete(`${apiBaseUrl}/dismissals/dis_1`, () => {
        deletes += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { result } = renderHook(() => useUndoDismissal(predictionId), { wrapper });
    act(() => result.current.mutate({ dismissalId: 'dis_1', itemId }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    qc.setQueryData<PredictionReportData>(queryKeys.prediction(predictionId), (r) =>
      r && {
        ...r,
        items: r.items.map((i, n) => (n === 0 ? { ...i, dismissed: { dismissalId: 'dis_1', reason: 'other' } } : i)),
      },
    );
    act(() => result.current.mutate({ dismissalId: 'dis_1', itemId }));
    await waitFor(() => expect(deletes).toBe(2));
    await waitFor(() => expect(qc.isMutating()).toBe(0));
    expect(dismissedOf()).toBeNull();
  });

  it('on 410 restores the dismissal and toasts', async () => {
    server.use(http.delete(`${apiBaseUrl}/dismissals/dis_1`, () => problem(410, 'undo_window_expired')));
    const { result } = renderHook(() => useUndoDismissal(predictionId), { wrapper });
    act(() => result.current.mutate({ dismissalId: 'dis_1', itemId }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(dismissedOf()).toEqual({ dismissalId: 'dis_1', reason: 'test_only' });
    expect(toast.error).toHaveBeenCalledWith('Undo window has passed', expect.anything());
  });

  it('ignores a second undo while the first runs (row and toast), and restores on error', async () => {
    let deletes = 0;
    server.use(
      http.delete(`${apiBaseUrl}/dismissals/dis_1`, () => {
        deletes += 1;
        return problem(500, 'internal');
      }),
    );
    const { result } = renderHook(
      () => ({ row: useUndoDismissal(predictionId), toast: useUndoDismissal(predictionId) }),
      { wrapper },
    );
    act(() => {
      result.current.row.mutate({ dismissalId: 'dis_1', itemId });
      result.current.row.mutate({ dismissalId: 'dis_1', itemId });
      result.current.toast.mutate({ dismissalId: 'dis_1', itemId });
    });
    await waitFor(() => expect(result.current.row.isError).toBe(true));
    expect(deletes).toBe(1);
    expect(dismissedOf()).toEqual({ dismissalId: 'dis_1', reason: 'test_only' });

    // Once it has failed, trying again is a new request.
    act(() => result.current.row.mutate({ dismissalId: 'dis_1', itemId }));
    await waitFor(() => expect(deletes).toBe(2));
    await waitFor(() => expect(qc.isMutating()).toBe(0));
  });
});

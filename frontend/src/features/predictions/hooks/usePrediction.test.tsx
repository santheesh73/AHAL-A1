import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import fixture from '../../../../../shared/contracts/mocks/E10/high.json';
import { useDismissItem } from './useDismissItem';
import { usePrediction } from './usePrediction';
import { useUndoDismissal } from './useUndoDismissal';

import { bindQueryClient } from '@/lib/api';
import { apiBaseUrl } from '@/lib/env';
import { queryKeys } from '@/lib/query';
import type { PredictionReportData } from '@/lib/types';
import { server } from '@/mocks/server';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), info: vi.fn(), error: vi.fn() }) }));

const body = fixture.body;
const ID = body.id;
const itemId = body.items[0]!.id;
const COMMENT = 'https://github.com/team-ragnarok/storefront/pull/482#issuecomment-1';
const url = (path: string) => `${apiBaseUrl}${path}`;
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

let qc: QueryClient;
let requests = 0;
/** What E10 answers now. */
let report: Record<string, unknown>;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>{children}</QueryClientProvider>
);
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  bindQueryClient(qc);
  requests = 0;
  report = { ...body, items: body.items.map((i) => ({ ...i, dismissed: null })), commentUrl: null };
  server.use(
    http.get(url(`/predictions/${ID}`), () => {
      requests += 1;
      return HttpResponse.json(report);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  qc.clear();
  bindQueryClient(null);
});

describe('waiting for the PR comment link', () => {
  const load = async (createdAt: string) => {
    report = { ...report, createdAt };
    const view = renderHook(() => usePrediction(ID), { wrapper });
    await vi.waitFor(() => expect(view.result.current.data).toBeDefined());
    return view.result;
  };
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  it('a new report asks every 15 s until the link is there, then stops', async () => {
    const result = await load(minutesAgo(0));
    expect(requests).toBe(1);
    await advance(15_500);
    await vi.waitFor(() => expect(requests).toBe(2));
    report = { ...report, commentUrl: COMMENT };
    await advance(15_500);
    await vi.waitFor(() => expect(result.current.data?.commentUrl).toBe(COMMENT));
    expect(requests).toBe(3);
    await advance(60_000);
    expect(requests).toBe(3);
  });

  it('stops 5 minutes after the report was made', async () => {
    await load(minutesAgo(4.5));
    await advance(16_000);
    await vi.waitFor(() => expect(requests).toBe(2));
    await advance(5 * 60_000);
    const total = requests;
    expect(total).toBeLessThanOrEqual(4);
    await advance(5 * 60_000);
    expect(requests).toBe(total);
  });

  it.each([
    ['an older report', () => ({ createdAt: minutesAgo(6) })],
    ['a report that has the link', () => ({ createdAt: minutesAgo(0), commentUrl: COMMENT })],
  ])('does not poll %s', async (_name, patch) => {
    const { createdAt, ...rest } = patch();
    report = { ...report, ...rest };
    await load(createdAt);
    await advance(60_000);
    expect(requests).toBe(1);
  });

  it('does not poll in a hidden tab', async () => {
    await load(minutesAgo(0));
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void window.dispatchEvent(new Event('visibilitychange')));
    await advance(60_000);
    expect(requests).toBe(1);
    hidden.mockRestore();
    act(() => void window.dispatchEvent(new Event('visibilitychange')));
  });
});

describe('a refetch while a dismissal or undo is in flight', () => {
  const shown = () => qc.getQueryData<PredictionReportData>(queryKeys.prediction(ID));
  const dismissal = { dismissalId: 'dis_1', reason: 'test_only' };
  /** Holds a response until released. */
  const gate = () => {
    let release = () => {};
    const opened = new Promise<void>((r) => (release = r));
    return { opened, release };
  };
  const withDismissed = (dismissed: typeof dismissal | null) => ({
    ...report,
    items: body.items.map((i, n) => ({ ...i, dismissed: n === 0 ? dismissed : null })),
  });
  const load = async () => {
    const view = renderHook(
      () => ({ report: usePrediction(ID), dismiss: useDismissItem(ID), undo: useUndoDismissal(ID) }),
      { wrapper },
    );
    await waitFor(() => expect(view.result.current.report.data).toBeDefined());
    return view.result;
  };

  it('keeps the dismissal, and takes the rest of the new report', async () => {
    const post = gate();
    server.use(
      http.post(url(`/predictions/${ID}/items/${itemId}/dismissals`), async () => {
        await post.opened;
        return HttpResponse.json({ id: 'dis_1', reason: 'test_only', undoableUntil: null }, { status: 201 });
      }),
    );
    const result = await load();
    act(() => result.current.dismiss.mutate({ itemId, reason: 'test_only' }));
    await waitFor(() => expect(shown()?.items[0]?.dismissed?.reason).toBe('test_only'));

    report = { ...report, commentUrl: COMMENT };
    await act(() => qc.refetchQueries({ queryKey: queryKeys.prediction(ID) }));
    expect(shown()?.commentUrl).toBe(COMMENT);
    expect(shown()?.items[0]?.dismissed?.reason).toBe('test_only');
    post.release();
    await waitFor(() => expect(shown()?.items[0]?.dismissed).toEqual(dismissal));
  });

  it('keeps the undo', async () => {
    const del = gate();
    server.use(
      http.delete(url('/dismissals/dis_1'), async () => {
        await del.opened;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    report = withDismissed(dismissal);
    const result = await load();
    act(() => result.current.undo.mutate({ dismissalId: 'dis_1', itemId }));
    await waitFor(() => expect(shown()?.items[0]?.dismissed).toBeNull());
    await act(() => qc.refetchQueries({ queryKey: queryKeys.prediction(ID) }));
    expect(shown()?.items[0]?.dismissed).toBeNull();
    del.release();
    await waitFor(() => expect(result.current.undo.isSuccess).toBe(true));
    expect(shown()?.items[0]?.dismissed).toBeNull();
  });

  describe('no answer in time', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    const mark = async (onPost: () => void) => {
      server.use(
        http.post(url(`/predictions/${ID}/items/${itemId}/dismissals`), () => {
          onPost();
          return delay('infinite');
        }),
      );
      const result = await load();
      act(() => result.current.dismiss.mutate({ itemId, reason: 'test_only' }));
      await waitFor(() => expect(shown()?.items[0]?.dismissed?.dismissalId).toBe('dis_pending'));
      await advance(30_500);
      return result;
    };

    it('a dismissal that was stored all the same is shown', async () => {
      await mark(() => (report = withDismissed(dismissal)));
      await waitFor(() => expect(shown()?.items[0]?.dismissed).toEqual(dismissal));
    });

    it('a dismissal that was not stored is taken back', async () => {
      await mark(() => {});
      await waitFor(() => expect(shown()?.items[0]?.dismissed).toBeNull());
    });

    it('is taken back too when the report cannot be loaded', async () => {
      await mark(() => server.use(http.get(url(`/predictions/${ID}`), () => new HttpResponse(null, { status: 500 }))));
      await waitFor(() => expect(shown()?.items[0]?.dismissed).toBeNull());
    });

    it('an undo that was stored all the same stays', async () => {
      server.use(
        http.delete(url('/dismissals/dis_1'), () => {
          report = withDismissed(null);
          return delay('infinite');
        }),
      );
      report = withDismissed(dismissal);
      const result = await load();
      act(() => result.current.undo.mutate({ dismissalId: 'dis_1', itemId }));
      await advance(30_500);
      await waitFor(() => expect(result.current.undo.isError).toBe(true));
      await advance(500);
      expect(shown()?.items[0]?.dismissed).toBeNull();
      expect(requests).toBe(2);
    });
  });

  it('409: shows the reason chosen before, not the one just picked', async () => {
    server.use(
      http.post(url(`/predictions/${ID}/items/${itemId}/dismissals`), () => {
        report = withDismissed(dismissal);
        return HttpResponse.json(
          { type: 'about:blank', title: 'c', status: 409, code: 'conflict', detail: 'c', instance: '/', requestId: 'r', existingDismissalId: 'dis_1' },
          { status: 409 },
        );
      }),
    );
    const result = await load();
    act(() => result.current.dismiss.mutate({ itemId, reason: 'not_relevant' }));
    await waitFor(() => expect(shown()?.items[0]?.dismissed).toEqual(dismissal));
  });

  it('a report requested before the dismissal was stored, answered after it, does not undo it', async () => {
    const [post, get] = [gate(), gate()];
    server.use(
      http.post(url(`/predictions/${ID}/items/${itemId}/dismissals`), async () => {
        await post.opened;
        return HttpResponse.json({ id: 'dis_1', reason: 'test_only', undoableUntil: null }, { status: 201 });
      }),
    );
    const result = await load();
    act(() => result.current.dismiss.mutate({ itemId, reason: 'test_only' }));
    await waitFor(() => expect(shown()?.items[0]?.dismissed).not.toBeNull());
    const old = report;
    server.use(
      http.get(url(`/predictions/${ID}`), async () => {
        await get.opened;
        return HttpResponse.json(old);
      }),
    );
    const refetched = qc.refetchQueries({ queryKey: queryKeys.prediction(ID) });
    post.release();
    await waitFor(() => expect(shown()?.items[0]?.dismissed).toEqual(dismissal));
    get.release();
    await refetched;
    await new Promise((r) => setTimeout(r, 50));
    expect(shown()?.items[0]?.dismissed).toEqual(dismissal);
  });
});

import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
const { toast } = await import('sonner');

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
  vi.clearAllMocks();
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
    ['a report from the future (the clock here is behind)', () => ({ createdAt: minutesAgo(-10) })],
    ['a report that has the link', () => ({ createdAt: minutesAgo(0), commentUrl: COMMENT })],
  ])('does not poll %s', async (_name, patch) => {
    const { createdAt, ...rest } = patch();
    report = { ...report, ...rest };
    await load(createdAt);
    await advance(60_000);
    expect(requests).toBe(1);
  });

  it('stops when access to the report is lost', async () => {
    await load(minutesAgo(0));
    server.use(
      http.get(url(`/predictions/${ID}`), () => {
        requests += 1;
        return HttpResponse.json(
          { type: 'about:blank', title: 'n', status: 404, code: 'not_found', detail: 'n', instance: '/', requestId: 'r' },
          { status: 404 },
        );
      }),
    );
    await advance(15_500);
    await vi.waitFor(() => expect(qc.getQueryState(queryKeys.prediction(ID))?.status).toBe('error'));
    await advance(60_000);
    expect(requests).toBe(2);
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
      () => ({ report: usePrediction(ID), dismiss: useDismissItem(ID), second: useDismissItem(ID), undo: useUndoDismissal(ID) }),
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

    it('two items checked by the same failing refetch are both taken back, without claiming otherwise', async () => {
      const other = body.items[1]!.id;
      server.use(http.post(url(`/predictions/${ID}/items/:item/dismissals`), () => delay('infinite')));
      const result = await load();
      server.use(
        http.get(url(`/predictions/${ID}`), async () => {
          requests += 1;
          await delay(3000);
          return new HttpResponse(null, { status: 500 });
        }),
      );
      act(() => result.current.dismiss.mutate({ itemId, reason: 'test_only' }));
      await advance(1000);
      act(() => result.current.second.mutate({ itemId: other, reason: 'other' }));
      await waitFor(() => expect(shown()?.items[1]?.dismissed?.dismissalId).toBe('dis_pending'));
      // The second check starts while the first is waiting, and replaces its request.
      await advance(31_000);
      expect(requests).toBe(3);
      await advance(4000);
      await waitFor(() => expect(qc.isFetching()).toBe(0));
      await waitFor(() => expect(shown()?.items.slice(0, 2).map((i) => i.dismissed)).toEqual([null, null]));
      expect(toast.info).not.toHaveBeenCalled();
    });

    it('is taken back when the browser is offline by then', async () => {
      try {
        await mark(() => onlineManager.setOnline(false));
        await waitFor(() => expect(shown()?.items[0]?.dismissed).toBeNull());
        expect(toast.info).not.toHaveBeenCalled();
      } finally {
        onlineManager.setOnline(true);
      }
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

  describe('another item is marked while the report is being checked', () => {
    const other = body.items[1]!.id;
    /** Marks the first item, then the second while the refetch the first one asked for is running. */
    const markBoth = async (onPost: () => Promise<Response> | Response) => {
      const check = gate();
      server.use(
        http.post(url(`/predictions/${ID}/items/${itemId}/dismissals`), onPost),
        http.post(url(`/predictions/${ID}/items/${other}/dismissals`), () =>
          HttpResponse.json({ id: 'dis_2', reason: 'other', undoableUntil: null }, { status: 201 }),
        ),
      );
      const result = await load();
      server.use(
        http.get(url(`/predictions/${ID}`), async () => {
          requests += 1;
          const answer = report;
          await check.opened;
          return HttpResponse.json(answer);
        }),
      );
      act(() => result.current.dismiss.mutate({ itemId, reason: 'not_relevant' }));
      return {
        markOther: async () => {
          await waitFor(() => expect(requests).toBe(2));
          act(() => result.current.dismiss.mutate({ itemId: other, reason: 'other' }));
          await waitFor(() => expect(shown()?.items[1]?.dismissed?.dismissalId).toBe('dis_2'));
          check.release();
        },
      };
    };
    const conflict = () => {
      report = withDismissed(dismissal);
      return HttpResponse.json(
        { type: 'about:blank', title: 'c', status: 409, code: 'conflict', detail: 'c', instance: '/', requestId: 'r', existingDismissalId: 'dis_1' },
        { status: 409 },
      );
    };

    it('409: the first still gets its stored reason, and the second stays marked', async () => {
      const { markOther } = await markBoth(conflict);
      await markOther();
      await waitFor(() => expect(shown()?.items[0]?.dismissed).toEqual(dismissal));
      expect(shown()?.items[1]?.dismissed).toEqual({ dismissalId: 'dis_2', reason: 'other' });
    });

    it('no answer in time: the first still shows what is stored', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { markOther } = await markBoth(async () => {
        await delay('infinite');
        return new Response();
      });
      await advance(30_500);
      await markOther();
      await waitFor(() => expect(shown()?.items[0]?.dismissed).toBeNull());
      expect(shown()?.items[1]?.dismissed).toEqual({ dismissalId: 'dis_2', reason: 'other' });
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

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';

import settings from '../../../../../shared/contracts/mocks/E15/default.json';
import { useSaveSettings } from './useSaveSettings';

import { bindQueryClient } from '@/lib/api';
import { apiBaseUrl } from '@/lib/env';
import { queryKeys } from '@/lib/query';
import type { RepoSettingsData } from '@/lib/types';
import { server } from '@/mocks/server';

const repoId = 'repo_01JD8Y6Q3W';
const data = settings.body as unknown as RepoSettingsData;
let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>{children}</QueryClientProvider>
);

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  bindQueryClient(qc);
});
afterEach(() => bindQueryClient(null));

it("sends the form's ETag as If-Match, not the cache's newer one, and stores the response", async () => {
  // A background refetch moved the cache on to another admin's save.
  qc.setQueryData(queryKeys.settings(repoId), { data, etag: '"cache-newer"' });
  qc.setQueryData(queryKeys.overview(repoId, '30d'), {});
  qc.setQueryData(queryKeys.accuracy(repoId), {});
  let ifMatch: string | null = null;
  server.use(
    http.patch(`${apiBaseUrl}/repos/:repoId/settings`, ({ request }) => {
      ifMatch = request.headers.get('If-Match');
      return HttpResponse.json(data, { headers: { ETag: '"after-save"' } });
    }),
  );
  const { result } = renderHook(() => useSaveSettings(repoId), { wrapper });
  await act(() => result.current.mutateAsync({ patch: { commentThreshold: 40 }, etag: '"form-snapshot"' }));
  expect(ifMatch).toBe('"form-snapshot"');
  expect(qc.getQueryData(queryKeys.settings(repoId))).toEqual({ data, etag: '"after-save"' });
  // What E07 and E14 say may depend on the settings.
  expect(qc.getQueryState(queryKeys.overview(repoId, '30d'))?.isInvalidated).toBe(true);
  expect(qc.getQueryState(queryKeys.accuracy(repoId))?.isInvalidated).toBe(true);
});

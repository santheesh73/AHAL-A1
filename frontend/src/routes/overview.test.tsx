import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createAppRouter } from '@/lib/router';
import { server } from '@/mocks/server';
import { testQueryClient } from '@/test/render';

describe('S3 window selector', () => {
  it('refetches only E07 and writes ?window=', async () => {
    const router = createAppRouter(
      testQueryClient(),
      createMemoryHistory({ initialEntries: ['/repos/repo_01JD8Y6Q3W'] }),
    );
    render(<RouterProvider router={router} />);
    await screen.findByText(/of call edges could not be resolved/, {}, { timeout: 3000 });

    const seen: string[] = [];
    const record = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      seen.push(`${request.method} ${url.pathname}${url.search}`);
    };
    server.events.on('request:start', record);
    try {
      await userEvent.click(screen.getByRole('button', { name: '90d' }));
      await waitFor(() => expect(router.state.location.search).toMatchObject({ window: '90d' }));
      await waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: 3000 });
      // Let any stray refetch show itself.
      await new Promise((resolve) => setTimeout(resolve, 300));
    } finally {
      server.events.removeListener('request:start', record);
    }
    expect(seen).toEqual(['GET /api/v1/repos/repo_01JD8Y6Q3W/overview?window=90d']);
    expect(screen.getByRole('button', { name: '90d' })).toHaveAttribute('aria-pressed', 'true');
  });
});

import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { QueryView } from './QueryView';

import { ApiError } from '@/lib/errors';
import { renderInRouter } from '@/test/render';

const error = (status: number, code: ApiError['code']) =>
  new ApiError({ status, code, title: code, detail: `${code} detail` });
const NOTICE = /Couldn't load the latest data/;

/** Keeps local state and a query whose refetch outcome the test sets. */
function Harness({ next, pageErrors, refreshNotice }: { next: unknown; pageErrors?: boolean; refreshNotice?: false | string }) {
  const [failure, setFailure] = useState<unknown>(null);
  return (
    <>
      <button type="button" onClick={() => setFailure(next)}>
        refetch fails
      </button>
      <QueryView
        query={{ data: 'cached', error: failure, isPending: false, refetch: () => setFailure(null) }}
        pageErrors={pageErrors}
        refreshNotice={refreshNotice}
      >
        {(data) => <input aria-label={data} defaultValue="" />}
      </QueryView>
    </>
  );
}

const fail = () => userEvent.click(screen.getByRole('button', { name: 'refetch fails' }));

describe('QueryView after a refetch fails', () => {
  it.each([
    [404, 'not_found', 'Page not found'],
    [403, 'forbidden', 'No access'],
  ] as const)('%s replaces the cached data with the status page', async (status, code, title) => {
    await renderInRouter(<Harness next={error(status, code)} />);
    expect(screen.getByLabelText('cached')).toBeInTheDocument();
    await fail();
    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.queryByLabelText('cached')).not.toBeInTheDocument();
  });

  it('404 in a section inside a page shows the error there', async () => {
    await renderInRouter(<Harness next={error(404, 'not_found')} pageErrors={false} />);
    await fail();
    expect(await screen.findByRole('alert')).toHaveTextContent('not_found detail');
    expect(screen.queryByLabelText('cached')).not.toBeInTheDocument();
  });

  it('500 keeps the data and what was typed, says so, and Retry clears it', async () => {
    await renderInRouter(<Harness next={error(500, 'internal')} />);
    await userEvent.type(screen.getByLabelText('cached'), 'typed');
    await fail();
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByLabelText('cached')).toHaveValue('typed');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(screen.getByLabelText('cached')).toHaveValue('typed');
  });

  it('no notice on 401 (the API client signs out) or where it is turned off', async () => {
    const refetch = vi.fn();
    const query = { data: 'cached', isPending: false, refetch };
    await renderInRouter(
      <>
        <QueryView query={{ ...query, error: error(401, 'unauthenticated') }}>{(d) => <p>{d}</p>}</QueryView>
        <QueryView query={{ ...query, error: error(500, 'internal') }} refreshNotice={false}>
          {(d) => <p>{d}</p>}
        </QueryView>
      </>,
    );
    expect(screen.getAllByText('cached')).toHaveLength(2);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });
});

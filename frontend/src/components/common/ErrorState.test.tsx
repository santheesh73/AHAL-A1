import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ErrorState } from './ErrorState';

import { ApiError, GENERIC_ERROR_TEXT } from '@/lib/errors';
import { renderWithProviders } from '@/test/render';


const err = (status: number, code: ApiError['code'], detail: string) =>
  new ApiError({ status, code, title: 't', detail, requestId: 'req-42' });

describe('ErrorState', () => {
  it('shows detail for 4xx', () => {
    renderWithProviders(<ErrorState error={err(409, 'conflict', 'Already dismissed.')} />);
    expect(screen.getByText('Already dismissed.')).toBeInTheDocument();
  });

  it('shows generic text for 5xx, plus Retry and the request ID', async () => {
    const onRetry = vi.fn();
    renderWithProviders(<ErrorState error={err(500, 'internal', 'stack trace')} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent(GENERIC_ERROR_TEXT);
    expect(screen.queryByText('stack trace')).not.toBeInTheDocument();
    expect(screen.getByText('Request ID req-42')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('handles non-API errors', () => {
    renderWithProviders(<ErrorState error={new Error('boom')} />);
    expect(screen.getByText(GENERIC_ERROR_TEXT)).toBeInTheDocument();
  });
});

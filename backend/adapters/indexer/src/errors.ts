/** Every failure in this adapter: wraps the third-party error with what we were doing. */
export class IndexerError extends Error {
  override readonly name = 'IndexerError';
  constructor(
    message: string,
    readonly context: Record<string, unknown> = {},
    options: { cause?: unknown } = {},
  ) {
    super(message, options);
  }
}

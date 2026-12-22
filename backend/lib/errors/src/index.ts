// @ahal/errors — error types shared by backend adapters and apps (not core: core stays dependency-free).

/** Thrown by typed stubs whose implementation belongs to a later milestone. The API maps it to 501. */
export class NotImplementedError extends Error {
  override readonly name = 'NotImplementedError';
  constructor(
    readonly milestone: string,
    what?: string,
  ) {
    super(`${what ? `${what}: ` : ''}not implemented yet (planned for milestone ${milestone})`);
  }
}

export const isNotImplementedError = (e: unknown): e is NotImplementedError =>
  e instanceof NotImplementedError;

export * from './secrets.js';

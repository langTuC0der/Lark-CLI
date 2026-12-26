import { describe, it, expect } from 'vitest';
import {
  ExitCode,
  PlarkError,
  UsageError,
  AuthExpiredError,
  NotFoundError,
} from '../../src/core/errors.js';

describe('ExitCode and PlarkError hierarchy', () => {
  it('exposes deterministic exit codes', () => {
    expect(ExitCode).toEqual({
      OK: 0,
      ERROR: 1,
      USAGE: 2,
      AUTH_EXPIRED: 3,
      NOT_FOUND: 4,
    });
  });

  it('sets exitCode 1 for PlarkError', () => {
    const err = new PlarkError('something failed', 'INTERNAL_ERR', ExitCode.ERROR, { retryable: false });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(PlarkError);
    expect(err.name).toBe('PlarkError');
    expect(err.code).toBe('INTERNAL_ERR');
    expect(err.exitCode).toBe(1);
    expect(err.details).toEqual({ retryable: false });
  });

  it('sets exitCode 2 for UsageError', () => {
    const err = new UsageError('invalid flag');
    expect(err).toBeInstanceOf(PlarkError);
    expect(err).toBeInstanceOf(UsageError);
    expect(err.name).toBe('UsageError');
    expect(err.exitCode).toBe(2);
  });

  it('sets exitCode 3 for AuthExpiredError', () => {
    const err = new AuthExpiredError('session expired');
    expect(err).toBeInstanceOf(PlarkError);
    expect(err).toBeInstanceOf(AuthExpiredError);
    expect(err.name).toBe('AuthExpiredError');
    expect(err.exitCode).toBe(3);
  });

  it('sets exitCode 4 for NotFoundError', () => {
    const err = new NotFoundError('record not found');
    expect(err).toBeInstanceOf(PlarkError);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.name).toBe('NotFoundError');
    expect(err.exitCode).toBe(4);
  });
});

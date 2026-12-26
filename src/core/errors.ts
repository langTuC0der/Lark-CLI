/** Deterministic CLI exit codes for plark. */
export const ExitCode = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH_EXPIRED: 3,
  NOT_FOUND: 4,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

/** Base error class carrying a machine-readable code and process exit code. */
export class PlarkError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly details?: unknown;

  constructor(
    message: string,
    code = 'PLARK_ERROR',
    exitCode: number = ExitCode.ERROR,
    details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

/** Raised for invalid flags, conflicting inputs, or malformed payloads (exit code 2). */
export class UsageError extends PlarkError {
  constructor(message: string, details?: unknown, code = 'USAGE_ERROR') {
    super(message, code, ExitCode.USAGE, details);
  }
}

/** Raised when the browser session is missing, expired, or redirected to login (exit code 3). */
export class AuthExpiredError extends PlarkError {
  constructor(
    message = 'Lark session is missing or expired. Run `plark auth login`.',
    details?: unknown,
    code = 'AUTH_EXPIRED',
  ) {
    super(message, code, ExitCode.AUTH_EXPIRED, details);
  }
}

/** Raised when a requested resource does not exist or lacks permission (exit code 4). */
export class NotFoundError extends PlarkError {
  constructor(message: string, details?: unknown, code = 'NOT_FOUND') {
    super(message, code, ExitCode.NOT_FOUND, details);
  }
}

/** A failure of an API call: `{ code, message, files? }`. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
    readonly files?: string[],
  ) {
    super(message);
  }
}

export function text(value: unknown, what: string, max = 20_000): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ApiError('invalid-argument', `${what} must be a non-empty string`);
  }
  if (value.length > max) throw new ApiError('invalid-argument', `${what} is too long`);
  return value;
}

export function fields(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new ApiError('invalid-argument', 'unexpected field');
  }
}

export function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ApiError('invalid-argument', `${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function integer(
  value: unknown,
  what: string,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ApiError('invalid-argument', `${what} must be an integer from ${min} to ${max}`);
  }
  return value;
}

export function oneOf<const T extends string>(
  value: unknown,
  what: string,
  choices: readonly T[],
): T {
  const choice = choices.find((candidate) => value === candidate);
  if (choice === undefined) {
    throw new ApiError('invalid-argument', `${what} must be one of ${choices.join(', ')}`);
  }
  return choice;
}

export function gitId(value: unknown, what: string): string | null {
  if (
    value === null ||
    (typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))
  ) {
    return value;
  }
  throw new ApiError('invalid-argument', `${what} must be a Git object id or null`);
}

export function isSha1(value: unknown): value is string {
  return typeof value === 'string' && value.length === 40 && /^[a-f0-9]{40}$/i.test(value);
}

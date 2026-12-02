/** The instant a deterministic render lives at (HOF §1). */
export const FIXED_INSTANT = '2026-01-01T12:00:00Z';

/** A small seeded generator (mulberry32): the same stream for the same seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Makes the render worker's clock and randomness repeatable (HOF §1), before the kit is loaded:
 * `Date` is fixed at 2026-01-01T12:00:00Z, `Intl.DateTimeFormat#format` without a date formats
 * that instant, and `Math.random`, `crypto.randomUUID` and `crypto.getRandomValues` draw from
 * generators seeded with 1. The time zone is `TZ=UTC`, set by the parent in the worker's
 * environment, since it is read when the process starts.
 */
export function installDeterminism(): void {
  const instant = new Date(FIXED_INSTANT).getTime();
  const RealDate = Date;
  globalThis.Date = new Proxy(RealDate, {
    apply: () => new RealDate(instant).toString(),
    construct: (target, args) =>
      args.length === 0
        ? new RealDate(instant)
        : Reflect.construct(target, args as ConstructorParameters<DateConstructor>),
    get: (target, key, receiver) =>
      key === 'now' ? () => instant : Reflect.get(target, key, receiver),
  });

  const RealFormat = Intl.DateTimeFormat;
  const formatGetter = Object.getOwnPropertyDescriptor(RealFormat.prototype, 'format')?.get;
  class FixedDateTimeFormat extends RealFormat {
    override formatToParts(date?: Date | number): Intl.DateTimeFormatPart[] {
      return super.formatToParts(date === undefined ? instant : date);
    }
  }
  // `format` is an accessor that returns a bound function.
  Object.defineProperty(FixedDateTimeFormat.prototype, 'format', {
    configurable: true,
    get(this: Intl.DateTimeFormat) {
      const bound = formatGetter?.call(this) as (date?: Date | number) => string;
      return (date?: Date | number) => bound(date === undefined ? instant : date);
    },
  });
  // `Intl.DateTimeFormat(...)` works without `new`: a class alone would throw.
  Intl.DateTimeFormat = new Proxy(FixedDateTimeFormat, {
    apply: (target, _this, args) =>
      new target(...(args as ConstructorParameters<typeof RealFormat>)),
  }) as unknown as typeof Intl.DateTimeFormat;

  const random = mulberry32(1);
  Math.random = random;
  const webcrypto = globalThis.crypto;
  const define = (name: string, value: unknown) =>
    Object.defineProperty(webcrypto, name, { value, configurable: true, writable: true });
  define('getRandomValues', <T extends ArrayBufferView | null>(array: T): T => {
    if (array === null) return array;
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
    return array;
  });
  define('randomUUID', () => {
    const b = new Uint8Array(16);
    for (let i = 0; i < 16; i++) b[i] = Math.floor(random() * 256);
    b[6] = ((b[6] as number) & 0x0f) | 0x40;
    b[8] = ((b[8] as number) & 0x3f) | 0x80;
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  });
}

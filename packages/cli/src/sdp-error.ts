import type { Finding } from '@studio/core';
import type { ErrorCode } from './sdp-schemas.js';

export class SdpError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly findings?: Finding[],
  ) {
    super(message);
  }
}

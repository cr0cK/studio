/** Default port of the studio server. */
export const DEFAULT_PORT = 4310;

export function serverUrl(port: number = DEFAULT_PORT): string {
  return `http://localhost:${port}`;
}

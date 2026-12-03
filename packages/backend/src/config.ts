export const DEFAULT_CORS_ORIGIN = 'http://localhost:5173';

/**
 * Parses a comma-separated `CORS_ORIGIN` value into a list of allowed origins.
 * Trims whitespace, strips trailing slashes (browser `Origin` headers never include one),
 * and falls back to the local dev origin when unset or blank.
 */
export function parseCorsOrigins(raw: string | undefined): string[] {
  if (!raw) return [DEFAULT_CORS_ORIGIN];
  const origins = raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0);
  return origins.length > 0 ? origins : [DEFAULT_CORS_ORIGIN];
}

/**
 * Parses `TRUST_PROXY` for Express's `trust proxy` setting.
 * Accepts `'true'` or `'1'` (1 hop, safe behind Railway and for rate limiting) or a
 * positive integer hop count (e.g. `'2'`). Everything else disables it (`false`).
 */
export function parseTrustProxy(raw: string | undefined): number | false {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') return 1;
  if (/^\d+$/.test(normalized)) {
    const hops = Number(normalized);
    return hops > 0 ? hops : false;
  }
  return false;
}

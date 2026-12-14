/**
 * report-upstream.js — typed error for a refused NEO data request (ETP-6661).
 *
 * A `source: 'neo'` report asks NEO for its rows. When NEO answers non-2xx the
 * report-server used to throw a plain `Error`, so `/render` answered 500 for
 * what is usually a refusal the caller caused (e.g. 400
 * `organization_not_resolved`). This module keeps NEO's status and JSON body
 * so `respondRenderError` can answer with them:
 *
 *   - 4xx (except 401) → same status, NEO's body plus a `code`;
 *   - 401 and 5xx      → 502 `REPORT_DATA_UPSTREAM_FAILED` (a 401 here is the
 *     report-server's own credential to NEO failing, not the user's session,
 *     which `resolveReportSession` already validated; passing it through would
 *     make the SPA log the user out);
 *   - network failures stay a plain `Error` (500), as before.
 *
 * The `message` keeps the exact text the server has always logged.
 */

export class ReportUpstreamError extends Error {
  constructor(status, body, text) {
    super(`Report data request failed (${status}): ${String(text ?? '').slice(0, 200)}`);
    this.name = 'ReportUpstreamError';
    this.status = status;
    this.body = body;
  }
}

/** Builds the error from NEO's status and raw answer text; `body` is its JSON object or null. */
export function reportUpstreamError(status, text) {
  let body = null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed;
  } catch { /* not JSON (HTML error page, empty body): body stays null */ }
  return new ReportUpstreamError(status, body, text);
}

/** `{ status, body }` of the HTTP answer for a ReportUpstreamError. */
export function reportUpstreamErrorBody(e) {
  const passThrough = e.status >= 400 && e.status < 500 && e.status !== 401;
  if (!passThrough) {
    return { status: 502, body: { error: e.message, code: 'REPORT_DATA_UPSTREAM_FAILED' } };
  }
  if (!e.body) return { status: e.status, body: { error: e.message, code: 'REPORT_DATA_REJECTED' } };
  return { status: e.status, body: { ...e.body, code: e.body.code || e.body.error || 'REPORT_DATA_REJECTED' } };
}

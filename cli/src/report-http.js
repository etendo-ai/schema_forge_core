/**
 * report-http.js — how the report server writes its JSON answers (ETP-6601):
 * gzip when the client accepts it, and a `Server-Timing` header that says
 * where the time went. A module of its own because `server.js` listens on
 * import.
 */
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';

const gzipAsync = promisify(gzip);
/** Below this the gzip overhead is not worth it. */
const MIN_GZIP_BYTES = 1024;

/** True when `Accept-Encoding` names gzip without refusing it (`q=0`). */
function acceptsGzip(header) {
  return String(header || '').split(',').some((entry) => {
    const [name, ...params] = entry.split(';').map((s) => s.trim().toLowerCase());
    return name === 'gzip' && !params.some((p) => /^q=0(\.0*)?$/.test(p));
  });
}

/** Adds the ms since `start` (a `performance.now()`) to `timings[key]`; a no-op without `timings`. */
export function addTiming(timings, key, start) {
  if (timings) timings[key] = (timings[key] || 0) + performance.now() - start;
}

/**
 * Runs `fn` and adds its duration (ms) to `timings[key]`, also when it throws.
 * @param {Record<string, number>|undefined} timings nothing is measured without it
 */
export async function timed(timings, key, fn) {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    addTiming(timings, key, start);
  }
}

/** Sets `Server-Timing` from `{ mark: ms }`; no marks, no header. */
export function setServerTiming(res, timings = {}) {
  const marks = Object.entries(timings).map(([key, ms]) => `${key};dur=${ms.toFixed(1)}`);
  if (marks.length) res.setHeader('Server-Timing', marks.join(', '));
}

/**
 * Answers `data` as JSON.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {*} data
 * @param {Record<string, number>} [timings] marks in ms; when it has any,
 *   stringify and gzip are added to `serialize` and all are sent
 * @returns {Promise<void>} await it: a failure is a rejection, never a throw
 */
export async function sendJson(res, status, data, timings = {}) {
  let body;
  let compressed = false;
  await timed(Object.keys(timings).length ? timings : undefined, 'serialize', async () => {
    body = Buffer.from(JSON.stringify(data));
    compressed = body.length >= MIN_GZIP_BYTES && acceptsGzip(res.req.headers['accept-encoding']);
    // Level 1: 15 MB of report rows shrink about 20 times in some 15 ms.
    if (compressed) body = await gzipAsync(body, { level: 1 });
  });
  if (res.destroyed) return; // the client left while compressing
  setServerTiming(res, timings);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    Vary: 'Accept-Encoding',
    ...(compressed ? { 'Content-Encoding': 'gzip' } : {}),
  });
  res.end(body);
}

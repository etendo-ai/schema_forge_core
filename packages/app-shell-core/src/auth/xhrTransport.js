/**
 * ETP-6361 — a `fetch`-compatible transport built on XMLHttpRequest, used by `apiFetch` ONLY when
 * the caller passes `onUploadProgress`.
 *
 * `fetch` cannot report upload progress, XHR can. Everything `apiFetch` does around the transport
 * (session resolution, CSRF header and its one resend, the 401 probe, the 402/403 observers,
 * `guardResponse`) only consumes a `Response`, so this resolves a real `Response` and nothing
 * else in the pipeline needs to know which transport carried the request.
 *
 * Only `method`, `headers`, `body`, `credentials` and `signal` are honored: `cache`, `redirect`,
 * `referrerPolicy`, `keepalive`, `mode` and `priority` are ignored, and `credentials: 'omit'` still
 * sends same-origin cookies. Redirects are followed transparently and the `Response` has `url: ''`
 * and `redirected: false`. Aborting after the response resolved has no effect: the body is
 * already buffered.
 *
 * Contract, for the subset of `fetch(url, init)` that `apiFetch` uses: `method`, `headers` (a plain
 * object), `body` (FormData, string, Blob...), `credentials` and `signal`.
 *
 * - A `FormData` body is sent without a `Content-Type`: the browser must add the multipart
 *   boundary itself, so no header is added here.
 * - A network failure rejects with `TypeError('Network request failed')`, the same class `fetch`
 *   rejects with, so `apiFetch` turns it into `NetworkError('offline')`.
 * - There is no XHR timeout: `apiFetch` owns the timeout through its AbortController, which
 *   arrives here as `init.signal`. An XHR ended by something else (abort, timeout) still settles.
 * - Aborting through `init.signal` calls `xhr.abort()` and rejects with the signal's reason, as
 *   `fetch` does. It never resolves after an abort.
 */

/** Statuses a `Response` must be built with a `null` body for. */
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function abortReason(signal) {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

/** `xhr.getAllResponseHeaders()` (CRLF-separated `name: value` lines) → a `Headers`. */
function parseResponseHeaders(raw) {
  const headers = new Headers();
  if (!raw) return headers;
  for (const line of raw.trim().split(/[\r\n]+/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    try {
      headers.append(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
    } catch {
      // A header the Headers class refuses must not fail an otherwise complete response.
    }
  }
  return headers;
}

/**
 * @param {string} url
 * @param {{method?: string, headers?: Record<string,string>, body?: any,
 *   credentials?: string, signal?: AbortSignal}} [init]
 * @param {(event: {loaded: number, total: number, lengthComputable: boolean}) => void} [onUploadProgress]
 * @returns {Promise<Response>}
 */
export function xhrFetch(url, init = {}, onUploadProgress) {
  const { method = 'GET', headers, body, credentials, signal } = init;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }

    const xhr = new XMLHttpRequest();
    let settled = false;
    let onAbort = null;

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      if (onAbort) signal.removeEventListener('abort', onAbort);
      fn(value);
    };

    const report = (event) => {
      if (typeof onUploadProgress !== 'function') return;
      try {
        onUploadProgress({
          loaded: event.loaded,
          total: event.total,
          lengthComputable: Boolean(event.lengthComputable),
        });
      } catch {
        // A progress callback is a UI nicety: its failure must never break the upload.
      }
    };

    xhr.open(method, url);
    for (const [name, value] of Object.entries(headers || {})) {
      if (value !== undefined && value !== null) xhr.setRequestHeader(name, String(value));
    }
    if (credentials === 'include') xhr.withCredentials = true;
    xhr.responseType = 'arraybuffer';

    if (xhr.upload) {
      xhr.upload.onprogress = report;
      // When the total is known, report a final loaded=total even if the browser coalesced the
      // last progress event. With an unknown total there is no 100% to report.
      xhr.upload.onload = (event) => {
        if (event?.lengthComputable) report({ loaded: event.total, total: event.total, lengthComputable: true });
      };
    }

    xhr.onload = () => {
      const status = xhr.status;
      if (status < 200 || status > 599) {
        settle(reject, new TypeError('Network request failed'));
        return;
      }
      try {
        const payload = NULL_BODY_STATUSES.has(status) ? null : xhr.response;
        settle(resolve, new Response(payload, {
          status,
          statusText: xhr.statusText,
          headers: parseResponseHeaders(xhr.getAllResponseHeaders()),
        }));
      } catch (err) {
        settle(reject, err);
      }
    };
    xhr.onerror = () => settle(reject, new TypeError('Network request failed'));
    // An XHR can end without our signal: window.stop(), a browser cancel, an extension. Without
    // these the promise would hang, and an upload in the per-record write queue would block every
    // later write. `settle` is idempotent, so our own `xhr.abort()` below stays harmless.
    xhr.onabort = () => settle(reject, new DOMException('The operation was aborted.', 'AbortError'));
    xhr.ontimeout = () => settle(reject, new TypeError('Network request failed'));

    if (signal) {
      onAbort = () => {
        settle(reject, abortReason(signal));
        xhr.abort();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      xhr.send(body === undefined ? null : body);
    } catch (err) {
      settle(reject, err);
    }
  });
}

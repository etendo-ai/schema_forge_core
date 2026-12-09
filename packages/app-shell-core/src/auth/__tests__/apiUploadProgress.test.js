// @covers packages/app-shell-core/src/auth/api.js
// @covers packages/app-shell-core/src/auth/xhrTransport.js
// ETP-6361 — `onUploadProgress` is an opt-in: with it, apiFetch sends through an XMLHttpRequest
// transport that resolves a real `Response`; without it, the global `fetch` is called exactly as
// before and XMLHttpRequest is never touched.
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createApiFetch, registerApiSession, resetApiSessionForTests, resetRecordWriteChainsForTests,
  isSessionAliveUnauthorized,
} from '../api.js';
import { xhrFetch } from '../xhrTransport.js';
import { createSessionController } from '../sessionController.js';
import { createMemoryAuthStorage } from '../session.js';
import {
  CREDENTIAL_MODES, resetSessionCredentials, setSessionCredentials,
} from '../sessionCredentials.js';
import { resetRecordVersionsForTests } from '../../lib/recordVersions.js';
import { sessionFixture } from './refreshFixtures.js';

const originalFetch = globalThis.fetch;
const originalXhr = globalThis.XMLHttpRequest;
const encoder = new TextEncoder();

/** The slice of XMLHttpRequest the transport touches, driven by the test. */
class FakeXhr {
  static instances = [];

  constructor() {
    this.headers = {};
    this.upload = {};
    this.aborted = false;
    this.sent = false;
    this.withCredentials = false;
    this.status = 0;
    this.statusText = '';
    this.responseHeaders = '';
    FakeXhr.instances.push(this);
  }

  open(method, url) { this.method = method; this.url = url; }

  setRequestHeader(name, value) { this.headers[name] = value; }

  send(body) { this.body = body; this.sent = true; }

  abort() { this.aborted = true; this.onabort?.(); }

  getAllResponseHeaders() { return this.responseHeaders; }

  progress(loaded, total, lengthComputable = true) {
    this.upload.onprogress?.({ loaded, total, lengthComputable });
  }

  uploadDone(total) { this.upload.onload?.({ loaded: total, total, lengthComputable: true }); }

  respond(status, body = '', headers = { 'Content-Type': 'application/json' }) {
    this.status = status;
    this.statusText = status === 204 ? 'No Content' : 'OK';
    this.responseHeaders = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n');
    this.response = encoder.encode(body).buffer;
    this.onload?.();
  }

  fail() { this.onerror?.(); }

  timeout() { this.ontimeout?.(); }
}

/** Waits for the `index`-th XHR to be created AND sent (dispatch is several awaits deep). */
async function sentXhr(index = 0) {
  for (let i = 0; i < 200; i += 1) {
    const xhr = FakeXhr.instances[index];
    if (xhr?.sent) return xhr;
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  throw new Error(`XHR #${index} was never sent`);
}

const flush = () => new Promise((resolve) => { setTimeout(resolve, 5); });

beforeEach(() => {
  FakeXhr.instances = [];
  globalThis.XMLHttpRequest = FakeXhr;
  resetRecordWriteChainsForTests();
  resetRecordVersionsForTests();
  resetApiSessionForTests();
  resetSessionCredentials();
  // Any use of fetch the test did not plan for must fail loudly.
  globalThis.fetch = () => { throw new Error('fetch must not be used on the XHR path'); };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.XMLHttpRequest = originalXhr;
  resetRecordWriteChainsForTests();
  resetRecordVersionsForTests();
  resetApiSessionForTests();
  resetSessionCredentials();
});

const client = (token = null, onUnauthorized = () => {}) => createApiFetch('', () => token, onUnauthorized);
const noop = () => {};

describe('progress reporting', () => {
  it('forwards loaded/total/lengthComputable and always ends with a 100% report', async () => {
    const events = [];
    const request = client()('/neo/attachments', {
      method: 'POST', body: new FormData(), onUploadProgress: (e) => events.push(e),
    });
    const xhr = await sentXhr();
    xhr.progress(10, 100);
    xhr.progress(60, 100);
    xhr.progress(5, 0, false);
    xhr.uploadDone(100);
    xhr.respond(200, '{"ok":true}');
    const res = await request;

    assert.equal(res.status, 200);
    assert.deepEqual(events, [
      { loaded: 10, total: 100, lengthComputable: true },
      { loaded: 60, total: 100, lengthComputable: true },
      { loaded: 5, total: 0, lengthComputable: false },
      { loaded: 100, total: 100, lengthComputable: true },
    ]);
  });

  it('a throwing callback does not break the request', async () => {
    const request = client()('/neo/attachments', {
      method: 'POST', body: '{}', onUploadProgress: () => { throw new Error('ui blew up'); },
    });
    const xhr = await sentXhr();
    xhr.progress(1, 2);
    xhr.uploadDone(2);
    xhr.respond(200, '{"ok":true}');
    assert.deepEqual(await (await request).json(), { ok: true });
  });

  it('goes out through exactly one XHR when the option is a function', async () => {
    const request = client()('/neo/x', { method: 'POST', body: '{}', onUploadProgress: noop });
    (await sentXhr()).respond(200, '{}');
    await request;
    assert.equal(FakeXhr.instances.length, 1);
  });
});

describe('the Response built from the XHR', () => {
  it('carries status, headers and a readable JSON body', async () => {
    const request = client()('/neo/x', { method: 'POST', body: '{}', onUploadProgress: noop });
    (await sentXhr()).respond(201, '{"id":"A1"}', { 'Content-Type': 'application/json', 'X-Trace': 'abc' });
    const res = await request;
    assert.equal(res.status, 201);
    assert.equal(res.ok, true);
    assert.equal(res.headers.get('x-trace'), 'abc');
    assert.deepEqual(await res.clone().json(), { id: 'A1' });
    assert.deepEqual(await res.json(), { id: 'A1' });
  });

  it('a 204 has a null body', async () => {
    const request = client()('/neo/x', { method: 'DELETE', onUploadProgress: noop });
    (await sentXhr()).respond(204, '', {});
    const res = await request;
    assert.equal(res.status, 204);
    assert.equal(res.body, null);
  });

  it('an error status comes back as a Response with its body', async () => {
    const request = client()('/neo/x', { method: 'POST', body: '{}', onUploadProgress: noop });
    (await sentXhr()).respond(500, '{"error":"boom"}');
    const res = await request;
    assert.equal(res.status, 500);
    assert.equal(res.ok, false);
    assert.deepEqual(await res.json(), { error: 'boom' });
  });
});

describe('request shape', () => {
  it('sends method, url, credentials and the body untouched', async () => {
    const form = new FormData();
    form.append('file', new Blob(['x']), 'a.txt');
    const request = client()('/neo/attachments', { method: 'POST', body: form, onUploadProgress: noop });
    const xhr = await sentXhr();
    xhr.respond(200, '{}');
    await request;
    assert.equal(xhr.method, 'POST');
    assert.equal(xhr.url, '/neo/attachments');
    assert.equal(xhr.withCredentials, true);
    assert.equal(xhr.body, form);
  });

  it('sends NO Content-Type for FormData and keeps caller headers', async () => {
    const request = client('tok')('/neo/attachments', {
      method: 'POST', body: new FormData(), headers: { 'X-Custom': '1' }, onUploadProgress: noop,
    });
    const xhr = await sentXhr();
    xhr.respond(200, '{}');
    await request;
    assert.equal(Object.keys(xhr.headers).some((k) => k.toLowerCase() === 'content-type'), false);
    assert.equal(xhr.headers.Authorization, 'Bearer tok');
    assert.equal(xhr.headers['X-Custom'], '1');
  });

  it('a string body keeps its Content-Type', async () => {
    const request = client()('/neo/x', { method: 'POST', body: '{}', onUploadProgress: noop });
    const xhr = await sentXhr();
    xhr.respond(200, '{}');
    await request;
    assert.equal(xhr.headers['Content-Type'], 'application/json');
  });

  it('carries X-Go-CSRF on a POST', async () => {
    setSessionCredentials({ mode: CREDENTIAL_MODES.auto, token: null, csrfToken: 'csrf-1' });
    const request = client()('/neo/x', { method: 'POST', body: new FormData(), onUploadProgress: noop });
    const xhr = await sentXhr();
    xhr.respond(200, '{}');
    await request;
    assert.equal(xhr.headers['X-Go-CSRF'], 'csrf-1');
  });
});

describe('abort and failures', () => {
  it('a caller abort during the upload rejects with the caller reason, not a NetworkError', async () => {
    const ac = new AbortController();
    const request = client()('/neo/x', {
      method: 'POST', body: '{}', signal: ac.signal, onUploadProgress: noop,
    }).catch((e) => e);
    const xhr = await sentXhr();
    xhr.progress(1, 10);
    ac.abort();
    const error = await request;
    assert.equal(error.name, 'AbortError');
    assert.notEqual(error.name, 'NetworkError');
    assert.equal(xhr.aborted, true);
  });

  it('a custom abort reason is handed back as is', async () => {
    const ac = new AbortController();
    const reason = new Error('user cancelled');
    const request = client()('/neo/x', {
      method: 'POST', body: '{}', signal: ac.signal, onUploadProgress: noop,
    }).catch((e) => e);
    await sentXhr();
    ac.abort(reason);
    assert.equal(await request, reason);
  });

  it('an already-aborted signal rejects without sending', async () => {
    const ac = new AbortController();
    ac.abort();
    const error = await client()('/neo/x', {
      method: 'POST', body: '{}', signal: ac.signal, onUploadProgress: noop,
    }).catch((e) => e);
    assert.equal(error.name, 'AbortError');
    assert.equal(FakeXhr.instances.every((x) => !x.sent), true);
  });

  it('never resolves after an abort, even if the XHR answers late', async () => {
    const ac = new AbortController();
    const request = client()('/neo/x', {
      method: 'POST', body: '{}', signal: ac.signal, onUploadProgress: noop,
    }).catch((e) => e);
    const xhr = await sentXhr();
    ac.abort();
    xhr.respond(200, '{}');
    assert.equal((await request).name, 'AbortError');
  });

  it('a network error surfaces as NetworkError offline', async () => {
    const request = client()('/neo/x', { method: 'POST', body: '{}', onUploadProgress: noop }).catch((e) => e);
    (await sentXhr()).fail();
    const error = await request;
    assert.equal(error.name, 'NetworkError');
    assert.equal(error.reason, 'offline');
  });

  it('the timeout option aborts the XHR and surfaces NetworkError timeout', async () => {
    const error = await client()('/neo/x', {
      method: 'POST', body: '{}', timeout: 20, onUploadProgress: noop,
    }).catch((e) => e);
    assert.equal(error.name, 'NetworkError');
    assert.equal(error.reason, 'timeout');
    assert.equal(FakeXhr.instances[0].aborted, true);
  });

  it('a caller abort still wins over the timeout path', async () => {
    const ac = new AbortController();
    const request = client()('/neo/x', {
      method: 'POST', body: '{}', timeout: 5000, signal: ac.signal, onUploadProgress: noop,
    }).catch((e) => e);
    await sentXhr();
    ac.abort();
    assert.equal((await request).name, 'AbortError');
  });
});

describe('xhrFetch on its own', () => {
  it('removes its abort listener once settled', async () => {
    const ac = new AbortController();
    let removed = 0;
    const original = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.removeEventListener = (...args) => { removed += 1; return original(...args); };
    const pending = xhrFetch('/x', { method: 'POST', body: '{}', signal: ac.signal });
    FakeXhr.instances[0].respond(200, '{}');
    await pending;
    assert.equal(removed, 1);
  });

  it('a status 0 answer is a network failure', async () => {
    const pending = xhrFetch('/x', { method: 'GET' }).catch((e) => e);
    FakeXhr.instances[0].respond(0, '');
    const error = await pending;
    assert.equal(error instanceof TypeError, true);
  });

  it('an XHR aborted by something other than our signal rejects instead of hanging', async () => {
    const pending = xhrFetch('/x', { method: 'POST', body: '{}' }).catch((e) => e);
    FakeXhr.instances[0].onabort();
    assert.equal((await pending).name, 'AbortError');
  });

  it('an XHR timeout rejects as a network failure', async () => {
    const pending = xhrFetch('/x', { method: 'POST', body: '{}' }).catch((e) => e);
    FakeXhr.instances[0].timeout();
    const error = await pending;
    assert.equal(error instanceof TypeError, true);
    assert.equal(error.message, 'Network request failed');
  });

  it('through apiFetch, a foreign abort is an AbortError and never a hang', async () => {
    const request = client()('/neo/x', { method: 'POST', body: '{}', onUploadProgress: noop }).catch((e) => e);
    (await sentXhr()).onabort();
    assert.equal((await request).name, 'AbortError');
  });

  for (const status of [205, 304]) {
    it(`a ${status} has a null body`, async () => {
      const pending = xhrFetch('/x', { method: 'GET' });
      FakeXhr.instances[0].respond(status, '', {});
      const res = await pending;
      assert.equal(res.status, status);
      assert.equal(res.body, null);
    });
  }

  it('duplicate response headers are appended', async () => {
    const pending = xhrFetch('/x', { method: 'GET' });
    const xhr = FakeXhr.instances[0];
    xhr.status = 200;
    xhr.response = new ArrayBuffer(0);
    xhr.responseHeaders = 'Set-Cookie-Test: a=1\r\nset-cookie-test: b=2\r\nX-One: 1';
    xhr.onload();
    const res = await pending;
    assert.equal(res.headers.get('set-cookie-test'), 'a=1, b=2');
    assert.equal(res.headers.get('x-one'), '1');
  });

  it('works with the manual combineSignals fallback when AbortSignal.any is missing', async () => {
    const original = AbortSignal.any;
    delete AbortSignal.any;
    try {
      const ac = new AbortController();
      const request = client()('/neo/x', {
        method: 'POST', body: '{}', timeout: 5000, signal: ac.signal, onUploadProgress: noop,
      }).catch((e) => e);
      const xhr = await sentXhr();
      ac.abort();
      assert.equal((await request).name, 'AbortError');
      assert.equal(xhr.aborted, true);

      const timedOut = await client()('/neo/x', {
        method: 'POST', body: '{}', timeout: 20, onUploadProgress: noop,
      }).catch((e) => e);
      assert.equal(timedOut.reason, 'timeout');
    } finally {
      AbortSignal.any = original;
    }
  });

  it('does not set withCredentials for same-origin', async () => {
    const pending = xhrFetch('/x', { method: 'GET', credentials: 'same-origin' });
    FakeXhr.instances[0].respond(200, '{}');
    await pending;
    assert.equal(FakeXhr.instances[0].withCredentials, false);
  });
});

describe('apiFetch session handling through the XHR transport', () => {
  const STALE = 'csrf-of-the-rotated-session';
  const LIVE = 'csrf-of-the-live-session';
  const STALE_CSRF_REFUSAL = JSON.stringify({ error: { message: 'CSRF validation failed', status: 403 } });

  it('resends once with the live proof after a stale CSRF refusal, and progress restarts', async () => {
    setSessionCredentials({ mode: CREDENTIAL_MODES.auto, token: null, csrfToken: STALE });
    registerApiSession({
      getToken: () => null,
      baseUrl: '',
      recoverCsrfToken: async () => {
        setSessionCredentials({ mode: CREDENTIAL_MODES.auto, token: null, csrfToken: LIVE });
        return LIVE;
      },
    });
    const events = [];
    const body = new FormData();
    const request = createApiFetch('', () => null, noop)('/neo/attachments', {
      method: 'POST', body, onUploadProgress: (e) => events.push(e.loaded),
    });
    const first = await sentXhr(0);
    first.progress(80, 100);
    first.respond(403, STALE_CSRF_REFUSAL);
    const second = await sentXhr(1);
    second.progress(10, 100);
    second.respond(200, '{"ok":true}');

    assert.equal((await request).status, 200);
    assert.equal(first.headers['X-Go-CSRF'], STALE);
    assert.equal(second.headers['X-Go-CSRF'], LIVE);
    assert.equal(second.body, body);
    assert.deepEqual(events, [80, 10]);
  });

  it('a 401 with the session still alive throws the typed error and does not log out', async () => {
    const probes = [];
    globalThis.fetch = async (url) => {
      probes.push(String(url));
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    let logouts = 0;
    const request = client(null, () => { logouts += 1; })('/neo/x', {
      method: 'POST', body: '{}', onUploadProgress: noop,
    }).catch((e) => e);
    (await sentXhr()).respond(401, '{}');
    const error = await request;
    assert.equal(isSessionAliveUnauthorized(error), true);
    assert.equal(logouts, 0);
    assert.deepEqual(probes, ['/sws/go/session']);
  });

  it('a 401 with the session gone logs out', async () => {
    globalThis.fetch = async () => new Response('{}', { status: 401 });
    let logouts = 0;
    const request = client(null, () => { logouts += 1; })('/neo/x', {
      method: 'POST', body: '{}', onUploadProgress: noop,
    }).catch((e) => e);
    (await sentXhr()).respond(401, '{}');
    assert.match((await request).message, /Unauthorized/);
    assert.equal(logouts, 1);
  });

  it('abandons the request with the stale-session AbortError when the identity changes mid-upload', async () => {
    const session = sessionFixture({ tenant: 'X' });
    const controller = createSessionController(session, createMemoryAuthStorage(session));
    const api = createApiFetch('', () => controller.getSnapshot().session.token, noop, controller);
    const request = api('/fixture/attachments', {
      method: 'POST', body: '{}', onUploadProgress: noop,
    }).catch((e) => e);
    const xhr = await sentXhr();
    controller.logout();
    xhr.respond(200, '{"id":"A"}');
    assert.equal((await request).name, 'AbortError');
  });
});

describe('regression guard: without onUploadProgress nothing changes', () => {
  it('calls the global fetch with the same url and init keys and never builds an XHR', async () => {
    let constructed = 0;
    globalThis.XMLHttpRequest = class { constructor() { constructed += 1; } };
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const body = new FormData();
    const res = await client('tok')('/neo/attachments', { method: 'POST', body });
    await flush();

    assert.equal(res.status, 200);
    assert.equal(constructed, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/neo/attachments');
    assert.deepEqual(Object.keys(calls[0].init).sort(), ['body', 'credentials', 'headers', 'method']);
    assert.equal(calls[0].init.body, body);
    assert.equal(calls[0].init.credentials, 'include');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer tok');
  });

  it('a non-function onUploadProgress is ignored and still uses fetch', async () => {
    let constructed = 0;
    globalThis.XMLHttpRequest = class { constructor() { constructed += 1; } };
    let fetched = 0;
    globalThis.fetch = async (url, init) => {
      fetched += 1;
      assert.equal('onUploadProgress' in init, false);
      return new Response('{}', { status: 200 });
    };
    await client()('/neo/x', { method: 'POST', body: '{}', onUploadProgress: 'nope' });
    assert.equal(fetched, 1);
    assert.equal(constructed, 0);
  });

  it('the timeout path also keeps calling fetch with the combined signal', async () => {
    let constructed = 0;
    globalThis.XMLHttpRequest = class { constructor() { constructed += 1; } };
    let init;
    globalThis.fetch = async (url, i) => { init = i; return new Response('{}', { status: 200 }); };
    await client()('/neo/x', { timeout: 1000 });
    assert.equal(constructed, 0);
    assert.equal(init.signal instanceof AbortSignal, true);
  });
});

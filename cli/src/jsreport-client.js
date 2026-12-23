import { isIP } from 'node:net';

// Server-only transport. No caller headers, origin, recipe options or
// credentials cross this boundary. Only trusted server code builds payloads.
export class ReportRendererError extends Error {
  constructor(message = 'Report rendering unavailable') {
    super(message);
    this.name = 'ReportRendererError';
  }
}

function privateHost(hostname) {
  const host = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (isIP(host) === 6) return host === '::1' || /^f[cd][\da-f]{2}:/.test(host);
  if (isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  // Docker service names or private DNS. Public app paths are never origins.
  const labels = host.split('.');
  return labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    && (labels.length === 1 || ['local', 'internal'].includes(labels.at(-1)));
}

function privateOrigin(value) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/\\@%?#\s]+\/?$/i.test(value)) return null;
  try {
    const url = new URL(value);
    // Reject abbreviated or encoded IPv4 forms normalized by URL().
    const authority = value.split('/')[2].toLowerCase();
    if (isIP(url.hostname) === 4 && authority.split(':')[0] !== url.hostname) return null;
    return privateHost(url.hostname) && url.port !== '0' ? url.origin : null;
  } catch {
    return null;
  }
}

export function rendererConfig(env = process.env) {
  const origin = privateOrigin(env.JSREPORT_URL);
  const user = env.JSREPORT_USERNAME;
  const password = env.JSREPORT_PASSWORD;
  if (!origin || typeof user !== 'string' || !user.trim() || /[:\r\n]/.test(user)
      || typeof password !== 'string' || !password.trim() || /[\r\n]/.test(password)) {
    throw new ReportRendererError('Private report renderer is not configured');
  }
  return { origin, authorization: 'Basic ' + Buffer.from(user + ':' + password).toString('base64') };
}

const outputs = new Map([
  ['chrome-pdf', { type: 'application/pdf', start: '%PDF-' }],
  ['html-to-xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', start: 'PK\x03\x04' }],
  ['html', { type: 'text/html; charset=utf-8' }],
  ['text', { type: 'text/csv; charset=utf-8' }],
]);

/** Do not forward renderer errors or redirects. Responses can contain templates and document data. */
export async function renderPrivateReport(payload, env = process.env) {
  const { origin, authorization } = rendererConfig(env);
  const output = outputs.get(payload.template?.recipe);
  if (!output) throw new ReportRendererError();
  try {
    const response = await fetch(origin + '/api/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authorization },
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify(payload),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new ReportRendererError();
    }
    const body = Buffer.from(await response.arrayBuffer());
    if (output.start && !body.subarray(0, output.start.length).equals(Buffer.from(output.start))) {
      throw new ReportRendererError();
    }
    return { body, contentType: output.type };
  } catch {
    throw new ReportRendererError();
  }
}

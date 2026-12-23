// @covers cli/src/report-printables.js, cli/src/printable-request.js, cli/src/report-documents.js
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRenderRequest } from '../src/printable-request.js';
import { handlePrintable } from '../src/report-printables.js';
import { prepareReportRender, paginateDocuments } from '../src/report-documents.js';

const etendoBase = 'http://etendo.test/etendo';
const rendererEnv = { JSREPORT_URL: 'http://jsreport:5488', JSREPORT_USERNAME: 'service', JSREPORT_PASSWORD: 'fixture' };
const cookie = '__Host-go_session=fixture';
const headers = { cookie: cookie + '; ignored=other', 'x-go-csrf': 'valid', 'content-type': 'application/json' };
const session = {
  environment: { clientId: 'C1', roleId: 'R1', orgId: 'O1' },
  roleList: [{ id: 'R1', orgList: [{ id: 'O1' }] }],
  csrfToken: 'valid',
};
const listing = {
  kind: 'listing', spec: 'sales-order', locale: 'es_ES', format: 'pdf',
  meta: { title: 'Pedidos', filters: [{ label: 'Estado', value: 'Finalizado' }] },
  columns: [{ key: 'name', label: 'Cliente', type: 'string' }],
  rows: [{ name: 'Málaga' }],
};
const doc = { kind: 'document', spec: 'sales-order', recordIds: ['A1', 'A2'], locale: 'es_ES', format: 'pdf' };
const neo = etendoBase + '/sws/neo/';
const renderer = rendererEnv.JSREPORT_URL + '/api/report';
let artifactsDir;

before(() => {
  artifactsDir = mkdtempSync(join(tmpdir(), 'printable-fixtures-'));
  for (const [spec, primaryEntity] of [['sales-order', 'header'], ['purchase-order', 'header'], ['payment-in', 'finPayment']]) {
    mkdirSync(join(artifactsDir, spec));
    writeFileSync(join(artifactsDir, spec, 'contract.json'),
      JSON.stringify({ frontendContract: { window: { primaryEntity } } }));
    mkdirSync(join(artifactsDir, 'print-' + spec));
    writeFileSync(join(artifactsDir, 'print-' + spec, 'report-contract.json'), '{}');
  }
});
after(() => rmSync(artifactsDir, { recursive: true, force: true }));

function request(input, overrides = {}) {
  return Object.assign(Readable.from([JSON.stringify(input)]), { method: 'POST', headers, ...overrides });
}

function membershipUrl(spec, entity, id) {
  const criteria = JSON.stringify([{ fieldName: 'id', operator: 'equals', value: id }]);
  return neo + spec + '/' + entity + '?_startRow=0&_endRow=1&criteria=' + encodeURIComponent(criteria);
}

function fixture(t, overrides = {}) {
  const calls = [];
  const built = [];
  const responses = {
    [etendoBase + '/sws/go/session']: session,
    [neo + 'sales-order']: { name: 'sales-order', type: 'W', entities: [{ name: 'header' }] },
    [neo + 'session']: { organization: { name: 'Company', privateField: 'excluded' }, yourCompanyDocumentImageId: 'LOGO' },
    [neo + 'image/LOGO']: () => new Response('logo', { headers: { 'content-type': 'image/png' } }),
    [neo + 'printable-data/sales-order/A1']: { document: 'sales-order', data: { invoice: 'one' } },
    [neo + 'printable-data/sales-order/A2']: { document: 'sales-order', data: { invoice: 'two' } },
    [membershipUrl('sales-order', 'header', 'A1')]: { response: { data: [{ id: 'A1', client: 'C1' }] } },
    [membershipUrl('sales-order', 'header', 'A2')]: { response: { data: [{ id: 'A2', client: 'C1' }] } },
    [neo + 'fiscal349/operators?year=2026&period=T1']: { orgName: 'Office', orgNif: 'TAX', operators: [] },
    [renderer]: init => {
      const recipe = JSON.parse(init.body).template.recipe;
      return new Response({ 'chrome-pdf': '%PDF-fixture', 'html-to-xlsx': 'PK\x03\x04fixture', text: 'CSV', html: 'HTML' }[recipe]);
    },
    ...overrides,
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init });
    if (!(url in responses)) throw new Error('Unexpected mock request');
    const answer = responses[url];
    return typeof answer === 'function' ? answer(init) : Response.json(answer);
  });
  async function send(input, options) {
    const res = {
      statusCode: 200, headers: {},
      setHeader(key, value) { this.headers[key] = value; },
      end(body) { this.body = body.toString(); },
    };
    await handlePrintable(request(input, options), res, {
      artifactsDir, etendoBase, rendererEnv,
      getSeparators: async () => ({ decimalSeparator: ',' }),
      loadTemplates: async () => ({
        buildPrintable(value, data) {
          built.push({ value, data });
          const recipe = { html: 'html', pdf: 'chrome-pdf', csv: 'text', xlsx: 'html-to-xlsx' }[value.format];
          return { template: { recipe, content: 'Trusted', engine: 'handlebars' }, data };
        },
      }),
    });
    return res;
  }
  return { calls, built, send };
}

describe('printable service authentication and validation', () => {
  it('checks the streamed body when length is omitted or unknown and rejects an oversized declared length', async t => {
    const { send } = fixture(t);
    for (const [length, expected] of [
      [undefined, 200], ['not-a-number', 200], ['-Infinity', 200], ['Infinity', 413],
      [String(16 * 1024 * 1024), 200], [String(16 * 1024 * 1024 + 1), 413],
    ]) {
      const reqHeaders = length === undefined ? headers : { ...headers, 'content-length': length };
      assert.equal((await send(doc, { headers: reqHeaders })).statusCode, expected);
    }
  });

  it('requires POST, a session cookie, CSRF and JSON before reading any record', async t => {
    const { calls, send } = fixture(t);
    assert.equal((await send(doc, { method: 'GET' })).statusCode, 405);
    assert.equal((await send(doc, { headers: {} })).statusCode, 401);
    assert.equal(calls.length, 0);
    assert.equal((await send(doc, { headers: { cookie } })).statusCode, 403);
    assert.equal((await send(doc, { headers: { ...headers, 'content-type': 'text/plain' } })).statusCode, 400);
    assert.equal((await send(doc, { headers: { ...headers, 'content-length': '99999999' } })).statusCode, 413);
    assert.ok(calls.every(c => c.url.endsWith('/sws/go/session')));
  });

  for (const [name, answer, status] of [
    ['expired session', () => new Response('expired', { status: 401 }), 401],
    ['unresolved tenant', { ...session, environment: { roleId: 'R1' } }, 401],
    ['wrong role', { ...session, environment: { ...session.environment, roleId: 'R2' } }, 403],
    ['wrong organization', { ...session, environment: { ...session.environment, orgId: 'O2' } }, 403],
    ['missing role membership', { ...session, roleList: [] }, 403],
  ]) {
    it('denies ' + name + ' before accessing NEO or the renderer', async t => {
      const { calls, send } = fixture(t, { [etendoBase + '/sws/go/session']: answer });
      assert.equal((await send(listing)).statusCode, status);
      assert.equal(calls.length, 1);
    });
  }

  it('rejects unknown definitions, nested metadata, active options, malformed paths and excessive data', async t => {
    const { calls, send } = fixture(t);
    const malformed = [
      { ...doc, spec: 'unknown' }, { ...doc, recordIds: ['bad/path'] }, { ...doc, recordIds: [] },
      { ...doc, settings: { color: 'untrusted' } }, { ...doc, settings: { logo: 'fixture' } },
      { ...doc, showExchangeRate: 'true' }, { ...doc, spec: 'goods-shipment', showExchangeRate: true },
      { ...doc, recordIds: [null] }, { ...doc, format: 'xlsx' }, { ...doc, locale: 'unknown' },
      { ...listing, spec: '../sample' }, { ...listing, kind: 'unknown' },
      { ...listing, columns: [{ ...listing.columns[0], width: '10px' }] },
      { ...listing, columns: [{ ...listing.columns[0], key: 'constructor' }] },
      { ...listing, rows: [{ name: { value: 'nested' } }] }, { ...listing, rows: [{ extra: 'fixture' }] },
      { ...listing, meta: { ...listing.meta, logo: 'fixture' } },
      { ...listing, meta: { ...listing.meta, filters: [{ label: 'Status', value: ['nested'] }] } },
    ];
    for (const key of ['clientId', 'orgId', 'roleId', 'template', 'helpers', 'url', 'engine', 'recipe', 'data', 'html']) {
      malformed.push({ ...doc, [key]: 'fixture' });
    }
    for (const record of malformed) assert.equal((await send(record)).statusCode, 400);
    assert.equal((await send({ ...doc, recordIds: Array(101).fill('A1') })).statusCode, 413);
    assert.equal((await send({ ...listing, rows: Array(10001).fill({}) })).statusCode, 413);
    assert.equal((await send({ ...listing, rows: [{ name: 'x'.repeat(16_385) }] })).statusCode, 413);
    assert.ok(calls.every(c => c.url.endsWith('/sws/go/session')));
  });

  it('rejects repeated display keys without passing their values to the renderer', async t => {
    const { calls, send } = fixture(t);
    const columns = [listing.columns[0], { ...listing.columns[0], label: 'Duplicate' }];
    assert.equal((await send({ ...listing, columns })).statusCode, 400);
    assert.equal(calls.length, 1);
  });

  it('bounds the rendered grid even for sparse rows while supporting 10,000 rows', async t => {
    const { calls, send } = fixture(t);
    const rows = Array(10_000).fill(listing.rows[0]);
    const columns = Array.from({ length: 50 }, (_, i) => ({ ...listing.columns[0], key: i ? 'field' + i : 'name' }));
    assert.equal((await send({ ...listing, rows, columns })).statusCode, 200);
    columns.push({ ...listing.columns[0], key: 'overflow' });
    assert.equal((await send({ ...listing, rows, columns })).statusCode, 413);
    assert.equal(calls.filter(call => call.url === renderer).length, 1);
  });

  it('blocks unknown windows and missing read access, even with a valid cookie', async t => {
    const { calls, send } = fixture(t, { [neo + 'sales-order']: () => new Response('private', { status: 403 }) });
    assert.equal((await send({ ...listing, spec: 'unknown' })).statusCode, 403);
    assert.equal((await send(listing)).statusCode, 403);
    assert.equal(calls.some(c => c.url === renderer), false);
  });

  it('never renders a partial batch or discloses a refused record', async t => {
    const { calls, built, send } = fixture(t, {
      [neo + 'printable-data/sales-order/A2']: () => new Response('private', { status: 404 }),
    });
    const res = await send(doc);
    assert.equal(res.statusCode, 403);
    assert.doesNotMatch(res.body, /private/);
    assert.equal(built.length, 0);
    assert.equal(calls.some(c => c.url === renderer), false);
  });

  it('does not disclose a renderer response when authentication fails', async t => {
    const { send } = fixture(t, { [renderer]: () => new Response('private', { status: 401 }) });
    const res = await send(doc);
    assert.equal(res.statusCode, 502);
    assert.equal(JSON.parse(res.body).code, 'REPORT_RENDER_FAILED');
    assert.doesNotMatch(res.body, /private|service|fixture/);
  });
});

describe('trusted print templates', () => {
  it('passes only authorized records in order, forwarding cookie and service identity separately', async t => {
    const { send, built, calls } = fixture(t);
    const res = await send(doc);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, '%PDF-fixture');
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
    assert.deepEqual(built[0].data.documentData, [{ invoice: 'one' }, { invoice: 'two' }]);
    for (const { url, init } of calls) {
      assert.equal(init.redirect, 'error');
      if (url === renderer) {
        assert.equal(init.headers.Cookie, undefined);
        assert.match(init.headers.Authorization, /^Basic /);
        assert.equal(JSON.parse(init.body).template.content, 'Trusted');
      } else {
        assert.equal(init.headers.Cookie, cookie);
        assert.equal(init.headers.Authorization, undefined);
      }
    }
  });

  it('forwards only the enabled exchange-rate choice', async t => {
    const { send, built } = fixture(t, {
      [neo + 'printable-data/sales-order/A1?showExchangeRate=true']: { document: 'sales-order', data: { rate: 1.2 } },
    });
    assert.equal((await send({ ...doc, recordIds: ['A1'], showExchangeRate: true })).statusCode, 200);
    assert.deepEqual(built[0].data.documentData, [{ rate: 1.2 }]);
  });

  it('accepts role organization 0 and delivers the chosen list format after a window access check', async t => {
    const { send, built, calls } = fixture(t, {
      [etendoBase + '/sws/go/session']: { ...session, roleList: [{ id: 'R1', orgList: [{ id: '0' }] }] },
    });
    for (const [format, expected] of Object.entries({ html: 'HTML', xlsx: 'PK\x03\x04fixture', csv: 'CSV', pdf: '%PDF-fixture' })) {
      const res = await send({ ...listing, format, settings: { showLogo: 'on', variant: 'compact', color: '#aAbBcC' } });
      assert.equal(res.body, expected);
      assert.match(built.at(-1).data.logo, /^data:image\/png;base64,/);
      assert.equal(built.at(-1).value.rows[0].name, 'Málaga');
    }
    assert.equal(calls.filter(c => c.url === neo + 'sales-order').length, 4);
  });

  it('uses sample data for previews and derives the model 349 organization from the session', async t => {
    const { send, built } = fixture(t);
    for (const kind of ['document-preview', 'listing-preview']) {
      const input = { kind, format: 'html', locale: 'en_US', settings: { footerText: 'Hello', showLogo: 'on' } };
      assert.equal((await send(input)).statusCode, 200);
      assert.equal(built.at(-1).data.company.name, 'Company');
      assert.equal(built.at(-1).data.company.privateField, undefined);
      assert.equal((await send({ ...input, data: 'unsolicited' })).statusCode, 400);
    }
    const model = {
      kind: 'model-349', spec: 'fiscal-models', locale: 'es_ES', format: 'pdf',
      meta: { year: 2026, period: 'T1', phone: '', contact: '' }, rows: [{ name: 'Partner', nif: 'ID', key: 'A', base: '25.50' }],
    };
    assert.equal((await send(model)).statusCode, 200);
    assert.equal(built.at(-1).value.meta.orgName, 'Office');
    assert.equal((await send({ ...model, meta: { ...model.meta, orgName: 'untrusted' } })).statusCode, 400);
  });
});

describe('interactive report renders', () => {
  it('accepts the classic viewer mark inside the params of a grouped listing (ETP-6942)', async () => {
    const body = { format: 'pdf', params: { dateTo: '2026-11-30', expandedNodeIds: '', _viewer: 'classic' }, locale: 'es_ES' };
    assert.deepEqual(await readRenderRequest(request(body), 'inventory-stock-report'), body);
  });
});

describe('print-* SQL artifacts', () => {
  const context = () => ({
    etendoBase, artifactsDir, session: { ...session.environment, roleOrgIds: ['O1'], forwardHeaders: { Cookie: cookie } },
  });
  const report = 'print-sales-order';
  const body = { format: 'pdf', params: { documentIds: ['A1', 'A2'] } };

  for (const [spec, entity] of [['sales-order', 'header'], ['purchase-order', 'header'], ['payment-in', 'finPayment']]) {
    it('denies a same-tenant record outside the ' + spec + ' tab even when a plain ID read would succeed', async t => {
      const filtered = membershipUrl(spec, entity, 'A1');
      const { calls } = fixture(t, {
        [neo + spec + '/' + entity + '/A1']: { response: { data: [{ id: 'A1', client: 'C1' }] } },
        [filtered]: { response: { data: [] } },
      });
      const req = request({ format: 'pdf', params: { documentId: 'A1' } });
      await assert.rejects(prepareReportRender(req, 'print-' + spec, context()), { status: 403 });
      assert.deepEqual(calls.map(c => c.url), [filtered]);
    });
  }

  it('requires a filtered result containing exactly the requested record', async t => {
    const results = [[{ id: 'OTHER' }], [{ id: 'A2' }, { id: 'OTHER' }], { id: 'A2' }, null];
    fixture(t, {
      [membershipUrl('sales-order', 'header', 'A2')]: () => Response.json({ response: { data: results.shift() } }),
    });
    for (let attempt = 0; attempt < 4; attempt++) {
      await assert.rejects(prepareReportRender(request(body), report, context()), { status: 403 });
    }
  });

  it('checks all record IDs, then paginates with only the original trusted template', async t => {
    fixture(t);
    const input = await prepareReportRender(request(body), report, context());
    assert.deepEqual(input.params, { documentId: 'A1' });
    assert.deepEqual(input.documentIds, ['A1', 'A2']);
    const payload = { template: { content: 'Original' }, data: { header: { name: 'First' }, css: 'trusted' } };
    await paginateDocuments(payload, input.documentIds, {
      loadTemplates: async () => ({ paginated: content => 'Batch ' + content }),
      fetchDocument: async id => ({ documentData: { header: { name: id }, lines: [], taxes: [] } }),
      computeQr: async () => 'QR',
    });
    assert.equal(payload.template.content, 'Batch Original');
    assert.equal(payload.data.documents[1].header.name, 'A2');
    assert.equal(payload.data.documents[1].header.qrDataUrl, 'QR');
  });

  it('denies cross-tenant documents, mixed identities and alternate render definitions', async t => {
    fixture(t, { [membershipUrl('sales-order', 'header', 'A2')]: { response: { data: [{ id: 'A2', client: 'C2' }] } } });
    await assert.rejects(prepareReportRender(request(body), report, context()), { status: 403 });
    for (const bad of [
      { ...body, template: 'fixture' }, { ...body, params: { documentId: 'A1', orgId: 'O2' } },
      { ...body, params: { documentId: 'A1', documentIds: ['A2'] } }, { ...body, format: 'csv' },
      { ...body, params: { documentId: 'A1', template: 'fixture' } },
    ]) {
      await assert.rejects(prepareReportRender(request(bad), report, context()), { status: 400 });
    }
  });
});

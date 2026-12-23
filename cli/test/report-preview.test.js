import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  buildJsreportPayload,
  resolveTemplateFiles,
  parsePreviewArgs,
  renderReport,
} from '../src/report-preview.js';

describe('renderReport service boundary', () => {
  const config = { JSREPORT_URL: 'http://jsreport:5488', JSREPORT_USERNAME: 'service', JSREPORT_PASSWORD: 'fixture' };
  const payload = { template: { recipe: 'html' }, data: { title: 'Fixture' } };

  it('fails closed before sending any document when renderer credentials are missing', async (t) => {
    const request = t.mock.method(globalThis, 'fetch', async () => new Response('fixture'));
    await assert.rejects(renderReport({ data: { title: 'Fixture' } }, {
      JSREPORT_URL: 'http://jsreport:5488',
    }), /not configured/);
    assert.equal(request.mock.callCount(), 0);
  });

  it('rejects non-private and ambiguous origins without issuing requests or disclosing the configuration', async (t) => {
    const request = t.mock.method(globalThis, 'fetch', async () => new Response('fixture'));
    const origins = [
      '', 'not-an-origin', 'https://app.example.com/jsreport', 'https://app.example.com',
      'http://jsreport:5488/public', 'http://jsreport:5488?query', 'http://jsreport:5488#fragment',
      'http://user:password@jsreport', 'file:///tmp/file', 'http://127.1', 'http://[2001:db8::2]', 'http://192.0.2.1',
    ];
    for (const JSREPORT_URL of origins) {
      await assert.rejects(renderReport(payload, { ...config, JSREPORT_URL }), {
        message: 'Private report renderer is not configured',
      });
    }
    assert.equal(request.mock.callCount(), 0);
  });

  it('uses only the configured service identity and refuses redirects', async (t) => {
    const request = t.mock.method(globalThis, 'fetch', async () => new Response('fixture'));
    const origins = [
      'http://jsreport:5488', 'http://127.0.0.1:5488', 'https://reports.cluster.internal',
      'https://reports.local', 'http://10.0.0.7:5488', 'http://172.16.0.10', 'http://192.168.0.1',
      'http://[::1]:5488', 'https://[fd00::2]',
    ];
    for (const JSREPORT_URL of origins) {
      assert.equal((await renderReport(payload, { ...config, JSREPORT_URL })).toString(), 'fixture');
      const [url, options] = request.mock.calls.at(-1).arguments;
      assert.equal(url, JSREPORT_URL + '/api/report');
      assert.equal(options.redirect, 'error');
      assert.deepEqual(options.headers, {
        'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from('service:fixture').toString('base64'),
      });
      assert.equal(options.body, JSON.stringify(payload));
    }
  });

  it('discards error bodies, rejects bad binary signatures and sanitizes transport exceptions', async (t) => {
    const request = t.mock.method(globalThis, 'fetch', async () => new Response('private detail', { status: 403 }));
    await assert.rejects(renderReport(payload, config), { message: 'Report rendering unavailable' });
    request.mock.mockImplementation(async () => new Response('private detail'));
    for (const recipe of ['chrome-pdf', 'html-to-xlsx']) {
      await assert.rejects(renderReport({ template: { recipe } }, config), { message: 'Report rendering unavailable' });
    }
    request.mock.mockImplementation(async () => { throw new Error('private detail'); });
    await assert.rejects(renderReport(payload, config), { message: 'Report rendering unavailable' });
  });
});

function sampleContract() {
  return {
    version: 1,
    reportId: 'business-partner-listing',
    type: 'listing',
    entity: 'business-partner',
    title: { en_US: 'Business Partners', es_ES: 'Terceros' },
    outputs: ['pdf'],
    columns: [
      { field: 'searchKey', label: { en_US: 'Search Key', es_ES: 'Clave' }, type: 'string', width: '10%', sortable: true },
      { field: 'name', label: { en_US: 'Name', es_ES: 'Nombre' }, type: 'string', width: '25%', sortable: true },
    ],
    filters: [],
    defaultSort: { field: 'name', direction: 'asc' },
    summary: { totalRows: true },
  };
}

function sampleMockData() {
  return [
    { searchKey: 'BP001', name: 'Empresa Demo S.L.' },
    { searchKey: 'BP002', name: 'Test Corp' },
  ];
}

describe('parsePreviewArgs', () => {
  it('parses artifact and report flags', () => {
    const opts = parsePreviewArgs(['--artifact', 'business-partner', '--report', 'listing']);
    assert.equal(opts.artifact, 'business-partner');
    assert.equal(opts.report, 'listing');
  });

  it('defaults format to pdf', () => {
    const opts = parsePreviewArgs(['--artifact', 'bp', '--report', 'listing']);
    assert.equal(opts.format, 'pdf');
  });

  it('parses --format flag', () => {
    const opts = parsePreviewArgs(['--artifact', 'bp', '--report', 'listing', '--format', 'xlsx']);
    assert.equal(opts.format, 'xlsx');
  });

  it('parses --locale flag', () => {
    const opts = parsePreviewArgs(['--artifact', 'bp', '--report', 'listing', '--locale', 'es_ES']);
    assert.equal(opts.locale, 'es_ES');
  });
});

describe('buildJsreportPayload', () => {
  it('builds valid jsreport API payload', () => {
    const payload = buildJsreportPayload(sampleContract(), sampleMockData(), {
      locale: 'en_US',
      css: 'body { color: black; }',
      templateContent: '<html>{{meta.title}}</html>',
    });

    assert.equal(payload.template.engine, 'handlebars');
    assert.equal(payload.template.recipe, 'html');
    assert.ok(payload.template.content.includes('{{meta.title}}'));
    assert.equal(payload.data.meta.title, 'Business Partners');
    assert.equal(payload.data.meta.locale, 'en_US');
    assert.equal(payload.data.rows.length, 2);
    assert.equal(payload.data.columns.length, 2);
    assert.equal(payload.data.columns[0].label, 'Search Key');
  });

  it('resolves i18n labels for es_ES', () => {
    const payload = buildJsreportPayload(sampleContract(), sampleMockData(), {
      locale: 'es_ES',
      css: '',
      templateContent: '',
    });

    assert.equal(payload.data.meta.title, 'Terceros');
    assert.equal(payload.data.columns[0].label, 'Clave');
  });

  it('includes CSS in data', () => {
    const payload = buildJsreportPayload(sampleContract(), sampleMockData(), {
      locale: 'en_US',
      css: '.report { color: red; }',
      templateContent: '',
    });
    assert.equal(payload.data.css, '.report { color: red; }');
  });

  it('includes summary with totalRows', () => {
    const payload = buildJsreportPayload(sampleContract(), sampleMockData(), {
      locale: 'en_US', css: '', templateContent: '',
    });
    assert.equal(payload.data.summary.totalRows, 2);
  });
});

describe('resolveTemplateFiles', () => {
  it('returns expected file paths', () => {
    const files = resolveTemplateFiles('/root', 'business-partner', 'listing');
    assert.ok(files.template.endsWith('template.hbs'));
    assert.ok(files.css.endsWith('base.css'));
    assert.ok(files.mockData.endsWith('mockData.js'));
    assert.ok(files.overrideCss.endsWith('style.css'));
  });
});

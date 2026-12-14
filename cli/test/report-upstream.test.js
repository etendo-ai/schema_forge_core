// @covers cli/src/report-upstream.js
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { ReportUpstreamError, reportUpstreamError, reportUpstreamErrorBody } from '../src/report-upstream.js';

const NEO_400 = '{"status":400,"error":"organization_not_resolved","detail":"D","hint":"H"}';

describe('reportUpstreamError', () => {
  it('keeps status, parsed body and the historical log message', () => {
    const e = reportUpstreamError(400, NEO_400);
    assert.ok(e instanceof ReportUpstreamError);
    assert.equal(e.name, 'ReportUpstreamError');
    assert.equal(e.status, 400);
    assert.equal(e.body.error, 'organization_not_resolved');
    assert.equal(e.message,
      'Report data request failed (400): {"status":400,"error":"organization_not_resolved","detail":"D","hint":"H"}');
  });

  it('cuts the text in the message at 200 chars', () => {
    const e = reportUpstreamError(500, 'x'.repeat(300));
    assert.equal(e.message, `Report data request failed (500): ${'x'.repeat(200)}`);
  });

  for (const text of ['<html>oops</html>', '', '"x"', '[1]', 'null', '7']) {
    it(`leaves body null for ${JSON.stringify(text)}`, () => {
      assert.equal(reportUpstreamError(400, text).body, null);
    });
  }
});

describe('reportUpstreamErrorBody', () => {
  it('passes a 400 through with NEO body and code from error', () => {
    assert.deepEqual(reportUpstreamErrorBody(reportUpstreamError(400, NEO_400)), {
      status: 400,
      body: { status: 400, error: 'organization_not_resolved', detail: 'D', hint: 'H', code: 'organization_not_resolved' },
    });
  });

  it('keeps a code NEO already sent', () => {
    const { body } = reportUpstreamErrorBody(reportUpstreamError(400, '{"error":"e","code":"C"}'));
    assert.equal(body.code, 'C');
  });

  it('falls back to REPORT_DATA_REJECTED when the body has neither code nor error', () => {
    const { body } = reportUpstreamErrorBody(reportUpstreamError(422, '{"detail":"d"}'));
    assert.equal(body.code, 'REPORT_DATA_REJECTED');
  });

  for (const status of [403, 404, 409, 422]) {
    it(`keeps status ${status}`, () => {
      assert.equal(reportUpstreamErrorBody(reportUpstreamError(status, '{"error":"e"}')).status, status);
    });
  }

  it('answers REPORT_DATA_REJECTED with the message for a 4xx with no JSON body', () => {
    const e = reportUpstreamError(400, '<html>x</html>');
    assert.deepEqual(reportUpstreamErrorBody(e), {
      status: 400, body: { error: e.message, code: 'REPORT_DATA_REJECTED' },
    });
  });

  for (const status of [401, 500, 503]) {
    it(`maps ${status} to 502 REPORT_DATA_UPSTREAM_FAILED`, () => {
      const e = reportUpstreamError(status, '{"error":"e"}');
      assert.deepEqual(reportUpstreamErrorBody(e), {
        status: 502, body: { error: e.message, code: 'REPORT_DATA_UPSTREAM_FAILED' },
      });
    });
  }
});

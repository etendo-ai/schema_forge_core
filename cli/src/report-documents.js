/** Authorization and pagination for existing print-* SQL artifacts.
 * NEO must authorize every record before the first SQL query is issued.
 * The SQL templates additionally retain their own client restriction.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ReportAuthError } from './report-auth.js';
import { readRenderRequest } from './printable-request.js';
import { assertPrintSession, neoRead, primaryEntity } from './report-printables.js';

export async function prepareReportRender(req, reportId, context) {
  const input = await readRenderRequest(req, reportId);
  if (!existsSync(join(context.artifactsDir, reportId, 'report-contract.json'))) {
    throw new ReportAuthError(404, 'REPORT_NOT_FOUND');
  }
  if (!input.documentIds) return input;

  assertPrintSession(context.session);
  const spec = reportId.slice('print-'.length);
  const entity = primaryEntity(context.artifactsDir, spec);
  for (const id of input.documentIds) {
    // Match NeoPrintableReads.membershipQuery. A direct ID fetch bypasses
    // tab restrictions, e.g. a payment-out record in the payment-in window.
    const criteria = JSON.stringify([{ fieldName: 'id', operator: 'equals', value: id }]);
    const query = new URLSearchParams({ _startRow: '0', _endRow: '1', criteria });
    const result = await neoRead(spec + '/' + entity + '?' + query, context);
    const rows = result?.response?.data;
    const record = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (record?.id !== id || (record.client && record.client !== context.session.clientId)) {
      throw new ReportAuthError(403, 'PRINT_ACCESS_DENIED');
    }
  }
  return input;
}

/** Preserve the single-document template, helpers, page format and QR.
 * Additional records are data under the same trusted Handlebars template.
 */
export async function paginateDocuments(payload, documentIds, {
  loadTemplates, fetchDocument, computeQr,
}) {
  if (!documentIds || documentIds.length <= 1) return;
  const { paginated } = await loadTemplates();
  const documents = [payload.data];
  for (const documentId of documentIds.slice(1)) {
    const { documentData } = await fetchDocument(documentId);
    const { header, lines, taxes } = documentData;
    header.qrDataUrl = await computeQr(header).catch(() => null);
    documents.push({
      ...payload.data, header, lines, taxes,
      meta: { ...payload.data.meta, params: { documentId } },
    });
  }
  payload.template.content = paginated(payload.template.content);
  payload.data = { documents, css: payload.data.css };
}

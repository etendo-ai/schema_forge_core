/**
 * The only browser inputs accepted by the printable service. List cells
 * are display values, never database identifiers, template names or code.
 */
import { ReportAuthError } from './report-auth.js';

const DOCUMENT_SPECS = new Set([
  'sales-invoice', 'sales-order', 'sales-quotation', 'purchase-order',
  'goods-shipment', 'return-material-receipt', 'return-to-vendor-shipment',
]);
const EXCHANGE_SPECS = new Set(['sales-order', 'sales-quotation', 'purchase-order']);
const COLUMN_TYPES = new Set([
  'string', 'date', 'amount', 'boolean', 'number', 'quantity', 'price', 'decimal', 'integer',
]);
const LOCALES = new Set(['en_US', 'es_ES', 'es_AR']);
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ROWS = 10_000;
const MAX_COLUMNS = 256;
// The template emits every column for every row, including absent values.
const MAX_CELLS = 500_000;
const MAX_DOCUMENTS = 100;
const RESERVED_FIELDS = new Set([
  'template', 'templateId', 'helpers', 'engine', 'recipe', 'chrome', 'scripts', 'jsreportUrl', 'url',
  'tenantId', 'clientId', 'roleId', 'userId', '__proto__', 'constructor', 'prototype',
]);

// Existing interactive filters have report-specific shapes. None is a
// renderer definition, an origin or an override of the authenticated actor.
export function hasReservedReportFields(value, depth = 0) {
  if (value === null || typeof value !== 'object') return false;
  if (depth > 8) return true;
  return Object.keys(value).some(key =>
    RESERVED_FIELDS.has(key) || hasReservedReportFields(value[key], depth + 1));
}

function invalid() {
  throw new ReportAuthError(400, 'INVALID_PRINT_REQUEST');
}

function bounded(condition) {
  if (!condition) throw new ReportAuthError(413, 'PRINT_REQUEST_TOO_LARGE');
}

function fields(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !names.includes(key))) invalid();
}

function text(value, max) {
  if (typeof value !== 'string') invalid();
  bounded(value.length <= max);
}

function scalar(value) {
  if (value === null || typeof value === 'boolean' || Number.isFinite(value)) return;
  text(value, 16_384);
}

function validateSettings(settings) {
  if (settings == null) return;
  const choices = {
    variant: ['classic', 'compact', 'modern'],
    font: ['sans', 'serif', 'mono'],
    fontSize: ['small', 'normal', 'large'],
    rowStripes: ['on', 'off'],
    showLogo: ['on', 'off'],
  };
  fields(settings, [...Object.keys(choices), 'footerText', 'color']);
  for (const [name, options] of Object.entries(choices)) {
    if (settings[name] != null && !options.includes(settings[name])) invalid();
  }
  if (settings.color != null && (typeof settings.color !== 'string' || !/^#[a-f\d]{6}$/i.test(settings.color))) invalid();
  if (settings.footerText != null) text(settings.footerText, 500);
}

function validateListing({ columns, rows, meta, format, spec }) {
  if (!['html', 'pdf', 'xlsx', 'csv'].includes(format)) invalid();
  text(spec, 128);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(spec)) invalid();
  fields(meta, ['title', 'filters']);
  text(meta.title, 512);
  if (!Array.isArray(meta.filters) || !Array.isArray(rows) || !Array.isArray(columns) || !columns.length) invalid();
  bounded(rows.length <= MAX_ROWS && columns.length <= MAX_COLUMNS && meta.filters.length <= 100);
  bounded(rows.length * columns.length <= MAX_CELLS);
  for (const filter of meta.filters) {
    fields(filter, ['label', 'value']);
    text(filter.label, 512);
    scalar(filter.value);
  }
  const keys = new Set();
  for (const column of columns) {
    fields(column, ['key', 'label', 'type']);
    text(column.key, 160);
    text(column.label, 512);
    if (!/^[\w$][\w$.-]*$/.test(column.key) || Object.hasOwn(Object.prototype, column.key)
        || column.key === 'prototype' || keys.has(column.key) || !COLUMN_TYPES.has(column.type)) invalid();
    keys.add(column.key);
  }
  validateListingRows(rows, keys);
}

function validateListingRows(rows, keys) {
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) invalid();
    for (const [key, value] of Object.entries(row)) {
      if (!keys.has(key)) invalid();
      scalar(value);
    }
  }
}

export function validateDocumentIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0) invalid();
  bounded(ids.length <= MAX_DOCUMENTS);
  if (ids.some(id => typeof id !== 'string' || !/^[a-z0-9]{1,32}$/i.test(id))) invalid();
}

function validateDocument({ spec, recordIds, format, showExchangeRate }) {
  if (!DOCUMENT_SPECS.has(spec) || !['html', 'pdf'].includes(format)) invalid();
  if (showExchangeRate !== undefined && (showExchangeRate !== true || !EXCHANGE_SPECS.has(spec))) invalid();
  validateDocumentIds(recordIds);
}

function validateModel({ spec, format, meta, rows }) {
  if (spec !== 'fiscal-models' || format !== 'pdf' || !Array.isArray(rows)) invalid();
  fields(meta, ['year', 'period', 'contact', 'phone']);
  if (!['number', 'string'].includes(typeof meta.year) || !/^\d{4}$/.test(String(meta.year))) invalid();
  text(meta.period, 4);
  if (!/^[0-9A-Z]+$/.test(meta.period)) invalid();
  text(meta.contact, 256);
  text(meta.phone, 64);
  bounded(rows.length <= MAX_ROWS);
  for (const row of rows) {
    fields(row, ['key', 'name', 'nif', 'base']);
    text(row.key, 32);
    text(row.name, 512);
    text(row.nif, 64);
    if (typeof row.base === 'string') {
      text(row.base, 64);
      if (!/^-?\d+(?:\.\d+)?$/.test(row.base)) invalid();
    } else if (!Number.isFinite(row.base)) invalid();
  }
}

export function validatePrintable(input) {
  if (!LOCALES.has(input?.locale)) invalid();
  const common = ['kind', 'format', 'locale', 'settings'];
  switch (input.kind) {
    case 'listing':
      fields(input, [...common, 'spec', 'columns', 'rows', 'meta']);
      validateListing(input);
      break;
    case 'document':
      fields(input, [...common, 'spec', 'recordIds', 'showExchangeRate']);
      validateDocument(input);
      break;
    case 'model-349':
      fields(input, ['kind', 'format', 'locale', 'spec', 'meta', 'rows']);
      validateModel(input);
      break;
    case 'listing-preview':
    case 'document-preview':
      fields(input, common);
      if (input.format !== 'html') invalid();
      break;
    default: invalid();
  }
  validateSettings(input.settings);
  return input;
}

/** Limit the actual byte stream even for requests with no Content-Length. */
async function readJson(req) {
  const declared = Number(req.headers['content-length']);
  bounded(Number.isNaN(declared) || declared <= MAX_BYTES);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    bounded(size <= MAX_BYTES);
    chunks.push(bytes);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    invalid();
  }
  return input;
}

export async function readPrintable(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') invalid();
  return validatePrintable(await readJson(req));
}

/** The existing interactive report contract has its own report-specific
 * filters. Only print-* can reference business records for an artifact PDF. */
export async function readRenderRequest(req, reportId) {
  const input = await readJson(req);
  fields(input, ['format', 'params', 'locale', 'limit', 'dynamicLabels']);
  const { format = 'html', params = {}, locale = 'en_US' } = input;
  if (!['pdf', 'html', 'preview', 'xlsx', 'csv'].includes(format)
      || typeof locale !== 'string' || (locale && !/^[a-z]{2}(?:[_-][A-Za-z]{2})?$/.test(locale))
      || !params || typeof params !== 'object' || Array.isArray(params) || hasReservedReportFields(params)) invalid();
  if (!reportId.startsWith('print-')) return input;
  fields(params, ['documentId', 'documentIds']);
  if (Object.keys(params).length !== 1 || !['pdf', 'html', 'preview'].includes(format)) invalid();
  if (params.documentIds !== undefined && format !== 'pdf') invalid();
  const ids = params.documentIds === undefined ? [params.documentId] : params.documentIds;
  validateDocumentIds(ids);
  return { ...input, params: { documentId: ids[0] }, documentIds: ids };
}

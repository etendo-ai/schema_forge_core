/**
 * POST /api/reports/printables. Dev, preview and production all use this
 * handler. The functional repo supplies its own trusted template factory.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ReportAuthError, resolveReportSession } from './report-auth.js';
import { hydrateDocumentBranding } from './report-branding.js';
import { readPrintable } from './printable-request.js';
import { renderPrivateReport } from './jsreport-client.js';

function denied() {
  throw new ReportAuthError(403, 'PRINT_ACCESS_DENIED');
}

function unavailable() {
  throw new ReportAuthError(502, 'PRINT_DATA_UNAVAILABLE');
}

// The active environment is selected from roleList[].orgList (the same
// membership check as EtendoGoJwtServlet.roleContainsOrganization). A role
// with org 0 can read all organizations of its current tenant. Record-level
// access and organization hierarchy remain the responsibility of NEO.
export function assertPrintSession(session) {
  const ids = [session.clientId, session.orgId, session.roleId];
  if (!ids.every(id => typeof id === 'string' && id.trim())
      || !session.roleOrgIds.some(id => id === '0' || id === session.orgId)) denied();
}

function etendoFetch(url, init) {
  return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(30_000) });
}

export async function neoRead(path, { etendoBase, session }) {
  const res = await etendoFetch(etendoBase + '/sws/neo/' + path, { headers: session.forwardHeaders });
  if (!res.ok) {
    await res.body?.cancel();
    if ([401, 403, 404].includes(res.status)) denied();
    unavailable();
  }
  const result = await res.json();
  if (result?.response?.status < 0 || result?.error) denied();
  return result;
}

// The artifact inventory bounds the NEO paths. A caller cannot substitute a
// pseudo-spec or an unrelated service for the window being printed.
export function primaryEntity(artifactsDir, spec) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(spec)) denied();
  const file = join(artifactsDir, spec, 'contract.json');
  if (!existsSync(file)) denied();
  const entity = JSON.parse(readFileSync(file, 'utf8')).frontendContract?.window?.primaryEntity;
  if (typeof entity !== 'string' || !/^[\w-]+$/.test(entity)) denied();
  return entity;
}

async function authorizeListing(input, context) {
  const entity = primaryEntity(context.artifactsDir, input.spec);
  // NeoRequestRouter checks hasWindowAccessForSpec before GET /{spec}.
  // Display values in the request never cause a record lookup.
  const window = await neoRead(input.spec, context);
  if (window?.name !== input.spec || window.type !== 'W' || !Array.isArray(window.entities)
      || !window.entities.some(item => item.name === entity)) denied();
}

async function documents(input, context) {
  const data = [];
  const query = input.showExchangeRate ? '?showExchangeRate=true' : '';
  // NEO checks read permission, tenant, organization and each actual
  // document. Render only after every member of the batch has passed.
  for (const id of input.recordIds) {
    const record = await neoRead('printable-data/' + input.spec + '/' + id + query, context);
    if (record?.document !== input.spec || !record.data || typeof record.data !== 'object'
        || Array.isArray(record.data)) unavailable();
    data.push(record.data);
  }
  return data;
}

async function companyBranding(input, context) {
  if (input.kind !== 'document-preview' && input.settings?.showLogo !== 'on') return {};
  const { organization, yourCompanyDocumentImageId } = await neoRead('session', context);
  const company = organization && {
    name: organization.name, address1: organization.address1, address2: organization.address2,
    cityLine: organization.cityLine, taxId: organization.taxId,
  };
  const { companyLogoDataUrl: logo } = await hydrateDocumentBranding({
    org_logo_id: yourCompanyDocumentImageId,
  }, { etendoBase: context.etendoBase, authHeaders: context.session.forwardHeaders, fetchImpl: etendoFetch });
  return { company, logo };
}

async function loadData(input, context) {
  if (input.kind === 'document') return { documentData: await documents(input, context) };
  if (input.kind === 'listing') await authorizeListing(input, context);
  if (input.kind === 'model-349') {
    // This is the editable draft, not a filing. Use the fiscal endpoint's
    // organization, never an identity supplied by the browser.
    const params = new URLSearchParams({ year: input.meta.year, period: input.meta.period });
    const fiscal = await neoRead('fiscal349/operators?' + params, context);
    if (!Array.isArray(fiscal?.operators) || typeof fiscal.orgName !== 'string') unavailable();
    input.meta.nif = fiscal.orgNif || '';
    input.meta.orgName = fiscal.orgName;
    return {};
  }
  return companyBranding(input, context);
}

export function sendPrintError(res, error) {
  const auth = error instanceof ReportAuthError;
  const code = auth ? error.code : 'REPORT_RENDER_FAILED';
  res.statusCode = auth ? error.status : 502;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ error: code, code }));
}

export async function handlePrintable(req, res, {
  etendoBase, artifactsDir, getSeparators, loadTemplates, rendererEnv,
}) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (req.method !== 'POST') throw new ReportAuthError(405, 'METHOD_NOT_ALLOWED');
    const session = await resolveReportSession(req.headers, { method: req.method, etendoBase, fetchImpl: etendoFetch });
    assertPrintSession(session);
    const input = await readPrintable(req);
    const data = await loadData(input, { artifactsDir, session, etendoBase });
    const { buildPrintable } = await loadTemplates();
    const payload = buildPrintable(input, { ...data, separators: await getSeparators() });
    const { body, contentType } = await renderPrivateReport(payload, rendererEnv);
    if (input.format === 'html') {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    }
    res.setHeader('Content-Type', contentType);
    res.statusCode = 200;
    res.end(body);
  } catch (error) {
    sendPrintError(res, error);
  }
}

/**
 * THE single definition of the active-filters summary shown at the top of a
 * rendered report — resolves every filled request param into a
 * `{ label, value }` pair, in the requested locale.
 *
 * Why this module exists: this logic lived inline in the Vite dev plugin's
 * request handler (never a standalone function, so never importable) with an
 * independent copy — `filterAndTransformParams` — in the production
 * report-server. They had already drifted: the dev copy resolves a select
 * param's stored option code (`'S'`, `'acct'`) to its human label via
 * `paramDef.options`; the server copy did not, so any report using a plain
 * `options` select (Balance Sheet's/Profit & Loss's/Trial Balance's
 * `accountLevel`, and originally Tax Report's own hardcoded `dateType`/
 * `transactionType`/`taxType`/`bpNameType`) showed the raw code server-side
 * instead of the label.
 *
 * Same rule as report-i18n.js / report-grouping.js / report-sql.js: code that
 * lives in a shared module reaches production, code written inline in the dev
 * plugin never does. Do not re-add a local copy — extend this module.
 */

import { pickLabel, pickUiStrings } from './report-i18n.js';

/**
 * The value a filter shows before any formatting: a select option / dimension / toggle resolved to its human label, else the
 * display name a search selector sent (it sends UUIDs as values), else the raw value.
 */
function resolveDisplayValue({ k, v, paramDef, params, contract, locale }) {
  // Use display name if available (for search selectors that send UUIDs)
  const shown = params[`_display_${k}`] || v;

  if (k === 'groupBy') {
    // groupBy stores the dimension's own key ('bpartner', 'product') — resolve
    // it to that dimension parameter's human label.
    const dimParam = (contract.parameters || []).find((p) => p.groupByValue === v);
    // `noneLabel` (ETP-6417): the report's "no grouping" choice has no dimension to name it ("Sin agrupar", not "none").
    const noneLabel = v === 'none' ? paramDef?.noneLabel : undefined;
    return pickLabel(dimParam?.label ?? noneLabel, locale, v);
  }
  if (paramDef?.options) {
    // Any select with a literal `options` list stores the raw option value
    // ('S', 'acct', 'B'…). Resolve it to the human label so the filter reads
    // "Account Level: Subcuenta", not "Account Level: S".
    const opt = paramDef.options.find((o) => String(o.value) === String(v));
    return opt ? pickLabel(opt.label, locale, v) : shown;
  }
  if (paramDef?.type === 'toggle') {
    // A `false` toggle never reaches here (filtered out above, since it's the
    // "off" default and clutters nothing); an "on" toggle otherwise showed the
    // raw JS/string value ("true") verbatim in the filter grid.
    const ui = pickUiStrings(locale);
    return (v === true || v === 'true') ? ui.yes : ui.no;
  }
  return shown;
}

/** A multi-value display ("a | b") reads "a, b". */
function joinPipeSeparated(value) {
  if (typeof value === 'string' && value.includes(' | ')) return value.split(' | ').filter(Boolean).join(', ');
  return value;
}

/**
 * Format date values from ISO (YYYY-MM-DD) to DD/MM/YYYY (MM/DD/YYYY in en_US for a contract that declares `localeDates`,
 * so every date the report prints, headers included, is in the one order of the language: ETP-6417).
 */
function isoDateText(value, paramDef, contract, locale) {
  if (paramDef?.type !== 'date' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const [y, m, d] = value.split('-');
  return contract.localeDates && locale === 'en_US' ? `${m}/${d}/${y}` : `${d}/${m}/${y}`;
}

/**
 * Builds the ordered list of active filters for a render, in contract
 * parameter declaration order, skipping anything empty/undefined and any
 * `_display_*` shadow key.
 *
 * @param {Record<string, unknown>} params - the render request's raw params
 * @param {object} contract - the report contract (for parameter labels/options)
 * @param {string} [locale] - defaults to en_US, same as every other shared helper
 * @param {{ dynamicLabels?: boolean }} [opts] - `dynamicLabels` (ETP-6618): the export of an interactive view that asks
 *   for it (render body `dynamicLabels: true`) names each filter as its panel does, the parameter's `dynamicLabel` when it
 *   declares one, and leaves out a `legacyOnly` parameter (ETP-6722); any other export (the classic viewer) keeps
 *   `summaryLabel` / `label` and every parameter, exactly as before
 * @returns {Array<{label: string, value: string}>}
 */
export function filterAndTransformParams(params, contract, locale = 'en_US', { dynamicLabels = false } = {}) {
  return Object.entries(params)
    .filter(([k, v]) => {
      if (!v || v === '' || k.startsWith('_display_')) return false;
      // A `hidden: true` param (acctSchemaId auto-resolved from the session,
      // or an internal-only toggle like showDetails/groupByBp) is never
      // presented as a choosable control in the sidebar, so it was never
      // something the user "filtered by" — showing it in the summary reads
      // as a choice the user made when it's really just session context or
      // plumbing (ETP-5013: "General Ledger: Esquema GO" appearing on every
      // render, unasked).
      //
      // `orgId` is the one deliberate exception (ETP-5013 follow-up): every
      // report is scoped to an organization whether the user picked one or
      // not, and the user asked for that scope to always be visible in the
      // summary — not "the org I happened to filter by" but "which org this
      // report is FOR", closer to a document header than a filter choice.
      // Relies on the caller populating `_display_orgId` with the org's real
      // name (ReportViewerPage.jsx) — without it this would show the raw
      // UUID, exactly the "Organization: <uuid>" problem that got orgId
      // hidden here in the first place.
      //
      // A param this report's OWN contract doesn't declare at all (paramDef
      // undefined) must be excluded too, not just a declared-and-hidden one
      // (ETP-5013 follow-up) — a cross-report drill-down (e.g. Trial
      // Balance's "account" link opening a General Ledger detail modal)
      // spreads the SOURCE report's entire params object into the request
      // for the TARGET report; `accountLevel`/`openingEntryAmount` (Trial
      // Balance-only) otherwise leaked into General Ledger's filter summary,
      // since `!undefined?.hidden` is `true` — an unrecognized param
      // defaulted to "shown" instead of "not applicable here".
      const paramDef = contract.parameters?.find((p) => p.name === k);
      // `showInSummary` (ETP-6417): a hidden control that is still part of what the report says about itself (the Stock report's
      // comparison date, driven by the compare select, never a field of its own) prints like a filter.
      if (!((paramDef && (!paramDef.hidden || paramDef.showInSummary)) || k === 'orgId')) return false;
      // A section flagged `excludeFromSummary` (ETP-5128, report-journal-entries'
      // own "Options" toggles — regular/closing/opening/divide-up/description) is
      // operational rendering config, not a real business filter the user chose
      // — showing 5-6 "X: Sí" entries in the printed header read as noise, but
      // the controls must stay fully interactive in the sidebar. Distinct from
      // `paramDef.hidden` above, which hides a param from BOTH the sidebar AND
      // this summary — this only ever affects the summary.
      const section = (contract.sections || []).find((s) => s.id === paramDef?.section);
      // Same flag at parameter level: a param that only drives the interactive
      // view (e.g. a `ledgerStart` dateFrom on a point-in-time balance) must
      // not print in the export header, while staying a live control.
      if (paramDef?.excludeFromSummary) return false;
      // ETP-6722 CP-12: a `legacyOnly` param is a control only the old viewer offers (P&L / Balance "show only accounts
      // with value", which the interactive view always sends as 'true'): its export never prints it as a choice.
      if (dynamicLabels && paramDef?.legacyOnly) return false;
      return !section?.excludeFromSummary;
    })
    .map(([k, v]) => {
      const paramDef = contract.parameters?.find((p) => p.name === k);
      const displayValue = isoDateText(joinPipeSeparated(resolveDisplayValue({ k, v, paramDef, params, contract, locale })), paramDef, contract, locale);
      const shownLabel = (dynamicLabels ? paramDef?.dynamicLabel : undefined) ?? paramDef?.summaryLabel ?? paramDef?.label;
      return { label: pickLabel(shownLabel, locale, k), value: displayValue };
    });
}

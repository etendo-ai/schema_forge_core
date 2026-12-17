/**
 * Opt-in worksheet options for the Excel a report renders (ETP-6711): a frozen header row and an autofilter over the table.
 *
 * jsreport's `html-to-xlsx` recipe has no option for either (its table markup only carries cell type, format and widths), so the
 * workbook it returns is post-processed here: the first worksheet's XML gets a frozen pane under row 1 and an `<autoFilter>` over
 * the table's range, plus the `_xlnm._FilterDatabase` defined name Excel writes next to every autofilter. Pure over a Buffer
 * (jszip is the only dependency), so it is testable without a jsreport container.
 *
 * Shared by BOTH render paths (the deployed report-server and the dev plugin report-api.js, which loads it through loadReportCli),
 * so the two cannot drift (ETP-4898). Opt-in per TEMPLATE FILE through the report contract, so no other report or template changes:
 *
 *   "xlsxSheet": { "template-groups-excel.hbs": { "autoFilter": true, "freezeHeaderRow": true } }
 *
 * The header is row 1 (a flat table with one header row, which is what the templates that opt in render).
 */
// jszip is loaded lazily inside applyXlsxSheetOptions so a missing install cannot stop the importing server from booting.

/** Options the contract declares for the template file that rendered this Excel, or null when it declares none. */
export function xlsxSheetOptionsFor(contract, templateFile) {
  const opts = contract?.xlsxSheet?.[templateFile];
  if (!opts || typeof opts !== 'object') return null;
  const autoFilter = opts.autoFilter === true;
  const freezeHeaderRow = opts.freezeHeaderRow === true;
  return autoFilter || freezeHeaderRow ? { autoFilter, freezeHeaderRow } : null;
}

const colToNumber = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
function numberToCol(n) {
  let s = '';
  for (let v = n; v > 0; v = Math.floor((v - 1) / 26)) s = String.fromCharCode(65 + ((v - 1) % 26)) + s;
  return s;
}

/** "A1:K42" over every cell of the sheet, or null for an empty sheet. */
export function sheetRange(sheetXml) {
  let maxCol = 0;
  let maxRow = 0;
  for (const m of sheetXml.matchAll(/<c\s[^>]*?\br="([A-Z]+)(\d+)"/g)) {
    maxCol = Math.max(maxCol, colToNumber(m[1]));
    maxRow = Math.max(maxRow, Number(m[2]));
  }
  return maxCol && maxRow ? `A1:${numberToCol(maxCol)}${maxRow}` : null;
}

// Elements that may follow <autoFilter> in a worksheet (CT_Worksheet order): it goes right before the first one present.
const AFTER_AUTOFILTER = ['sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting', 'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'];

const FROZEN_PANE = '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>';

function withFrozenRow(xml) {
  const open = /<sheetViews>\s*<sheetView\b([^>]*?)\/?>/.exec(xml);
  if (open) {
    // Keep the existing sheetView attributes (gridlines, zoom...); replace its panes/selections.
    const attrs = open[1].endsWith('/') ? open[1].slice(0, -1).trimEnd() : open[1];
    return xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/, `<sheetViews><sheetView${attrs}>${FROZEN_PANE}</sheetView></sheetViews>`);
  }
  const views = `<sheetViews><sheetView workbookViewId="0">${FROZEN_PANE}</sheetView></sheetViews>`;
  const anchor = /<dimension\b[^>]*\/>|<sheetPr\b[^>]*\/>|<\/sheetPr>/.exec(xml);
  if (anchor) return xml.slice(0, anchor.index + anchor[0].length) + views + xml.slice(anchor.index + anchor[0].length);
  return xml.replace(/(<worksheet\b[^>]*>)/, `$1${views}`);
}

/** `A1` -> `$A$1` (the absolute form a defined name needs). */
function absoluteCell(cell) {
  const digit = cell.search(/\d/);
  return digit < 1 ? cell : `$${cell.slice(0, digit)}$${cell.slice(digit)}`;
}

function withAutoFilter(xml, range) {
  const filter = `<autoFilter ref="${range}"/>`;
  const without = xml.replace(/<autoFilter\b[^>]*?(?:\/>|>[\s\S]*?<\/autoFilter>)/, '');
  let at = without.lastIndexOf('</worksheet>');
  for (const tag of AFTER_AUTOFILTER) {
    const i = without.search(new RegExp(`<${tag}[\\s>/]`));
    if (i !== -1 && i < at) at = i;
  }
  return without.slice(0, at) + filter + without.slice(at);
}

/** The worksheet XML with the requested options applied (untouched when there is nothing to filter). */
export function patchSheetXml(xml, { autoFilter = false, freezeHeaderRow = false } = {}) {
  let out = xml;
  if (freezeHeaderRow) out = withFrozenRow(out);
  const range = autoFilter ? sheetRange(out) : null;
  if (range) out = withAutoFilter(out, range);
  return out;
}

/** Registers `_xlnm._FilterDatabase` for the first sheet, the way Excel writes it beside an autofilter. */
export function patchWorkbookXml(workbookXml, range) {
  const sheet = /<sheet\b[^>]*?\bname="([^"]*)"/.exec(workbookXml);
  if (!sheet || !range) return workbookXml;
  const [from, to] = range.split(':').map(absoluteCell);
  // The name is XML-escaped in workbook.xml: unescape, double the quotes Excel's sheet reference needs, escape again.
  const plain = sheet[1].replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const quoted = `'${plain.replace(/'/g, "''")}'`.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const name = `<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">${quoted}!${from}:${to}</definedName>`;
  if (/<definedNames>/.test(workbookXml)) return workbookXml.replace('<definedNames>', `<definedNames>${name}`);
  if (/<definedNames\s*\/>/.test(workbookXml)) return workbookXml.replace(/<definedNames\s*\/>/, `<definedNames>${name}</definedNames>`);
  return workbookXml.replace('</sheets>', `</sheets><definedNames>${name}</definedNames>`);
}

/**
 * Applies the options to the first worksheet of an .xlsx and returns the new workbook. Anything unexpected (not a zip, no
 * worksheet) returns the original buffer: the export still works, just without the extras.
 */
export async function applyXlsxSheetOptions(buffer, options) {
  if (!options) return buffer;
  try {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(buffer);
    const sheetPath = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0];
    if (!sheetPath) return buffer;
    const patched = patchSheetXml(await zip.file(sheetPath).async('string'), options);
    zip.file(sheetPath, patched);
    const range = options.autoFilter ? /<autoFilter ref="([^"]+)"/.exec(patched)?.[1] : null;
    if (range && zip.file('xl/workbook.xml')) zip.file('xl/workbook.xml', patchWorkbookXml(await zip.file('xl/workbook.xml').async('string'), range));
    return await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  } catch {
    return buffer;
  }
}

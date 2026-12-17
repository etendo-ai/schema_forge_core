// @covers cli/src/xlsx-sheet-options.js
// @covers tools/report-server/server.js
/**
 * ETP-6711 — the opt-in frozen header row + autofilter the Stock groups Excel gets after jsreport renders it. Built on a minimal
 * real .xlsx (zip) so the whole path, from contract option to workbook XML, is exercised without a jsreport container.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { xlsxSheetOptionsFor, applyXlsxSheetOptions, patchSheetXml, sheetRange } from '../src/xlsx-sheet-options.js';

const here = dirname(fileURLToPath(import.meta.url));
const SHEET = (extra = '', views = '<sheetViews><sheetView workbookViewId="0"/></sheetViews>') =>
  `<?xml version="1.0"?><worksheet xmlns="x"><dimension ref="A1:C3"/>${views}<cols/><sheetData><row r="1"><c r="A1"/><c r="C1"/></row><row r="3"><c r="B3"/></row></sheetData>${extra}<pageMargins/></worksheet>`;

async function workbook(sheetXml, workbookXml = '<workbook><sheets><sheet name="Stock" sheetId="1"/></sheets></workbook>') {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', workbookXml);
  zip.file('xl/worksheets/sheet1.xml', sheetXml);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const read = async (buf, path) => (await JSZip.loadAsync(buf)).file(path).async('string');

describe('xlsxSheetOptionsFor — opt-in per template file (ETP-6711)', () => {
  const contract = { xlsxSheet: { 'template-groups-excel.hbs': { autoFilter: true, freezeHeaderRow: true }, 'only-freeze.hbs': { freezeHeaderRow: true }, 'empty.hbs': {}, 'bad.hbs': 'yes' } };
  const cases = [
    ['a declared template', contract, 'template-groups-excel.hbs', { autoFilter: true, freezeHeaderRow: true }],
    ['only one option', contract, 'only-freeze.hbs', { autoFilter: false, freezeHeaderRow: true }],
    ['another template of the same report', contract, 'template-excel.hbs', null],
    ['an empty entry', contract, 'empty.hbs', null],
    ['a non-object entry', contract, 'bad.hbs', null],
    ['no xlsxSheet in the contract', {}, 'template-groups-excel.hbs', null],
    ['no contract', undefined, 'template-groups-excel.hbs', null],
  ];
  for (const [label, c, file, expected] of cases) it(label, () => assert.deepEqual(xlsxSheetOptionsFor(c, file), expected));
});

describe('applyXlsxSheetOptions (ETP-6711)', () => {
  it('freezes row 1, filters the used range (columns beyond Z included) and registers the filter name', async () => {
    const wide = SHEET().replace('<c r="C1"/>', '<c r="AB1"/>');
    const out = await applyXlsxSheetOptions(await workbook(wide, '<workbook><sheets><sheet name="O&apos;Hara &amp; Co" sheetId="1"/></sheets></workbook>'), { autoFilter: true, freezeHeaderRow: true });
    const sheet = await read(out, 'xl/worksheets/sheet1.xml');
    assert.match(sheet, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
    assert.match(sheet, /<autoFilter ref="A1:AB3"\/><pageMargins\/>/); // before the elements that must follow it
    assert.ok(sheet.indexOf('<sheetViews>') < sheet.indexOf('<sheetData>') && sheet.indexOf('</sheetData>') < sheet.indexOf('<autoFilter'));
    assert.match(await read(out, 'xl/workbook.xml'), /<definedName name="_xlnm\._FilterDatabase" localSheetId="0" hidden="1">'O''Hara &amp; Co'!\$A\$1:\$AB\$3<\/definedName>/);
  });

  it('only the requested option is applied, and a second pass does not duplicate the filter', async () => {
    const freezeOnly = await read(await applyXlsxSheetOptions(await workbook(SHEET()), { autoFilter: false, freezeHeaderRow: true }), 'xl/worksheets/sheet1.xml');
    assert.doesNotMatch(freezeOnly, /autoFilter/);
    const filterOnly = await applyXlsxSheetOptions(await workbook(SHEET()), { autoFilter: true, freezeHeaderRow: false });
    assert.doesNotMatch(await read(filterOnly, 'xl/worksheets/sheet1.xml'), /<pane/);
    const twice = await read(await applyXlsxSheetOptions(filterOnly, { autoFilter: true, freezeHeaderRow: false }), 'xl/worksheets/sheet1.xml');
    assert.equal(twice.match(/<autoFilter/g).length, 1);
  });

  it('keeps the existing sheetView attributes, handles a sheet with no sheetViews and an existing definedNames', async () => {
    const kept = patchSheetXml(SHEET('', '<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>'), { freezeHeaderRow: true });
    assert.match(kept, /<sheetView showGridLines="0" workbookViewId="0"><pane/);
    const none = patchSheetXml(SHEET('', ''), { freezeHeaderRow: true });
    assert.match(none, /<dimension ref="A1:C3"\/><sheetViews><sheetView workbookViewId="0"><pane/);
    const out = await applyXlsxSheetOptions(await workbook(SHEET(), '<workbook><sheets><sheet name="S" sheetId="1"/></sheets><definedNames><definedName name="x">1</definedName></definedNames></workbook>'), { autoFilter: true });
    assert.match(await read(out, 'xl/workbook.xml'), /<definedNames><definedName name="_xlnm\._FilterDatabase"[^>]*>'S'!\$A\$1:\$C\$3<\/definedName><definedName name="x">/);
  });

  it('leaves the workbook untouched with no options, no cells, or bytes that are not an xlsx', async () => {
    const buf = await workbook(SHEET());
    assert.equal(await applyXlsxSheetOptions(buf, null), buf);
    assert.equal(sheetRange('<worksheet><sheetData/></worksheet>'), null);
    assert.doesNotMatch(patchSheetXml('<worksheet><sheetData/></worksheet>', { autoFilter: true }), /autoFilter/);
    const junk = Buffer.from('not a zip');
    assert.equal(await applyXlsxSheetOptions(junk, { autoFilter: true }), junk);
  });
});

describe('server.js wiring (ETP-6711)', () => {
  const reportServer = join(here, '..', '..', 'tools', 'report-server');
  const server = readFileSync(join(reportServer, 'server.js'), 'utf8');
  it('post-processes only an xlsx render, keyed by the template file that rendered it', () => {
    assert.match(server, /format === 'xlsx' \? xlsxSheetOptionsFor\(contract, templateFile\) : null/);
    assert.match(server, /xlsxOptions \? applyXlsxSheetOptions\(body, xlsxOptions\) : withCsvBom\(format, body\)/);
    assert.match(server, /finalizeRenderedBody\(format, body, contract, xlsxTemplateFile\)/);
    assert.match(server, /perFormatPath === defaultPath\) return perFormatFile;\s*return 'template\.hbs'/);
  });
  it('imports the shared module from cli/src, and the image can resolve its jszip from there', () => {
    assert.match(server, /from '\.\.\/\.\.\/cli\/src\/xlsx-sheet-options\.js'/);
    assert.match(readFileSync(join(reportServer, 'Dockerfile'), 'utf8'), /ln -sfn \/app\/tools\/report-server\/node_modules \/app\/node_modules/);
    assert.ok(JSON.parse(readFileSync(join(reportServer, 'package.json'), 'utf8')).dependencies.jszip);
    assert.ok(JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).dependencies.jszip, 'the published CLI declares jszip');
  });
});

// @covers cli/src/report-html-helpers.js
// @covers cli/src/report-groups.js
/**
 * @covers cli/src/report-groups.js
 * @covers cli/src/report-html-helpers.js
 * @covers artifacts/inventory-stock-report/template-groups.hbs
 * @covers artifacts/inventory-stock-report/template-groups-csv.hbs
 * @covers artifacts/inventory-stock-report/template-groups-excel.hbs
 *
 * ETP-6417 — the Stock report's templates, compiled with the helpers the DEPLOYED report server registers (core's
 * `registerReportHelpers`, never the functional repo's copy) and fed by core's own `buildRenderGroupsTree`. A helper only the
 * other copy has throws "Missing helper" here, in core CI, instead of as a 500 in staging. The templates live in the functional
 * repo (`artifacts/`): the sibling checkout, or `SCHEMA_FORGE_ARTIFACTS`; without either the suite says so and skips.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { registerReportHelpers } from '../src/report-html-helpers.js';
import { buildRenderGroupsTree } from '../src/report-groups.js';
import { buildContractLabels } from '../src/report-i18n.js';

const ARTIFACTS = process.env.SCHEMA_FORGE_ARTIFACTS || resolve(import.meta.dirname, '../../../schema_forge/artifacts');
const HAVE = existsSync(resolve(ARTIFACTS, 'inventory-stock-report/template-groups.hbs'));
const Handlebars = createRequire(import.meta.url)('handlebars');

const read = (rel) => readFileSync(resolve(ARTIFACTS, rel), 'utf8');
const BRANDING = existsSync(resolve(ARTIFACTS, '../templates/reports/document-branding.hbs')) ? read('../templates/reports/document-branding.hbs') : '';
const compile = (rel) => {
  const hb = Handlebars.create();
  registerReportHelpers(hb, '');
  return hb.compile(read(rel).replace(/\{\{>\s*document-branding\s*\}\}/g, BRANDING));
};

const leaf = (warehouse, category, product, extra = {}) => ({
  warehouse_id: `w-${warehouse}`, warehouse_name: warehouse, category_id: `c-${category}`, category_name: category,
  product_id: `p-${product}`, product_value: `SK-${product}`, product_name: product, uom: 'Unit',
  qty: 10, unit_cost: 2, value: 20, qty_ref: 6, unit_cost_ref: 2, value_ref: 12, currency: 'EUR', ...extra,
});
const ROWS = [leaf('Alpha', 'Drinks', 'Water'), leaf('Alpha', 'Food', 'Cheese', { qty: 0, value: 0 }), leaf('Beta', 'Drinks', 'Water', { qty_ref: 0, value_ref: 0 })];
const contract = JSON.parse(HAVE ? read('inventory-stock-report/report-contract.json') : '{}');
const params = { dateTo: '2026-12-01', compareDate: '2026-10-31', groupBy: 'warehouse', thenBy: 'category', measure: 'both' };

function metaFor(over = {}, input = ROWS, locale = 'es_ES') {
  const p = { ...params, ...over };
  // No compared date, no compared columns: the leaves then carry no reference either (the build infers a comparison from them).
  const leaves = p.compareDate ? input : input.map(({ qty_ref, unit_cost_ref, value_ref, ...rest }) => rest);
  const { rows, meta } = buildRenderGroupsTree(leaves, p, contract, locale);
  return { rows, data: { css: '', meta: { title: 'Stock', filters: [], params: p, locale, labels: buildContractLabels(contract, locale), isInteractive: false, ...meta }, rows } };
}

const csvOf = (data) => compile('inventory-stock-report/template-groups-csv.hbs')(data).trim().split('\n');
const xlsxOf = (data) => compile('inventory-stock-report/template-groups-excel.hbs')(data);
const csvLine = (lines, name) => lines.find((l) => l.split(/[;,]/)[2] === name);
const xlsxRow = (xlsx, name) => xlsx.split('<tr>').find((r) => r.includes(`<td>${name}</td>`));

describe('Stock templates render with the helpers the deployed report server registers (ETP-6417)', { skip: !HAVE && 'the functional repo artifacts are not next to this checkout (set SCHEMA_FORGE_ARTIFACTS)' }, () => {
  for (const measure of ['both', 'units', 'value']) {
    it(`template-groups.hbs (PDF/HTML) with a comparison, measure ${measure}: no missing helper, cards, % with two decimals like P&L`, () => {
      const html = compile('inventory-stock-report/template-groups.hbs')(metaFor({ measure }).data);
      assert.match(html, /<div class="kpi-label">Valor del stock<\/div>/);
      assert.match(html, /\d+,\d{2} %/); // formatCurrency, as the P&L PDF prints its %
      assert.doesNotMatch(html, /undefined|\[object/);
    });
  }

  it('template-groups.hbs without a comparison renders too', () => {
    const html = compile('inventory-stock-report/template-groups.hbs')(metaFor({ compareDate: '' }).data);
    assert.match(html, /<th class="cell-amount">Coste<\/th>/); // "Coste" (CP-27), no longer "Coste medio"
    assert.doesNotMatch(html, /Coste medio/);
  });

  // CP-27: the cost shows on a product with no stock too (core ships its unit_cost); a product with no cost has none to show.
  it('a product with no stock prints its cost in the PDF, CSV and Excel; one with no cost prints "—" / an empty cell, value included', () => {
    const zero = [
      leaf('Alpha', 'Food', 'Cheese', { qty: 0, value: 0, unit_cost: 2.5 }),
      leaf('Alpha', 'Food', 'Salt', { qty: 0, value: null, unit_cost: null }),
      leaf('Alpha', 'Food', 'Bread', { qty: 4, value: 8, unit_cost: 2 }),
    ];
    const { data } = metaFor({ compareDate: '', measure: 'both', thenBy: 'none' }, zero);
    const html = compile('inventory-stock-report/template-groups.hbs')(data);
    const row = (name) => html.split(`${name}</span>`)[1].split('</tr>')[0];
    assert.match(row('Cheese'), /<td class="cell-amount">2,50<\/td>\s*<td class="cell-amount">0,00<\/td>/);
    assert.match(row('Salt'), /<td class="cell-amount">—<\/td>\s*<td class="cell-amount">—<\/td>/); // no cost: no value either (core value rule), not 0,00
    assert.match(row('Alpha'), /<td class="cell-amount"><\/td>/); // the group row: no cost
    const csv = csvOf(data);
    assert.equal(csvLine(csv, 'Cheese'), 'Alpha;SK-Cheese;Cheese;0,00;Unit;2,50;0,00');
    assert.equal(csvLine(csv, 'Salt'), 'Alpha;SK-Salt;Salt;0,00;Unit;;');
    const xlsx = xlsxOf(data);
    const num = (v) => `<td data-cell-type="number" data-cell-format-str="#,##0.00">${v}</td>`;
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(xlsxRow(xlsx, 'Cheese'), new RegExp(`<td>Unit</td>\\s*${esc(num('2.5'))}\\s*${esc(num('0'))}`));
    const blank = '<td data-cell-type="string" data-cell-format-str="#,##0.00"></td>';
    assert.match(xlsxRow(xlsx, 'Salt'), new RegExp(`<td>Unit</td>\\s*${blank}\\s*${blank}`)); // no cost, no value
  });

  // The CSV and the Excel are FLAT (ETP-6417 CP-34): one row per warehouse x product, no group rows, no Total row, whatever is open.
  const FLAT_CASES = [ // [measure, compareDate, columns]
    ['both', '2026-10-31', 13], ['units', '2026-10-31', 7], ['value', '2026-10-31', 7],
    ['both', '', 7], ['units', '', 5], ['value', '', 4],
  ];
  for (const [measure, compareDate, columns] of FLAT_CASES) {
    it(`flat CSV and Excel, measure ${measure}, ${compareDate ? 'with' : 'without'} a comparison: ${columns} columns, one row per product, no group or Total rows`, () => {
      const { data } = metaFor({ measure, compareDate });
      const csv = csvOf(data);
      assert.equal(csv.length, 1 + 3, 'a header and the 3 products, nothing else');
      for (const line of csv) assert.equal(line.split(';').length, columns, line);
      assert.match(csv[0], /^Almacén;Código;Producto;/);
      assert.doesNotMatch(csv.join('\n'), /Profundidad|Tipo|Nombre|Grupo|NaN|undefined/);
      assert.doesNotMatch(csv.slice(1).join('\n'), /Total/); // no Total line
      const xlsx = xlsxOf(data);
      assert.equal((xlsx.match(/<tr>/g) || []).length, 1 + 3); // one header row (the autofilter's range) and the products
      assert.equal((xlsx.match(/<th /g) || []).length, columns);
      assert.equal((xlsx.match(/<th style="width: (\d+)px; min-width: \1px">/g) || []).length, columns); // every column has its width
      assert.match(xlsx, /<th style="width: 180px; min-width: 180px">Almacén<\/th>/);
      assert.doesNotMatch(xlsx, /NaN|undefined|Profundidad/);
    });
  }

  it('the compared headers carry their dates and the cost header is the new "Coste comparado"', () => {
    const { data } = metaFor({ measure: 'both' });
    const labels = data.meta.labels;
    const head = csvOf(data)[0].split(';');
    assert.deepEqual(head.slice(3), [
      labels.groupsUom, `${labels.groupsUnits} (01/12/2026)`, `${labels.groupsUnitsRef} (31/10/2026)`, labels.groupsUnitsVar,
      `${labels.groupsAvgCost} (01/12/2026)`, `${labels.groupsAvgCostRef} (31/10/2026)`,
      `${labels.groupsValue} (01/12/2026)`, `${labels.groupsValueRef} (31/10/2026)`, labels.groupsValueVar, 'Var. % valor',
    ]);
    assert.equal(labels.groupsAvgCostRef, 'Coste comparado');
    assert.ok(xlsxOf(data).includes('<th style="width: 140px; min-width: 140px">Coste comparado (31/10/2026)</th>'));
  });

  it('grouped by category the first column is the category and the warehouse is its own column right after it (CSV and Excel)', () => {
    const { data } = metaFor({ groupBy: 'category', thenBy: 'none', measure: 'value', compareDate: '' });
    const csv = csvOf(data);
    assert.match(csv[0], /^Categoría;Almacén;Código;Producto;/);
    for (const line of csv) assert.equal(line.split(';').length, 5, line);
    assert.deepEqual(csv.filter((l) => l.startsWith('Drinks;')).sort(), ['Drinks;Alpha;SK-Water;Water;20,00', 'Drinks;Beta;SK-Water;Water;20,00']); // one row per warehouse x product
    const xlsx = xlsxOf(data);
    assert.match(xlsx, /<th style="width: 180px; min-width: 180px">Categoría<\/th>\s*<th style="width: 180px; min-width: 180px">Almacén<\/th>/);
    assert.equal((xlsx.match(/<th /g) || []).length, 5);
  });

  // ETP-6711 — a product that never moved: Quantity 0 and no warehouse. With a cost it shows the cost and value 0; without one
  // cost and value are empty in the machine formats and "—" on screen / PDF.
  const GHOST = { warehouse_id: '', warehouse_name: '', category_id: 'c-Drinks', category_name: 'Drinks', product_id: 'p-Ghost', product_value: 'SK-Ghost', product_name: 'Ghost', uom: 'Unit', qty: 0, unit_cost: null, value: null, no_history: true };
  const COSTED_GHOST = { ...GHOST, product_id: 'p-Priced', product_value: 'SK-Priced', product_name: 'Priced', unit_cost: 2.5, value: 0, unit_cost_ref: 2, value_ref: 0 };
  const numberAndText = (row) => [...row.matchAll(/<td data-cell-type="(\w+)"[^>]*>([^<]*)<\/td>/g)].map((m) => [m[1], m[2]]);

  it('no-history product with a cost: CSV and Excel carry the cost at each date, value 0, variation 0 and an empty "Var. % valor"', () => {
    const { data } = metaFor({ measure: 'both', thenBy: 'none' }, [...ROWS, COSTED_GHOST]);
    assert.equal(csvLine(csvOf(data), 'Priced'), ';SK-Priced;Priced;Unit;0,00;0,00;0,00;2,50;2,00;0,00;0,00;0,00;');
    assert.deepEqual(numberAndText(xlsxRow(xlsxOf(data), 'Priced')),
      [...['0', '0', '0', '2.5', '2', '0', '0', '0'].map((v) => ['number', v]), ['string', '']]);
    const plain = metaFor({ measure: 'both', thenBy: 'none', compareDate: '' }, [...ROWS, COSTED_GHOST]).data;
    assert.equal(csvLine(csvOf(plain), 'Priced'), ';SK-Priced;Priced;0,00;Unit;2,50;0,00');
  });

  it('no-history product without a cost, with a comparison: CSV and Excel carry quantities 0 and leave warehouse, cost, value and variation empty', () => {
    const { data } = metaFor({ measure: 'both', thenBy: 'none' }, [...ROWS, GHOST]);
    // warehouse | code | product | unit | qty, qty ref, qty var | cost, cost ref | value, value ref, value var, var %
    assert.equal(csvLine(csvOf(data), 'Ghost'), ';SK-Ghost;Ghost;Unit;0,00;0,00;0,00;;;;;;');
    assert.deepEqual(numberAndText(xlsxRow(xlsxOf(data), 'Ghost')), [['number', '0'], ['number', '0'], ['number', '0'], ...Array(6).fill(['string', ''])]);
    assert.match(xlsxRow(xlsxOf(data), 'Ghost'), /<td><\/td>\s*<td>SK-Ghost<\/td>/); // empty warehouse
  });

  it('no-history product without a cost, without a comparison: quantity 0, empty cost and value', () => {
    const { data } = metaFor({ measure: 'both', thenBy: 'none', compareDate: '' }, [...ROWS, GHOST]);
    assert.equal(csvLine(csvOf(data), 'Ghost'), ';SK-Ghost;Ghost;0,00;Unit;;');
  });

  // The PDF: a Warehouse column right after the concept unless a grouping level is the warehouse; names are bold.
  for (const [groupBy, thenBy, shown] of [['none', 'none', true], ['category', 'none', true], ['product', 'none', true], ['warehouse', 'none', false], ['category', 'warehouse', false]]) {
    for (const compareDate of ['', '2026-10-31']) {
      it(`PDF, groupBy ${groupBy}/${thenBy}, ${compareDate ? 'with' : 'without'} a comparison: ${shown ? 'has' : 'has no'} the Warehouse column`, () => {
        const html = compile('inventory-stock-report/template-groups.hbs')(metaFor({ groupBy, thenBy, compareDate, measure: 'both' }, [...ROWS, GHOST]).data);
        const header = compareDate ? /<th rowspan="2">Concepto<\/th>\s*<th rowspan="2">Almacén<\/th>/ : /<th>Concepto<\/th>\s*<th>Almacén<\/th>/;
        if (shown) assert.match(html, header); else assert.doesNotMatch(html, />Almacén<\/th>/);
        assert.match(html, /<span class="row-name">Cheese<\/span>/);
        const ghost = html.split('Ghost</span>')[1].split('</tr>')[0];
        if (shown && groupBy !== 'product') assert.match(ghost, /no-history">[^<]*<\/span><\/td>\s*<td>—<\/td>/); // no history: no warehouse to name
        const water = html.split('Water</span>')[1].split('</tr>')[0];
        if (shown && groupBy !== 'product') assert.match(water, /<\/td>\s*<td>(Alpha|Beta)<\/td>/);
      });
    }
  }

  it('the export labels of the old grouped layout are gone from the contract', () => {
    for (const key of ['hdrGroup', 'hdrDepth', 'hdrType', 'hdrName', 'groupsTypeGroup', 'groupsTypeProduct']) assert.equal(contract.labels[key], undefined, key);
    for (const key of ['hdrWarehouse', 'hdrCategory', 'hdrCode', 'hdrProduct', 'groupsAvgCostRef']) assert.ok(contract.labels[key], key);
  });

  // CP-26: 3.723 units + 2,5 kg must never print as 3.725,5; every format reads the node's `uom` core computed.
  it('units of measure are never summed: the PDF prints "—" for a mixed group, the flat CSV and Excel keep each product in its own unit', () => {
    const mixed = [
      leaf('Alpha', 'Food', 'Bread', { uom: 'Unit', qty: 3723, value: 3723, unit_cost: 1, qty_ref: 1, value_ref: 1 }),
      leaf('Alpha', 'Food', 'Cheese', { uom: 'Kg', qty: 2.5, value: 25, unit_cost: 10, qty_ref: 1, value_ref: 10 }),
      leaf('Beta', 'Drinks', 'Water', { uom: 'Unit', qty: 10, value: 10, unit_cost: 1, qty_ref: 1, value_ref: 1 }),
    ];
    for (const compareDate of ['2026-10-31', '']) {
      for (const measure of ['both', 'units', 'value']) {
        const { data } = metaFor({ measure, compareDate, thenBy: 'none' }, mixed);
        const html = compile('inventory-stock-report/template-groups.hbs')(data);
        const csv = csvOf(data);
        const xlsx = xlsxOf(data);
        const tag = `${measure}/${compareDate || 'no compare'}`;
        assert.doesNotMatch(html + csv.join('\n') + xlsx, /3\.725|3725|3\.735|3735|NaN|undefined/, tag); // no sum of units and kg, in any format
        assert.match(html, /<div class="kpi-label">Valor del stock<\/div>/, tag);
        assert.doesNotMatch(html, /kpi-label">Unidades</, tag); // no units card
        assert.equal(csv.length, 1 + 3, tag); // no group line that could carry a mixed sum
        if (measure === 'value') {
          assert.doesNotMatch(csv[0], /Cantidad|Unidad/, tag);
          continue;
        }
        assert.match(html, /title="Unidades de medida distintas">—<\/td>/, tag);
        assert.match(csv[0], /Cantidad|Unidades \(/, tag);
        assert.match(csv[0], /;Unidad(;|$)/, tag);
        assert.match(csvLine(csv, 'Bread'), /3723,00/, tag);
        assert.match(csvLine(csv, 'Bread'), /;Unit(;|$)/, tag);
        assert.match(csvLine(csv, 'Cheese'), /2,50/, tag);
        assert.match(csvLine(csv, 'Cheese'), /;Kg(;|$)/, tag);
        assert.match(xlsx, /<th style="width: 70px; min-width: 70px">Unidad<\/th>/, tag);
        assert.ok(xlsxRow(xlsx, 'Cheese').includes('<td>Kg</td>'), tag);
      }
    }
  });

  // QA 2026-12-04, CP-34: the PDF keeps the cents and "—" for no change; the CSV / Excel print "Var. % valor" as a plain number with
  // ONE decimal (0.0 for no change, a real change signed, empty when the compared value is 0).
  const PCT_ROWS = [
    leaf('Alpha', 'Food', 'Same', { qty: 10, value: 37.5, unit_cost: 3.75, qty_ref: 10, value_ref: 37.5 }),
    leaf('Alpha', 'Food', 'Less', { qty: 5, value: 50, unit_cost: 10, qty_ref: 10, value_ref: 100 }),
    leaf('Alpha', 'Food', 'Fresh', { qty: 1, value: 5, unit_cost: 5, qty_ref: 0, value_ref: 0 }),
  ];
  it('the PDF headline card keeps the cents and a zero change has no % there, while a real change keeps its %', () => {
    const { data } = metaFor({ measure: 'value', thenBy: 'none' }, PCT_ROWS.slice(0, 2));
    const html = compile('inventory-stock-report/template-groups.hbs')(data);
    assert.match(html, /<div class="kpi-value">87,50 €<\/div>/); // 37,5 + 50: two decimals, not "88 €"
    const tr = (name) => html.split(`${name}</span>`)[1].split('</tr>')[0];
    assert.doesNotMatch(tr('Same'), /0,00 %/);
    assert.match(tr('Same'), /var-zero">—<\/td><td class="cell-amount">—<\/td>/);
    assert.match(tr('Less'), /-50,00 %/);
  });

  const PCT_CASES = [ // [row, csv Var. % valor (es_ES), Excel cell type, Excel text]
    ['Same', '0,0', 'number', '0.0'],
    ['Less', '-50,0', 'number', '-50.0'],
    ['Fresh', '', 'string', ''], // nothing to compare against: empty, not 0.0
  ];
  for (const [name, csvPct, cellType, text] of PCT_CASES) {
    it(`Var. % valor of ${name}: CSV "${csvPct}", Excel ${cellType} "${text}"`, () => {
      const { data } = metaFor({ measure: 'value', thenBy: 'none' }, PCT_ROWS);
      assert.equal(csvLine(csvOf(data), name).split(';').pop(), csvPct);
      const cells = [...xlsxRow(xlsxOf(data), name).matchAll(/<td data-cell-type="(\w+)" data-cell-format-str="0\.0">([^<]*)<\/td>/g)];
      assert.deepEqual(cells.map((m) => [m[1], m[2]]), [[cellType, text]]);
    });
  }

  // ETP-6719: the CSV is always ';' with a decimal comma, whatever the render locale (Excel opens it in one click).
  it('an English render still uses ";" and "," in the CSV: whole line, signed one-decimal percentage', () => {
    const { data } = metaFor({ measure: 'value', thenBy: 'none' }, PCT_ROWS, 'en_US');
    assert.equal(csvLine(csvOf(data), 'Less'), 'Alpha;SK-Less;Less;50,00;100,00;-50,00;-50,0');
    assert.equal(csvLine(csvOf(data), 'Same'), 'Alpha;SK-Same;Same;37,50;37,50;0,00;0,0');
  });

  it('the movements and document drill templates render their rows', () => {
    const labels = { movement_date: 'Fecha', doc_type_name: 'Tipo', document_no: 'Documento', bpartner_name: 'Tercero', warehouse_name: 'Almacén', qty_in: 'Entrada', qty_out: 'Salida', running_qty: 'Saldo', unit_cost: 'Coste', document_date: 'Fecha', product_value: 'Referencia', product_name: 'Producto', qty: 'Cantidad' };
    for (const artifact of ['inventory-stock-movements', 'inventory-stock-document']) {
      const rows = JSON.parse(read(`${artifact}/mock-data.json`));
      const html = compile(`${artifact}/template.hbs`)({ css: '', meta: { title: 'T', filters: [], labels }, rows });
      assert.doesNotMatch(html, /NaN|undefined/);
      assert.ok((html.match(/<tr>/g) || []).length >= rows.length + 1, artifact);
    }
  });

  it('every helper a Stock template calls is registered by core', () => {
    const hb = Handlebars.create();
    const registered = new Set(Object.keys(registerReportHelpers(hb, '')));
    assert.ok(registered.has('fixed1')); // the CSV / Excel Var. % valor
    const builtins = new Set(['if', 'unless', 'each', 'with', 'lookup', 'else', 'log']);
    for (const rel of ['inventory-stock-report/template-groups.hbs', 'inventory-stock-report/template-groups-csv.hbs', 'inventory-stock-report/template-groups-excel.hbs', 'inventory-stock-movements/template.hbs', 'inventory-stock-document/template.hbs']) {
      const src = read(rel).replace(/\{\{!--[\s\S]*?--\}\}/g, '');
      const calls = new Set();
      for (const m of src.matchAll(/\(\s*([A-Za-z_]\w*)(?=[\s)])/g)) calls.add(m[1]);
      for (const m of src.matchAll(/\{\{\{?\s*([A-Za-z_]\w*)\s+[^}]/g)) calls.add(m[1]);
      for (const name of calls) assert.ok(registered.has(name) || builtins.has(name), `${rel} calls ${name}, which core does not register`);
    }
  });
});

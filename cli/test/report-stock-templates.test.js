// @covers cli/src/report-html-helpers.js
// @covers cli/src/report-groups.js
/**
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

function metaFor(over = {}, input = ROWS) {
  const p = { ...params, ...over };
  // No compared date, no compared columns: the leaves then carry no reference either (the build infers a comparison from them).
  const leaves = p.compareDate ? input : input.map(({ qty_ref, unit_cost_ref, value_ref, ...rest }) => rest);
  const { rows, meta } = buildRenderGroupsTree(leaves, p, contract, 'es_ES');
  return { rows, data: { css: '', meta: { title: 'Stock', filters: [], params: p, locale: 'es_ES', labels: buildContractLabels(contract, 'es_ES'), isInteractive: false, ...meta }, rows } };
}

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
  it('a product with no stock prints its cost in the PDF, CSV and Excel; one with no cost prints "—" / an empty cell; groups stay blank', () => {
    const zero = [
      leaf('Alpha', 'Food', 'Cheese', { qty: 0, value: 0, unit_cost: 2.5 }),
      leaf('Alpha', 'Food', 'Salt', { qty: 0, value: null, unit_cost: null }),
      leaf('Alpha', 'Food', 'Bread', { qty: 4, value: 8, unit_cost: 2 }),
    ];
    const { data } = metaFor({ compareDate: '', measure: 'both', thenBy: 'none' }, zero);
    const html = compile('inventory-stock-report/template-groups.hbs')(data);
    const row = (name) => html.split(`${name}</td>`)[1].split('</tr>')[0];
    assert.match(row('Cheese'), /<td class="cell-amount">2,50<\/td>\s*<td class="cell-amount">0,00<\/td>/);
    assert.match(row('Salt'), /<td class="cell-amount">—<\/td>\s*<td class="cell-amount">0,00<\/td>/); // no stock is worth nothing, cost or not
    assert.match(row('Alpha'), /<td class="cell-amount"><\/td>/); // the group row: no cost
    const csv = compile('inventory-stock-report/template-groups-csv.hbs')(data).split('\n');
    assert.match(csv.find((l) => l.includes(',Cheese,')), /,0\.00,Unit,2\.50,0\.00$/);
    assert.match(csv.find((l) => l.includes(',Salt,')), /,0\.00,Unit,,0\.00$/);
    assert.match(csv.find((l) => l.startsWith('Alpha,0,Grupo')), /,Unit,,\d+\.00$/);
    const xlsx = compile('inventory-stock-report/template-groups-excel.hbs')(data);
    assert.match(xlsx, /<td>Unit<\/td><td data-cell-type="number">2\.5<\/td><td data-cell-type="number">0<\/td>/);
    assert.match(xlsx, /<td>Unit<\/td><td data-cell-type="string"><\/td><td data-cell-type="number">0<\/td>/);
  });

  it('the CSV and Excel groups templates render with a comparison, per measure', () => {
    for (const measure of ['both', 'units', 'value']) {
      const { data } = metaFor({ measure });
      const csv = compile('inventory-stock-report/template-groups-csv.hbs')(data);
      assert.match(csv.split('\n')[0], /^Grupo,Profundidad,Tipo,Código,Nombre,/);
      assert.ok(csv.trim().split('\n').length >= 3);
      const xlsx = compile('inventory-stock-report/template-groups-excel.hbs')(data);
      assert.match(xlsx, /<th>Grupo<\/th>/);
      assert.doesNotMatch(xlsx, /NaN/);
    }
  });

  // CP-26: 3.723 units + 2,5 kg must never print as 3.725,5; every format reads the node's `uom` core computed.
  it('a group that mixes units of measure prints "—" / nothing for its quantity in the PDF, CSV and Excel, and its value still sums', () => {
    const mixed = [
      leaf('Alpha', 'Food', 'Bread', { uom: 'Unit', qty: 3723, value: 3723, unit_cost: 1, qty_ref: 1, value_ref: 1 }),
      leaf('Alpha', 'Food', 'Cheese', { uom: 'Kg', qty: 2.5, value: 25, unit_cost: 10, qty_ref: 1, value_ref: 10 }),
      leaf('Beta', 'Drinks', 'Water', { uom: 'Unit', qty: 10, value: 10, unit_cost: 1, qty_ref: 1, value_ref: 1 }),
    ];
    for (const compareDate of ['2026-10-31', '']) {
      for (const measure of ['both', 'units', 'value']) {
        const { data } = metaFor({ measure, compareDate, thenBy: 'none' }, mixed);
        const html = compile('inventory-stock-report/template-groups.hbs')(data);
        const csv = compile('inventory-stock-report/template-groups-csv.hbs')(data);
        const xlsx = compile('inventory-stock-report/template-groups-excel.hbs')(data);
        const tag = `${measure}/${compareDate || 'no compare'}`;
        assert.doesNotMatch(html + csv + xlsx, /3\.725|3725|3\.735|3735|NaN|undefined/, tag); // no sum of units and kg, in any format
        assert.match(html, /<div class="kpi-label">Valor del stock<\/div>/, tag);
        assert.doesNotMatch(html, /kpi-label">Unidades</, tag); // no units card
        if (measure === 'value') {
          assert.doesNotMatch(csv.split('\n')[0], /Cantidad|Unidad/, tag);
          continue;
        }
        assert.match(csv.split('\n')[0], /Cantidad|Unidades \(/, tag);
        assert.match(csv.split('\n')[0], /,Unidad(,|$)/, tag);
        const alpha = csv.split('\n').find((l) => l.startsWith('Alpha,0,Grupo'));
        assert.ok(alpha, tag);
        // Core's node for Almacén Alpha mixes Unit and Kg: empty quantity and unit; the sibling product rows keep theirs.
        assert.match(csv, /Bread,3723\.00,(?:[-\d.]*,)*Unit/, tag);
        assert.match(csv, /Cheese,2\.50,(?:[-\d.]*,)*Kg/, tag);
        if (measure === 'both') assert.match(alpha, /,,,3748\.00/, tag);
        assert.match(html, /title="Unidades de medida distintas">—<\/td>/, tag);
        assert.match(xlsx, /<th>Unidad<\/th>/, tag);
      }
    }
  });

  // QA 2026-12-04: the headline value keeps its decimals, and a zero change is "—" in Var. % as in Var. (non-zero cases unchanged).
  it('the PDF headline card keeps the cents and a zero change has no % in any format, while a real change keeps its %', () => {
    const rows = [
      leaf('Alpha', 'Food', 'Same', { qty: 10, value: 37.5, unit_cost: 3.75, qty_ref: 10, value_ref: 37.5 }),
      leaf('Alpha', 'Food', 'Less', { qty: 5, value: 50, unit_cost: 10, qty_ref: 10, value_ref: 100 }),
    ];
    for (const measure of ['units', 'value']) {
      const { data } = metaFor({ measure, thenBy: 'none' }, rows);
      const html = compile('inventory-stock-report/template-groups.hbs')(data);
      assert.match(html, /<div class="kpi-value">87,50 €<\/div>/); // 37,5 + 50: two decimals, not "88 €"
      const tr = (name) => html.split(`${name}</td>`)[1].split('</tr>')[0];
      assert.doesNotMatch(tr('Same'), /0,00 %/, measure);
      assert.match(tr('Same'), /var-zero">—<\/td><td class="cell-amount">—<\/td>/, measure);
      assert.match(tr('Less'), /-50,00 %/, measure); // a real change keeps its signed %
      const csv = compile('inventory-stock-report/template-groups-csv.hbs')(data).split('\n');
      assert.doesNotMatch(csv.find((l) => l.includes(',Same,')), /,0$/, measure); // no "0" % for no change
      assert.match(csv.find((l) => l.includes(',Less,')), /-50(,|$)/, measure);
      const xlsx = compile('inventory-stock-report/template-groups-excel.hbs')(data);
      assert.match(xlsx, /<td data-cell-type="string"><\/td>/, measure);
    }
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

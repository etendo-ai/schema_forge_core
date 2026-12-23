/**
 * @covers cli/src/report-groups.js
 *
 * ETP-6417 — the grouped-listing tree of the Stock report (`tree: 'groups'`): one row per
 * warehouse x product comes in, the tree of the chosen grouping goes out.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  buildGroupedTree, buildRenderGroupsTree, buildGroupsQueryAnswer, groupsOptions, groupsTemplateFile, renderVariation, resolveGroupLevels,
  NO_HISTORY_GROUP_ID,
} from '../src/report-groups.js';

const leaf = (warehouse, category, product, extra = {}) => ({
  warehouse_id: `w-${warehouse}`, warehouse_name: warehouse,
  category_id: category ? `c-${category}` : '', category_name: category || '',
  product_id: `p-${product}`, product_value: `SK-${product}`, product_name: product, uom: 'Unit',
  qty: 10, unit_cost: 2, value: 20, ...extra,
});

const ROWS = [
  leaf('Zeta', 'Drinks', 'Water', { qty: 100, unit_cost: 1, value: 100 }),
  leaf('Zeta', 'Food', 'Cheese', { qty: 5, unit_cost: 10, value: 50 }),
  leaf('Alpha', 'Drinks', 'Water', { qty: 40, unit_cost: 1, value: 40 }),
  leaf('Alpha', 'Drinks', 'Beer', { qty: 0, unit_cost: 3, value: 0 }),
];

const ids = (tree) => tree.rows.map((r) => `${r.type}:${r.name}`);

describe('resolveGroupLevels', () => {
  it('uses the contract default when the first level is absent or blank', () => {
    assert.deepEqual(resolveGroupLevels(undefined, undefined), ['warehouse']);
    assert.deepEqual(resolveGroupLevels('', undefined, 'category'), ['category']);
  });
  it('`none` means no group levels, and a second level needs a first one', () => {
    assert.deepEqual(resolveGroupLevels('none', 'category'), []);
  });
  it('drops a repeated or unknown dimension and never lets one reach further', () => {
    assert.deepEqual(resolveGroupLevels('warehouse', 'warehouse'), ['warehouse']);
    assert.deepEqual(resolveGroupLevels('warehouse', 'x; DROP TABLE'), ['warehouse']);
    assert.deepEqual(resolveGroupLevels('bogus', 'category'), []);
    assert.deepEqual(resolveGroupLevels('warehouse', 'category'), ['warehouse', 'category']);
  });
});

describe('buildGroupedTree — one level', () => {
  it('groups by warehouse in name order, items under their group, with sums', () => {
    const tree = buildGroupedTree(ROWS, { groupBy: 'warehouse' });
    assert.deepEqual(ids(tree), ['group:Alpha', 'item:Beer', 'item:Water', 'group:Zeta', 'item:Cheese', 'item:Water']);
    const [alpha, , , zeta] = tree.rows;
    assert.deepEqual([alpha.qty, alpha.value, alpha.childCount, alpha.itemCount], [40, 40, 2, 2]);
    assert.deepEqual([zeta.qty, zeta.value, zeta.childCount], [105, 150, 2]);
    assert.deepEqual(tree.rows.map((r) => r.indent), [0, 1, 1, 0, 1, 1]);
    assert.equal(tree.rows[1].parentId, alpha.node_id);
    assert.equal(alpha.parentId, null);
  });

  it('an item keeps its full row (ids, product, uom, unit cost) and a group has no unit cost', () => {
    const [, beer] = buildGroupedTree(ROWS, { groupBy: 'warehouse' }).rows;
    assert.deepEqual(
      [beer.warehouse_id, beer.category_name, beer.product_id, beer.product_value, beer.uom, beer.unit_cost],
      ['w-Alpha', 'Drinks', 'p-Beer', 'SK-Beer', 'Unit', 3],
    );
    assert.equal(buildGroupedTree(ROWS, { groupBy: 'warehouse' }).rows[0].unit_cost, undefined);
  });

  it('`none` lists the items flat, with no parent', () => {
    const tree = buildGroupedTree(ROWS, { groupBy: 'none' });
    assert.equal(tree.rows.length, 4);
    assert.ok(tree.rows.every((r) => r.type === 'item' && r.parentId === null && r.indent === 0));
    assert.equal(tree.groupBy, 'none');
  });

  it('grouping by product sums a product over its warehouses and names its items by warehouse', () => {
    const tree = buildGroupedTree(ROWS, { groupBy: 'product' });
    const water = tree.rows.find((r) => r.type === 'group' && r.name === 'Water');
    assert.deepEqual([water.qty, water.value, water.childCount, water.product_value], [140, 140, 2, 'SK-Water']);
    assert.deepEqual(tree.rows.filter((r) => r.parentId === water.node_id).map((r) => r.name), ['Alpha', 'Zeta']);
  });

  it('a blank category is its own group with an empty name', () => {
    const tree = buildGroupedTree([leaf('A', '', 'X'), leaf('A', 'Food', 'Y')], { groupBy: 'category' });
    assert.deepEqual(tree.rows.filter((r) => r.type === 'group').map((r) => r.name), ['', 'Food']);
  });
});

describe('buildGroupedTree — two levels', () => {
  it('warehouse then category nests items two deep', () => {
    const tree = buildGroupedTree(ROWS, { groupBy: 'warehouse', thenBy: 'category' });
    assert.deepEqual(ids(tree), [
      'group:Alpha', 'group:Drinks', 'item:Beer', 'item:Water',
      'group:Zeta', 'group:Drinks', 'item:Water', 'group:Food', 'item:Cheese',
    ]);
    assert.deepEqual(tree.rows.map((r) => r.indent), [0, 1, 2, 2, 0, 1, 2, 1, 2]);
    assert.equal(tree.thenBy, 'category');
  });

  it('node ids are unique even when the same category repeats under two warehouses', () => {
    const all = buildGroupedTree(ROWS, { groupBy: 'warehouse', thenBy: 'category' }).rows.map((r) => r.node_id);
    assert.equal(new Set(all).size, all.length);
  });

  it('a second level equal to the first is ignored', () => {
    assert.equal(buildGroupedTree(ROWS, { groupBy: 'warehouse', thenBy: 'warehouse' }).thenBy, 'none');
  });
});

describe('buildGroupedTree — comparison', () => {
  const COMPARED = [
    leaf('A', 'Food', 'Cheese', { qty: 0, value: 0, qty_ref: 8, value_ref: 80, unit_cost_ref: 10 }),
    leaf('A', 'Food', 'Ham', { qty: 12, value: 120, qty_ref: 10, value_ref: 90, unit_cost_ref: 9 }),
    leaf('A', 'Food', 'Nuts', { qty: 5, value: 5, qty_ref: 0, value_ref: 0, unit_cost_ref: 1 }),
  ];

  it('adds the reference, the changes and the percentage to items, groups and totals', () => {
    const tree = buildGroupedTree(COMPARED, { groupBy: 'warehouse' });
    assert.equal(tree.compare, true);
    const group = tree.rows[0];
    assert.deepEqual([group.qty, group.qty_ref, group.qtyVariation], [17, 18, -1]);
    assert.deepEqual([group.value, group.value_ref, group.valueVariation], [125, 170, -45]);
    assert.equal(group.valueVariationPct, -26.4705882352941);
    const ham = tree.rows.find((r) => r.name === 'Ham');
    assert.deepEqual([ham.qtyVariation, ham.qtyVariationPct, ham.valueVariation], [2, 20, 30]);
    assert.deepEqual([tree.totals.qty_ref, tree.totals.value_ref, tree.totals.itemCount], [18, 170, 3]);
  });

  it('a nil reference has no percentage, and sold out means stock then and none now', () => {
    const tree = buildGroupedTree(COMPARED, { groupBy: 'none' });
    const by = Object.fromEntries(tree.rows.map((r) => [r.name, r]));
    assert.equal(by.Nuts.qtyVariationPct, null);
    assert.equal(by.Nuts.soldOut, false);
    assert.equal(by.Cheese.soldOut, true);
    assert.equal(by.Ham.soldOut, false);
    assert.equal(tree.kpis.soldOutCount, 1);
  });

  it('a negative reference still reads its change against the absolute value', () => {
    const [row] = buildGroupedTree([leaf('A', 'F', 'X', { qty: 5, value: 5, qty_ref: -10, value_ref: -10 })], { groupBy: 'none' }).rows;
    assert.deepEqual([row.qtyVariation, row.qtyVariationPct], [15, 150]);
  });

  it('without a comparison every reference and change is null and nothing is sold out', () => {
    const tree = buildGroupedTree(ROWS, { groupBy: 'warehouse' });
    assert.equal(tree.compare, false);
    for (const r of tree.rows) {
      assert.deepEqual([r.qty_ref, r.value_ref, r.qtyVariation, r.valueVariationPct, r.soldOut], [null, null, null, null, false]);
    }
    assert.equal(tree.kpis.soldOutCount, null);
  });

  it('a missing value on either side is never invented: the reference quantity reads 0, the value and its variation stay null', () => {
    const rows = [
      leaf('A', 'F', 'New', { qty: 4, unit_cost: 5, value: 20, qty_ref: null, unit_cost_ref: null, value_ref: null }),
      leaf('A', 'F', 'Gone', { qty: 0, unit_cost: null, value: null, qty_ref: 3, unit_cost_ref: 2, value_ref: 6 }),
      leaf('A', 'F', 'NoCostThen', { qty: 1, unit_cost: 5, value: 5, qty_ref: 2, unit_cost_ref: null, value_ref: null }),
    ];
    const tree = buildGroupedTree(rows, { groupBy: 'none', compare: true });
    const by = Object.fromEntries(tree.rows.map((r) => [r.name, r]));
    // No history at the compared date and no value there: a variation against a null base is null.
    assert.deepEqual([by.New.qty_ref, by.New.value_ref, by.New.valueVariation, by.New.valueVariationPct], [0, null, null, null]);
    // Qty 0 with no cost now: no value, so no variation either (it used to read 0 and -6).
    assert.deepEqual([by.Gone.value, by.Gone.valueVariation], [null, null]);
    assert.deepEqual([by.NoCostThen.value_ref, by.NoCostThen.valueVariation], [null, null]);
    assert.equal(tree.totals.value_ref, 6);
    assert.deepEqual([tree.kpis.stockValueRef, tree.kpis.unitsRef], [6, 5]);
    assert.deepEqual([tree.kpis.productsWithStock, tree.kpis.productsWithStockRef], [2, 2]);
  });

  it('with no comparison productsWithStockRef and productsWithoutStockRef are null', () => {
    const { kpis } = buildGroupedTree(ROWS, { groupBy: 'warehouse' });
    assert.equal(kpis.productsWithStockRef, null);
    assert.equal(kpis.productsWithoutStockRef, null);
  });

  it('productsWithoutStockRef is the products of the scope (the "of N" universe) minus productsWithStockRef', () => {
    const rows = [
      leaf('A', 'F', 'Had', { qty: 0, value: 0, qty_ref: 4, value_ref: 8 }),
      leaf('A', 'F', 'Has', { qty: 3, value: 6, qty_ref: 0, value_ref: 0 }),
      leaf('A', 'F', 'Neither', { qty: 0, value: 0, qty_ref: 0, value_ref: 0, in_report: false }),
      leaf('A', 'F', 'NegativeThen', { qty: 1, value: 2, qty_ref: -2, value_ref: -4 }),
    ];
    const { kpis } = buildGroupedTree(rows, { groupBy: 'warehouse', compare: true });
    assert.deepEqual([kpis.productCount, kpis.productsWithStockRef, kpis.productsWithoutStockRef], [4, 2, 2]);
    assert.equal(kpis.productsWithoutStockRef, kpis.productCount - kpis.productsWithStockRef);
  });

  it('`compare: true` with rows that carry no reference reads them as zero, not as no comparison', () => {
    const tree = buildGroupedTree(ROWS, { groupBy: 'none', compare: true });
    assert.equal(tree.compare, true);
    assert.deepEqual([tree.rows[0].qty_ref, tree.rows[0].qtyVariation], [0, tree.rows[0].qty]);
  });
});

describe('buildGroupedTree — cost, totals and KPIs', () => {
  it('a product with no cost has no value, and a group is empty of value only when none of its items has one', () => {
    const rows = [leaf('A', 'F', 'NoCost', { unit_cost: null, value: null }), leaf('B', 'F', 'Costed'), leaf('B', 'F', 'NoCost2', { unit_cost: null, value: null })];
    const tree = buildGroupedTree(rows, { groupBy: 'warehouse' });
    const a = tree.rows.find((r) => r.type === 'group' && r.name === 'A');
    const b = tree.rows.find((r) => r.type === 'group' && r.name === 'B');
    assert.equal(a.value, null);
    assert.equal(b.value, 20);
    assert.equal(tree.totals.value, 20);
  });

  // The value rule (ETP-6711): a leaf's value is the SQL's, null unless the row has both a quantity and a cost.
  for (const [label, extra, expected] of [
    ['qty 0 with a cost is 0', { qty: 0, unit_cost: 3, value: 0 }, 0],
    ['qty 0 with no cost is null', { qty: 0, unit_cost: null, value: null }, null],
    ['qty N with no cost is null', { qty: 7, unit_cost: null, value: null }, null],
    ['no quantity at all is null even if the row carries a value', { qty: null, unit_cost: 3, value: 0 }, null],
    ['qty N with a cost is the SQL value', { qty: 7, unit_cost: 3, value: 21 }, 21],
  ]) {
    it(`value rule: ${label}`, () => {
      const [item] = buildGroupedTree([leaf('A', 'F', 'X', extra)], { groupBy: 'none' }).rows;
      assert.equal(item.value, expected);
    });
  }

  it('value rule on the reference: qty_ref 0 with a cost is 0, with no cost null, and the variation against a null base is null', () => {
    const rows = [
      leaf('A', 'F', 'Costed', { qty: 2, value: 4, qty_ref: 0, value_ref: 0 }),
      leaf('A', 'F', 'NoCost', { qty: 2, value: 4, qty_ref: 0, value_ref: null }),
    ];
    const by = Object.fromEntries(buildGroupedTree(rows, { groupBy: 'none', compare: true }).rows.map((r) => [r.name, r]));
    assert.deepEqual([by.Costed.value_ref, by.Costed.valueVariation], [0, 4]);
    assert.deepEqual([by.NoCost.value_ref, by.NoCost.valueVariation, by.NoCost.valueVariationPct], [null, null, null]);
  });

  it('sums are free of float noise', () => {
    const rows = [leaf('A', 'F', 'X', { qty: 0.1, value: 0.1 }), leaf('A', 'F', 'Y', { qty: 0.2, value: 0.2 })];
    assert.equal(buildGroupedTree(rows, { groupBy: 'warehouse' }).rows[0].qty, 0.3);
  });

  it('KPIs count a product once however many warehouses hold it', () => {
    const { kpis } = buildGroupedTree(ROWS, { groupBy: 'warehouse' });
    // Water (140), Cheese (5), Beer (0) -> 3 products, 2 with stock.
    assert.deepEqual(
      [kpis.productCount, kpis.productsWithStock, kpis.productsWithoutStock, kpis.units, kpis.stockValue],
      [3, 2, 1, 145, 190],
    );
  });

  it('a leaf flagged out of the report (in_report false) leaves the tree and the totals but still counts as a product of the scope', () => {
    const rows = [...ROWS, leaf('Alpha', 'Food', 'Bread', { qty: 0, unit_cost: null, value: null, in_report: false, currency: 'EUR' }), leaf('Zeta', 'Food', 'Cheese', { in_report: true })];
    const tree = buildGroupedTree(rows, { groupBy: 'warehouse' });
    assert.ok(!tree.rows.some((r) => r.name === 'Bread'));
    // Beer (0, in the report because the flag is absent), Bread (0, out): both are products without stock; 4 in the scope.
    assert.deepEqual([tree.kpis.productCount, tree.kpis.productsWithStock, tree.kpis.productsWithoutStock], [4, 2, 2]);
    assert.equal(tree.kpis.currency, 'EUR');
    assert.equal(tree.totals.itemCount, ROWS.length + 1);
  });

  it('every grouping lists one item per warehouse x product, each with its own warehouse, and no flag asks to append it to the name', () => {
    for (const opts of [{ groupBy: 'none' }, { groupBy: 'category' }, { groupBy: 'warehouse' }, { groupBy: 'product' }, { groupBy: 'category', thenBy: 'warehouse' }]) {
      const items = buildGroupedTree(ROWS, opts).rows.filter((r) => r.type === 'item');
      assert.equal(items.length, 4, JSON.stringify(opts));
      assert.ok(items.every((r) => r.warehouse_name !== '' && !('showWarehouse' in r)), JSON.stringify(opts));
    }
  });

  it('grouped by category alone, a product held in two warehouses is two items (no merge), sorted by product then warehouse', () => {
    const tree = buildGroupedTree(ROWS, { groupBy: 'category' });
    const drinks = tree.rows.find((r) => r.type === 'group' && r.name === 'Drinks');
    assert.equal(drinks.childCount, 3); // Beer (Alpha), Water (Alpha), Water (Zeta)
    assert.deepEqual([drinks.qty, drinks.value], [140, 140]);
    assert.deepEqual(
      tree.rows.filter((r) => r.parentId === drinks.node_id).map((r) => [r.product_name, r.warehouse_name, r.qty, r.unit_cost]),
      [['Beer', 'Alpha', 0, 3], ['Water', 'Alpha', 40, 1], ['Water', 'Zeta', 100, 1]],
    );
  });

  it('items of one product sort by warehouse in `none` too, whichever order the rows arrive in', () => {
    const rows = [leaf('Zeta', 'F', 'Water'), leaf('Alpha', 'F', 'Water'), leaf('Mid', 'F', 'Apple')];
    const names = buildGroupedTree(rows, { groupBy: 'none' }).rows.map((r) => `${r.product_name}/${r.warehouse_name}`);
    assert.deepEqual(names, ['Apple/Mid', 'Water/Alpha', 'Water/Zeta']);
  });

  it('a group over unmerged items sums their comparison: reference, variation and sold-out stay per item', () => {
    const rows = [leaf('A', 'F', 'X', { qty: 0, value: 0, qty_ref: 3, value_ref: 6 }), leaf('B', 'F', 'X', { qty: 0, value: 0, qty_ref: 2, value_ref: 4 })];
    const tree = buildGroupedTree(rows, { groupBy: 'category', compare: true });
    const items = tree.rows.filter((r) => r.type === 'item');
    assert.deepEqual(items.map((r) => [r.qty_ref, r.value_ref, r.qtyVariation, r.soldOut]), [[3, 6, -3, true], [2, 4, -2, true]]);
    const group = tree.rows.find((r) => r.type === 'group');
    assert.deepEqual([group.qty_ref, group.value_ref, group.qtyVariation], [5, 10, -5]);
  });

  it('a negative stock is stock: "sin stock" is exactly zero, "con stock" is anything else (the table lists the negative ones)', () => {
    const rows = [leaf('A', 'F', 'Neg', { qty: -3, value: -6, qty_ref: -1, value_ref: -2 }), leaf('A', 'F', 'Zero', { qty: 0, value: 0, qty_ref: 0, value_ref: 0, in_report: false }), leaf('A', 'F', 'Pos')];
    const { kpis } = buildGroupedTree(rows, { groupBy: 'warehouse', compare: true });
    assert.deepEqual([kpis.productCount, kpis.productsWithStock, kpis.productsWithoutStock, kpis.productsWithStockRef], [3, 2, 1, 1]);
  });

  it('"Agotado" is exactly zero now after stock at the compared date: compared stock above zero and exactly zero now: 30 to 0 is, 30 to -10 is not, -4 to 0 is not', () => {
    const rows = [
      leaf('A', 'F', 'Gone', { qty: 0, value: 0, qty_ref: 30, value_ref: 60 }),
      leaf('A', 'F', 'Negative', { qty: -10, value: -20, qty_ref: 30, value_ref: 60 }),
      leaf('A', 'F', 'Still', { qty: 5, value: 10, qty_ref: 30, value_ref: 60 }),
      leaf('A', 'F', 'NeverHad', { qty: 0, value: 0, qty_ref: 0, value_ref: 0 }),
      leaf('A', 'F', 'WasNegative', { qty: 0, value: 0, qty_ref: -4, value_ref: -8 }),
    ];
    const tree = buildGroupedTree(rows, { groupBy: 'none', compare: true });
    const sold = Object.fromEntries(tree.rows.filter((r) => r.type === 'item').map((r) => [r.product_name, r.soldOut]));
    assert.deepEqual(sold, { Gone: true, Negative: false, Still: false, NeverHad: false, WasNegative: false }); // a negative compared stock going to 0 is not "agotado" either
    assert.equal(tree.kpis.soldOutCount, 1);
    assert.equal(buildGroupedTree(rows, { groupBy: 'none', compare: false }).rows.some((r) => r.soldOut), false); // no comparison, no "agotado"
  });

  it('an empty answer is an empty tree with zero totals, not an error', () => {
    for (const input of [[], null, undefined]) {
      const tree = buildGroupedTree(input, { groupBy: 'warehouse' });
      assert.deepEqual(tree.rows, []);
      assert.deepEqual([tree.totals.qty, tree.totals.value, tree.kpis.productCount], [0, null, 0]);
    }
  });
});

describe('buildGroupedTree — unit of measure', () => {
  // 3.723 units + 2,5 kg: the quantities of different units cannot be added up (ETP-6417 QA, CP-26).
  const MIXED = [
    leaf('A', 'Food', 'Bread', { uom: 'Unit', qty: 3723, unit_cost: 1, value: 3723 }),
    leaf('A', 'Food', 'Cheese', { uom: 'Kg', qty: 2.5, unit_cost: 10, value: 25 }),
    leaf('B', 'Drinks', 'Water', { uom: 'Unit', qty: 10, unit_cost: 1, value: 10 }),
    leaf('B', 'Drinks', 'Beer', { uom: 'Unit', qty: 5, unit_cost: 2, value: 10 }),
  ];
  const group = (tree, name) => tree.rows.find((r) => r.type === 'group' && r.name === name);

  it('a group whose items share one unit carries it, and its quantity stays the sum', () => {
    const b = group(buildGroupedTree(MIXED, { groupBy: 'warehouse' }), 'B');
    assert.deepEqual([b.uom, b.qty, b.value], ['Unit', 15, 20]);
  });

  it('a group that mixes units has uom null (its quantity is not readable) but its value still sums', () => {
    const a = group(buildGroupedTree(MIXED, { groupBy: 'warehouse' }), 'A');
    assert.deepEqual([a.uom, a.value], [null, 3748]);
  });

  it('the totals carry the unit the whole answer shares, or null when it mixes several', () => {
    assert.equal(buildGroupedTree(MIXED, { groupBy: 'warehouse' }).totals.uom, null);
    assert.equal(buildGroupedTree(MIXED, { groupBy: 'warehouse' }).totals.value, 3768);
    assert.equal(buildGroupedTree(MIXED.filter((r) => r.uom === 'Unit'), { groupBy: 'warehouse' }).totals.uom, 'Unit');
  });

  it('is judged at every level: a nested group may share a unit its parent does not', () => {
    const tree = buildGroupedTree(MIXED, { groupBy: 'warehouse', thenBy: 'category' });
    assert.deepEqual(['A', 'Food', 'Drinks'].map((n) => group(tree, n).uom), [null, null, 'Unit']);
    assert.equal(buildGroupedTree(MIXED, { groupBy: 'category', thenBy: 'warehouse' }).rows.find((r) => r.type === 'group' && r.name === 'Drinks').uom, 'Unit');
  });

  it('every item carries its own unit, and a missing one is "" (a unit of its own: "" and "Unit" mix)', () => {
    const items = buildGroupedTree(MIXED, { groupBy: 'none' }).rows.filter((r) => r.type === 'item');
    assert.deepEqual(items.map((r) => r.uom).sort(), ['Kg', 'Unit', 'Unit', 'Unit']);
    const noUom = [leaf('A', 'F', 'X', { uom: undefined }), leaf('A', 'F', 'Y', { uom: null })];
    assert.equal(buildGroupedTree(noUom, { groupBy: 'warehouse' }).totals.uom, '');
    assert.equal(buildGroupedTree([...noUom, leaf('A', 'F', 'Z')], { groupBy: 'warehouse' }).totals.uom, null);
  });

  it('a zero-stock item keeps its unit and a zero quantity', () => {
    const item = buildGroupedTree([leaf('A', 'F', 'Empty', { uom: 'Kg', qty: 0, value: 0 })], { groupBy: 'none' }).rows[0];
    assert.deepEqual([item.uom, item.qty], ['Kg', 0]);
  });

  it('leaves flagged out of the report do not decide whether a group mixes units', () => {
    const rows = [leaf('A', 'F', 'In'), leaf('A', 'F', 'Out', { uom: 'Kg', qty: 0, value: 0, in_report: false })];
    assert.equal(buildGroupedTree(rows, { groupBy: 'warehouse' }).totals.uom, 'Unit');
  });

  it('an empty answer has no unit to mix: ""', () => {
    assert.equal(buildGroupedTree([], { groupBy: 'warehouse' }).totals.uom, '');
  });

  it('with a comparison the mixed unit applies to the reference and the variation alike (the render carries it for every export)', () => {
    const rows = MIXED.map((r) => ({ ...r, qty_ref: 1, value_ref: 1 }));
    const { rows: printed, meta } = buildRenderGroupsTree(rows, { groupBy: 'warehouse', compareDate: '2026-10-31' });
    assert.equal(printed.find((r) => r.type === 'group' && r.name === 'A').uom, null);
    assert.equal(meta.groupsTotals.uom, null);
    assert.equal(meta.groupsItems.find((r) => r.product_name === 'Cheese').uom, 'Kg');
  });
});

// ETP-6711 — a stockable product that never had a stock movement: a leaf with no warehouse and qty 0; its cost and value
// follow the value rule (value 0 with a cost, null without one).
describe('buildGroupedTree — products with no stock history (ETP-6711)', () => {
  const never = (product, extra = {}) => ({
    warehouse_id: '', warehouse_name: '', category_id: 'c-Drinks', category_name: 'Drinks',
    product_id: `p-${product}`, product_value: `SK-${product}`, product_name: product, uom: 'Unit',
    qty: 0, unit_cost: null, value: null, no_history: true, ...extra,
  });
  const WITH_NEVER = [...ROWS, never('Ghost')];
  const noHistoryGroup = (tree) => tree.rows.filter((r) => r.type === 'group' && r.noHistory);

  for (const [value, expected] of [[true, true], ['t', true], ['true', true], [1, true], ['1', true], [false, false], ['f', false], [undefined, false]]) {
    it(`no_history ${JSON.stringify(value)} ${expected ? 'is' : 'is not'} a product with no history`, () => {
      const [item] = buildGroupedTree([never('X', { no_history: value, qty: 3, value: 6 })], { groupBy: 'none' }).rows;
      assert.equal(item.noHistory, expected);
    });
  }

  it('warehouse level: one synthetic group named from the contract labels, with its note, that holds the never-moved products', () => {
    const contract = { labels: { groupsNoHistory: { es_ES: 'Sin historial' }, groupsNoHistoryNote: { es_ES: 'Nunca se movieron' } } };
    const tree = buildGroupedTree(WITH_NEVER, groupsOptions(contract, { groupBy: 'warehouse' }, 'es_ES'));
    const [group] = noHistoryGroup(tree);
    assert.deepEqual([group.name, group.note, group.node_id, group.id], ['Sin historial', 'Nunca se movieron', `warehouse:${NO_HISTORY_GROUP_ID}`, NO_HISTORY_GROUP_ID]);
    assert.deepEqual(tree.rows.filter((r) => r.parentId === group.node_id).map((r) => [r.name, r.noHistory]), [['Ghost', true]]);
    assert.deepEqual([group.qty, group.value, group.itemCount], [0, null, 1]);
  });

  it('falls back to the built-in text of the language, English when the language is unknown, when the labels are missing', () => {
    const nameOf = (locale) => noHistoryGroup(buildGroupedTree(WITH_NEVER, groupsOptions({}, { groupBy: 'warehouse' }, locale)))[0];
    assert.deepEqual([nameOf('es_ES').name, nameOf('es_ES').note], ['Sin historial de stock', 'Nunca tuvieron entradas ni salidas en ningún almacén']);
    assert.deepEqual([nameOf('en_US').name, nameOf('fr_FR').name], ['No stock history', 'No stock history']);
  });

  for (const sortBy of ['name', 'qty', 'value']) {
    for (const sortDir of ['asc', 'desc']) {
      it(`is always the last group at its level (sortBy ${sortBy}, ${sortDir}), first level and second level`, () => {
        const first = buildGroupedTree(WITH_NEVER, { groupBy: 'warehouse', sortBy, sortDir }).rows.filter((r) => r.type === 'group');
        assert.equal(first.at(-1).noHistory, true);
        assert.equal(first.filter((g) => g.noHistory).length, 1);
        // Second level: one per parent. Alpha and Zeta never hold it, so only the top-level one exists here.
        const two = buildGroupedTree(WITH_NEVER, { groupBy: 'category', thenBy: 'warehouse', sortBy, sortDir }).rows;
        const drinks = two.find((r) => r.type === 'group' && r.name === 'Drinks');
        const kids = two.filter((r) => r.type === 'group' && r.parentId === drinks.node_id);
        assert.equal(kids.at(-1).noHistory, true);
        assert.equal(kids.length, 3);
      });
    }
  }

  it('second level: each parent gets its own synthetic group, node ids stay unique', () => {
    const rows = [leaf('A', 'Drinks', 'Water'), leaf('A', 'Food', 'Cheese'), never('Ghost'), never('Phantom', { category_id: 'c-Food', category_name: 'Food' })];
    const tree = buildGroupedTree(rows, { groupBy: 'category', thenBy: 'warehouse' });
    const synthetic = tree.rows.filter((r) => r.noHistory && r.type === 'group');
    assert.deepEqual(synthetic.map((g) => g.parentId).sort(), ['category:c-Drinks', 'category:c-Food']);
    assert.equal(new Set(tree.rows.map((r) => r.node_id)).size, tree.rows.length);
  });

  it('under category / product / none groupings the item stays in place with noHistory and an empty warehouse', () => {
    for (const groupBy of ['category', 'product', 'none']) {
      const tree = buildGroupedTree(WITH_NEVER, { groupBy });
      assert.equal(noHistoryGroup(tree).length, 0, groupBy);
      const ghost = tree.rows.find((r) => r.type === 'item' && r.product_name === 'Ghost');
      assert.deepEqual([ghost.noHistory, ghost.warehouse_name], [true, ''], groupBy);
    }
    const drinks = buildGroupedTree(WITH_NEVER, { groupBy: 'category' }).rows.find((r) => r.type === 'group' && r.name === 'Drinks');
    assert.equal(drinks.noHistory, undefined); // only the synthetic warehouse group is flagged
  });

  it('category-only: only the never-moved product is flagged noHistory; the real ones stay one item per warehouse', () => {
    const items = buildGroupedTree(WITH_NEVER, { groupBy: 'category' }).rows.filter((r) => r.type === 'item');
    assert.deepEqual(items.map((r) => [r.product_name, r.noHistory]).sort(), [['Beer', false], ['Cheese', false], ['Ghost', true], ['Water', false], ['Water', false]]);
  });

  it('a never-moved kg product does not turn a "Unit" group total into mixed', () => {
    const rows = [leaf('A', 'Drinks', 'Water'), never('Flour', { uom: 'Kg' })];
    const tree = buildGroupedTree(rows, { groupBy: 'category' });
    assert.equal(tree.rows.find((r) => r.type === 'group').uom, 'Unit');
    assert.equal(tree.totals.uom, 'Unit');
  });

  it('KPIs: each never-moved product once, inside productCount and productsWithoutStock; Ref null without a comparison', () => {
    const rows = [...ROWS, never('Ghost'), never('Phantom')];
    const plain = buildGroupedTree(rows, { groupBy: 'warehouse' }).kpis;
    assert.deepEqual([plain.productCount, plain.productsWithoutStock, plain.productsNoHistory, plain.productsNoHistoryRef], [5, 3, 2, null]);
    const cmp = buildGroupedTree(rows, { groupBy: 'warehouse', compare: true }).kpis;
    assert.deepEqual([cmp.productsNoHistory, cmp.productsNoHistoryRef], [2, 2]);
  });

  it('in_report false: no row and no totals, no synthetic group, but still counted in the KPIs', () => {
    const rows = [...ROWS, never('Hidden', { in_report: false })];
    const tree = buildGroupedTree(rows, { groupBy: 'warehouse' });
    assert.equal(noHistoryGroup(tree).length, 0);
    assert.ok(!tree.rows.some((r) => r.name === 'Hidden'));
    assert.equal(tree.totals.itemCount, ROWS.length);
    assert.deepEqual([tree.kpis.productsNoHistory, tree.kpis.productCount], [1, 4]);
  });

  // The SQL answers value = 0 x cost, so a cost gives value 0 and no cost gives null, at the stock date and at the compared one.
  const COSTED = { unit_cost: 4, value: 0 };
  for (const [title, extra, expected] of [
    ['no cost: cost and value null, no variation', {}, { unit_cost: null, value: null, value_ref: null, valueVariation: null }],
    ['a cost at both dates: value 0 and variation 0', { ...COSTED, unit_cost_ref: 3, value_ref: 0 }, { unit_cost: 4, value: 0, value_ref: 0, valueVariation: 0 }],
    ['a cost only at the stock date: nothing to compare with', COSTED, { unit_cost: 4, value: 0, value_ref: null, valueVariation: null }],
    ['a cost only at the compared date', { unit_cost_ref: 3, value_ref: 0 }, { unit_cost: null, value: null, value_ref: 0, valueVariation: null }],
  ]) {
    it(`comparing, ${title}; quantity 0 and no percentage, in the item, its group and the totals`, () => {
      const tree = buildGroupedTree([never('Ghost', extra)], { groupBy: 'warehouse', compare: true });
      const [group, item] = tree.rows;
      for (const r of [group, item, tree.totals]) {
        assert.deepEqual([r.qty, r.qty_ref, r.value, r.value_ref, r.valueVariation, r.valueVariationPct],
          [0, 0, expected.value, expected.value_ref, expected.valueVariation, null]);
      }
      assert.equal(item.unit_cost, expected.unit_cost);
    });
  }

  it('the synthetic group is worth 0 as soon as one of its products has a cost, null when none has', () => {
    const valueOf = (rows) => noHistoryGroup(buildGroupedTree(rows, { groupBy: 'warehouse' }))[0].value;
    assert.equal(valueOf([never('A'), never('B', COSTED)]), 0);
    assert.equal(valueOf([never('A'), never('B')]), null);
  });

  it('all products without history: a single synthetic group; empty catalog: no group at all', () => {
    const tree = buildGroupedTree([never('A'), never('B')], { groupBy: 'warehouse' });
    assert.deepEqual(tree.rows.map((r) => [r.type, r.noHistory === true]), [['group', true], ['item', true], ['item', true]]);
    assert.deepEqual([tree.kpis.productCount, tree.kpis.productsNoHistory, tree.kpis.productsWithStock], [2, 2, 0]);
    assert.equal(noHistoryGroup(buildGroupedTree([], { groupBy: 'warehouse' })).length, 0);
  });

  it('the render tree carries noHistory, the note and the KPI fields to the templates', () => {
    const { rows, meta } = buildRenderGroupsTree(WITH_NEVER, { groupBy: 'warehouse' }, {}, 'es_ES');
    const group = rows.find((r) => r.type === 'group' && r.noHistory);
    assert.deepEqual([group.name, typeof group.note], ['Sin historial de stock', 'string']);
    assert.deepEqual([meta.groupsKpis.productsNoHistory, meta.groupsKpis.productsNoHistoryRef], [1, null]);
    assert.equal(meta.groupsItems.find((r) => r.product_name === 'Ghost').noHistory, true);
  });
});

describe('buildGroupedTree — sorting', () => {
  it('sorts siblings by units or value, either way, a missing value last', () => {
    const rows = [leaf('A', 'F', 'Low', { qty: 1, value: 1 }), leaf('A', 'F', 'High', { qty: 9, value: 9 }), leaf('A', 'F', 'None', { qty: 5, value: null, unit_cost: null })];
    const names = (opts) => buildGroupedTree(rows, { groupBy: 'none', ...opts }).rows.map((r) => r.name);
    assert.deepEqual(names({ sortBy: 'qty', sortDir: 'desc' }), ['High', 'None', 'Low']);
    assert.deepEqual(names({ sortBy: 'value' }), ['Low', 'High', 'None']);
    assert.deepEqual(names({ sortBy: 'value', sortDir: 'desc' }), ['High', 'Low', 'None']);
    assert.deepEqual(names({ sortBy: 'bogus' }), ['High', 'Low', 'None']);
  });

  it('names sort numerically and ignoring case', () => {
    const rows = [leaf('W10', 'F', 'a'), leaf('w2', 'F', 'a')];
    assert.deepEqual(buildGroupedTree(rows, { groupBy: 'warehouse' }).rows.filter((r) => r.type === 'group').map((r) => r.name), ['w2', 'W10']);
  });
});

describe('groupsOptions / buildGroupsQueryAnswer', () => {
  const contract = { parameters: [{ name: 'groupBy', default: 'category' }] };

  it('takes the contract default for the first level, and `compareDate` as the comparison', () => {
    assert.equal(groupsOptions(contract, {}).defaultGroupBy, 'category');
    assert.equal(groupsOptions({ parameters: [{ name: 'groupBy', default: 'zzz' }] }, {}).defaultGroupBy, 'warehouse');
    assert.equal(groupsOptions(contract, { compareDate: '2026-01-31' }).compare, true);
    assert.equal(groupsOptions(contract, {}).compare, undefined);
  });

  it('the `/query` answer is a tree of shape groups', () => {
    const answer = buildGroupsQueryAnswer(ROWS, {}, contract);
    assert.equal(answer.kind, 'tree');
    assert.equal(answer.shape, 'groups');
    assert.equal(answer.groupBy, 'category');
    assert.deepEqual(Object.keys(answer).sort(), ['compare', 'groupBy', 'kind', 'kpis', 'rows', 'shape', 'thenBy', 'totals']);
  });
});

describe('buildRenderGroupsTree', () => {
  const params = { groupBy: 'warehouse', thenBy: 'category' };
  const names = (r) => r.rows.map((x) => x.name);

  it('prints the whole tree when the view sent neither list, or asked for every group open (`all`)', () => {
    const whole = buildRenderGroupsTree(ROWS, params).rows;
    assert.equal(whole.length, 9);
    assert.deepEqual(buildRenderGroupsTree(ROWS, { ...params, expandedNodeIds: 'all' }).rows, whole);
  });

  it('prints only the open groups with `expandedNodeIds`, roots always', () => {
    const full = buildGroupedTree(ROWS, params).rows;
    const alpha = full[0].node_id;
    const alphaDrinks = full[1].node_id;
    assert.deepEqual(names(buildRenderGroupsTree(ROWS, { ...params, expandedNodeIds: 'none' })), ['Alpha', 'Zeta']);
    assert.deepEqual(names(buildRenderGroupsTree(ROWS, { ...params, expandedNodeIds: alpha })), ['Alpha', 'Drinks', 'Zeta']);
    assert.deepEqual(names(buildRenderGroupsTree(ROWS, { ...params, expandedNodeIds: `${alpha},${alphaDrinks}` })), ['Alpha', 'Drinks', 'Beer', 'Water', 'Zeta']);
  });

  it('an open group whose parent is closed stays hidden', () => {
    const full = buildGroupedTree(ROWS, params).rows;
    assert.deepEqual(names(buildRenderGroupsTree(ROWS, { ...params, expandedNodeIds: full[1].node_id })), ['Alpha', 'Zeta']);
  });

  it('`visibleNodeIds` is exactly the rows on screen, re-parented and re-indented, and wins over the expanded list', () => {
    const full = buildGroupedTree(ROWS, params).rows;
    const picked = [full[0], full[2]].map((r) => r.node_id).join(','); // Alpha and Beer, its category row hidden
    const out = buildRenderGroupsTree(ROWS, { ...params, visibleNodeIds: picked, expandedNodeIds: 'none' });
    assert.deepEqual(names(out), ['Alpha', 'Beer']);
    assert.deepEqual(out.rows.map((r) => [r.parentId, r.indent]), [[null, 0], [full[0].node_id, 1]]);
  });

  it('carries what the templates read: totals, KPIs, every item, the measure and the grouping', () => {
    const { meta } = buildRenderGroupsTree(ROWS, { ...params, expandedNodeIds: 'none', measure: 'units' });
    assert.equal(meta.groupsTree, true);
    assert.equal(meta.groupsMeasure, 'units');
    assert.equal(meta.groupsItems.length, 4);
    assert.deepEqual([meta.groupsGroupBy, meta.groupsThenBy, meta.groupsCompare], ['warehouse', 'category', false]);
    assert.equal(meta.groupsTotals.itemCount, 4);
    assert.equal(meta.groupsKpis.productCount, 3);
  });

  it('an unknown measure prints both', () => {
    assert.equal(buildRenderGroupsTree(ROWS, { measure: 'x' }).meta.groupsMeasure, 'both');
    assert.equal(buildRenderGroupsTree(ROWS, {}).meta.groupsMeasure, 'both');
  });
});

describe('groupsTemplateFile', () => {
  it('has its own template per format, HTML and PDF sharing one', () => {
    assert.equal(groupsTemplateFile('html'), 'template-groups.hbs');
    assert.equal(groupsTemplateFile('pdf'), 'template-groups.hbs');
    assert.equal(groupsTemplateFile('xlsx'), 'template-groups-excel.hbs');
    assert.equal(groupsTemplateFile('csv'), 'template-groups-csv.hbs');
  });
});

describe('renderVariation / the render meta — what the print says about a change', () => {
  it('reads the change in amount like the screen: none / zero / up / down (the % is printed as it is, the P&L way)', () => {
    const v = (node) => renderVariation({ qtyVariation: null, valueVariation: null, ...node });
    assert.deepEqual(v({}), { qtyVarKind: 'none', valueVarKind: 'none' });
    assert.deepEqual(v({ qtyVariation: 0, valueVariation: 0.001 }), { qtyVarKind: 'zero', valueVarKind: 'zero' });
    assert.deepEqual(v({ qtyVariation: 10, valueVariation: -5 }), { qtyVarKind: 'up', valueVarKind: 'down' });
  });

  it('every printed row and the totals carry it, and the meta names the currency symbol', () => {
    const rows = [leaf('A', 'F', 'X', { qty: 3, value: 6, qty_ref: 2, value_ref: 4, currency: 'EUR' })];
    const { rows: printed, meta } = buildRenderGroupsTree(rows, { compareDate: '2026-10-31', groupBy: 'warehouse' }, {});
    assert.ok(printed.every((r) => 'qtyVarKind' in r && 'valueVarKind' in r));
    assert.equal(meta.groupsTotals.qtyVarKind, 'up');
    assert.equal(meta.groupsCurrencySymbol, '€');
    assert.equal(buildRenderGroupsTree(ROWS, {}).meta.groupsCurrencySymbol, '');
  });

  it('every printed row carries what the flat exports need, the P&L way: its top group, the product reference and the name it shows', () => {
    const { rows: printed } = buildRenderGroupsTree(ROWS, { groupBy: 'warehouse', thenBy: 'category' }, {});
    const item = printed.find((r) => r.type === 'item' && r.product_name === 'Water' && r.warehouse_name === 'Zeta');
    assert.deepEqual([item.group, item.printCode, item.printName], ['Zeta', 'SK-Water', 'Water']);
    const top = printed.find((r) => r.type === 'group' && r.name === 'Zeta');
    assert.deepEqual([top.group, top.printCode], ['Zeta', '']);
    // Sin agrupar: an item is named by its product alone (the warehouse is a column), and sits under no group.
    const flat = buildRenderGroupsTree(ROWS, { groupBy: 'none' }, {}).rows[0];
    assert.deepEqual([flat.printName, flat.warehouse_name], ['Beer', 'Alpha']);
    assert.equal(flat.group, ''); // under no group
    // Grouped by product: the group carries the reference, its warehouse items none.
    const byProduct = buildRenderGroupsTree(ROWS, { groupBy: 'product' }, {}).rows;
    assert.equal(byProduct.find((r) => r.type === 'group').printCode.startsWith('SK-'), true);
    assert.equal(byProduct.find((r) => r.type === 'item').printCode, '');
  });

  it('groupsShowWarehouse is false only when warehouse is a group level (groupBy or thenBy)', () => {
    const show = (params) => buildRenderGroupsTree(ROWS, params, {}).meta.groupsShowWarehouse;
    assert.deepEqual(
      [{ groupBy: 'none' }, { groupBy: 'category' }, { groupBy: 'product' }, { groupBy: 'warehouse' }, { groupBy: 'category', thenBy: 'warehouse' }, { groupBy: 'warehouse', thenBy: 'category' }].map(show),
      [true, true, true, false, false, false],
    );
  });

  it('a collapsed group prints only its subtotal row: the rows are the ones the screen shows', () => {
    const closed = buildRenderGroupsTree(ROWS, { groupBy: 'warehouse', expandedNodeIds: 'none' }, {}).rows;
    assert.ok(closed.every((r) => r.type === 'group'));
    assert.equal(closed.length, 2);
  });

  it('with a comparison the render meta carries the export headers as whole texts with the dates, in the order of the language', () => {
    const contract = { labels: { groupsUnits: { en_US: 'Units' }, groupsUnitsRef: { en_US: 'Units compared' }, groupsValue: { en_US: 'Value' }, groupsValueRef: { en_US: 'Value compared' } } };
    const rows = [leaf('A', 'F', 'X', { qty_ref: 1, value_ref: 2 })];
    const { meta } = buildRenderGroupsTree(rows, { dateTo: '2026-12-01', compareDate: '2026-10-31', compareDateIgnored: true }, contract, 'en_US');
    assert.equal(meta.groupsHeaders.unitsCur, 'Units (12/01/2026)');
    assert.equal(meta.groupsHeaders.valueRef, 'Value compared (10/31/2026)');
    assert.deepEqual(buildRenderGroupsTree(ROWS, { dateTo: '2026-12-01' }, contract).meta.groupsHeaders, {});
  });
});

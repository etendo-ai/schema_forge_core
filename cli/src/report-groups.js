/**
 * report-groups.js — the grouped-listing tree of a `tree: 'groups'` report (ETP-6417, the Stock report).
 *
 * Why a builder of its own, not the chart / account tree: those are accounting-shaped (fixed
 * opening / debit / credit / closing amounts, a debit-credit balance check, debit-normal signs) and
 * the Stock report needs the user to choose its grouping on screen (warehouse / category / product,
 * one or two levels). A spike (ETP-6417) fed the stock rows through `buildChartAccountTree` with the
 * units in `closing` and the value in `opening`: the roll-up worked, but the row dropped the
 * non-additive columns (unit cost, uom, ids), the "balance" read as an accounting imbalance, the
 * comparison only exists as period columns, and every grouping choice would need its own SQL. A leaf
 * query (one row per warehouse x product) plus this builder keeps the SQL one statement.
 *
 * Input (`rows`): the contract's `sql.query` answer, one row per (warehouse, product):
 *   `warehouse_id, warehouse_name, category_id, category_name, product_id, product_value, product_name, uom,
 *    qty, unit_cost, value` and, when the request compares with a date, `qty_ref, unit_cost_ref, value_ref`
 *   (null / absent otherwise). `value` and `unit_cost` are null for a product with no cost. Two optional columns:
 *   `in_report` (false = a zero-stock leaf the request leaves out of the table: it is counted by the KPIs
 *   "Productos sin stock" / "de N" and by nothing else) and `currency` (ISO code of the stock value, for the KPI).
 *   `no_history` (ETP-6711, true / 't' / 'true' / 1) marks a stockable product that never had a stock movement: its leaf has no
 *   warehouse (`warehouse_id` ''), qty 0 (qty_ref 0) and null cost / value. Under a warehouse level those leaves go into ONE synthetic
 *   group (`warehouse:__no_history__`, always last); under any other grouping they stay where they are and the item carries
 *   `noHistory: true`. `in_report` still decides whether they are in the table (false: KPIs only).
 *
 * Output: `{ groupBy, thenBy, compare, rows, totals, kpis }`. `rows` is the flat tree in display order
 * (`node_id`, `parentId`, `indent`, `type: 'group' | 'item'`); an item is a leaf (one warehouse x product).
 * Group rows carry the sums and `childCount`; unit cost is only on items (it is not additive). Every node carries its `uom`:
 * an item its own unit, a group (and `totals`) the unit all its items share, or `null` when they mix several, in which case its
 * `qty` is not a quantity anyone can read (kg + units) and the views show "—" for it, keeping the summed `value`.
 */
import { cleanAmount, parseExpandedNodeIds } from './report-grouping.js';
import { buildContractLabels, pickLabel } from './report-i18n.js';

/** The dimensions a level can group by, and where each reads its id / name in a leaf row. */
const DIMENSIONS = Object.freeze({
  warehouse: { id: 'warehouse_id', name: 'warehouse_name', code: null },
  category: { id: 'category_id', name: 'category_name', code: null },
  product: { id: 'product_id', name: 'product_name', code: 'product_value' },
});
export const GROUP_DIMENSIONS = Object.freeze(Object.keys(DIMENSIONS));
/** `none` means "no group level"; it is what the screen sends for "Sin agrupar". */
export const NO_GROUP = 'none';
export const DEFAULT_GROUP_BY = 'warehouse';
const SORT_FIELDS = new Set(['name', 'qty', 'value']);
/** Below this a quantity or amount is zero (the same tolerance the account trees use). */
const EPSILON = 0.005;
/** The id (and node key) of the synthetic warehouse group that holds the products that never had a stock movement. */
export const NO_HISTORY_GROUP_ID = '__no_history__';
const NO_HISTORY_DEFAULTS = Object.freeze({
  es_ES: { name: 'Sin historial de stock', note: 'Nunca tuvieron entradas ni salidas en ningún almacén' },
  en_US: { name: 'No stock history', note: 'Never had stock movements in any warehouse' },
});

const isDimension = (v) => Object.hasOwn(DIMENSIONS, v);
/** A leaf is in the report unless the SQL flagged it out (`in_report` false): a missing flag means in. */
const isInReport = (row) => !(row.in_report === false || row.in_report === 'f' || row.in_report === 'false' || row.in_report === 0);
const isTrue = (v) => v === true || v === 't' || v === 'true' || v === 1 || v === '1';
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/**
 * The group levels of a request: `groupBy` then `thenBy`. Unknown values never reach anything (they are
 * whitelisted here), `none` or a repeated dimension drops a level, and a missing first level falls back
 * to `defaultGroupBy` (the contract's default). An empty string is "not sent" (a view that has no value
 * for the control); `none` is the explicit "no grouping".
 */
export function resolveGroupLevels(groupBy, thenBy, defaultGroupBy = DEFAULT_GROUP_BY) {
  const first = groupBy === undefined || groupBy === null || groupBy === '' ? defaultGroupBy : String(groupBy);
  const levels = [];
  if (isDimension(first)) levels.push(first);
  const second = thenBy === undefined || thenBy === null ? NO_GROUP : String(thenBy);
  // A second level only makes sense under a first one, and never repeats it.
  if (levels.length && isDimension(second) && second !== levels[0]) levels.push(second);
  return levels;
}

/** The change of `current` against `ref` and its percentage (null when either is missing or the reference is nil). */
function variationOf(current, ref) {
  if (current === null || ref === null) return { amount: null, pct: null };
  const amount = cleanAmount(current - ref);
  return { amount, pct: Math.abs(ref) < EPSILON ? null : cleanAmount((amount / Math.abs(ref)) * 100) };
}

/** `qty` / `value` with their reference and variation fields, for a leaf or a group (`compare` false: all null). */
function figures({ qty, value, qtyRef, valueRef }, compare) {
  const q = compare ? variationOf(qty, qtyRef) : { amount: null, pct: null };
  const v = compare ? variationOf(value, valueRef) : { amount: null, pct: null };
  return {
    qty, value, qty_ref: compare ? qtyRef : null, value_ref: compare ? valueRef : null,
    qtyVariation: q.amount, qtyVariationPct: q.pct,
    valueVariation: v.amount, valueVariationPct: v.pct,
    // Sold out (the story, literally): there was stock at the compared date (positive: a negative stock is nothing to sell out)
    // and there is exactly none now. A negative stock now is not "agotado" either: it shows as the ordinary change.
    soldOut: compare && (qtyRef ?? 0) > EPSILON && Math.abs(qty) <= EPSILON,
  };
}

/**
 * The unit of measure a set of leaves shares: that unit, or `null` when they mix several (a missing unit counts as one of its
 * own: ''). Quantities of different units cannot be added up, so a node whose `uom` is `null` has a `qty` that means nothing
 * on its own: the screen and the exports show "—" instead of it (the value in money still sums). No leaves: ''.
 */
function commonUom(leaves) {
  // A product that never moved has no quantity to add: its unit must not turn a shared unit into a mix.
  const units = new Set(leaves.filter((l) => !l.noHistory).map((l) => l.row.uom ?? ''));
  if (units.size === 0) return '';
  return units.size === 1 ? [...units][0] : null;
}

/** No stock is worth nothing, cost or not: only a quantity with no cost leaves its value unknown (null). */
const worth = (qty, value) => (value === null && Math.abs(qty) < EPSILON ? 0 : value);

/** A row of the SQL answer, as numbers. */
function toLeaf(row, compare) {
  const noHistory = isTrue(row.no_history);
  if (noHistory) {
    // Never moved: nothing in stock and nothing to cost. Value stays null (not 0): there is no figure, `worth` must not invent one.
    return {
      row, noHistory, qty: 0, value: null, unitCost: null,
      qtyRef: compare ? 0 : null, valueRef: null, unitCostRef: null,
    };
  }
  const qty = num(row.qty) ?? 0;
  const qtyRef = compare ? (num(row.qty_ref) ?? 0) : null;
  return {
    row,
    noHistory,
    qty,
    value: worth(qty, num(row.value)),
    unitCost: num(row.unit_cost),
    qtyRef,
    valueRef: compare ? worth(qtyRef, num(row.value_ref)) : null,
    unitCostRef: compare ? num(row.unit_cost_ref) : null,
  };
}

/**
 * The leaves of one product across warehouses as a single leaf (the Stock report grouped by category alone shows a
 * product once, not once per warehouse): quantities and values summed, cost = value / units, no warehouse of its own.
 */
function mergeByProduct(members, compare) {
  const sums = sumLeaves(members, compare);
  const costOf = (value, qty) => (value !== null && Math.abs(qty) >= EPSILON ? value / qty : null);
  return {
    row: { ...members[0].row, warehouse_id: '', warehouse_name: '' },
    // A product with no history has that one leaf only (it never has others).
    noHistory: members.every((m) => m.noHistory),
    qty: sums.qty,
    value: sums.value,
    unitCost: costOf(sums.value, sums.qty),
    qtyRef: sums.qtyRef,
    valueRef: sums.valueRef,
    unitCostRef: compare ? costOf(sums.valueRef, sums.qtyRef) : null,
  };
}

/** The sums of a set of leaves; money is null only when no leaf has a cost. */
function sumLeaves(leaves, compare) {
  const money = (key) => {
    const costed = leaves.filter((l) => l[key] !== null);
    return costed.length ? cleanAmount(costed.reduce((a, l) => a + l[key], 0)) : null;
  };
  return {
    qty: cleanAmount(leaves.reduce((a, l) => a + l.qty, 0)),
    value: money('value'),
    qtyRef: compare ? cleanAmount(leaves.reduce((a, l) => a + l.qtyRef, 0)) : null,
    valueRef: compare ? money('valueRef') : null,
  };
}

/** Orders siblings by `sortBy`: a name alphabetically, a figure by size (a missing one last). */
function comparatorFor(sortBy, sortDir) {
  const dir = sortDir === 'desc' ? -1 : 1;
  const text = (a, b) => String(a.sortName).localeCompare(String(b.sortName), undefined, { sensitivity: 'base', numeric: true });
  if (sortBy === 'name') return (a, b) => dir * text(a, b);
  return (a, b) => {
    const x = a.figures[sortBy];
    const y = b.figures[sortBy];
    if (x === null && y === null) return text(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    return dir * (x - y) || text(a, b);
  };
}

/**
 * What an item shows as its name: its product, unless product is a group level, then the first dimension
 * that is not (warehouse, then category). Every item carries its full set of fields either way.
 */
function itemLabelDimension(levels) {
  if (!levels.includes('product')) return 'product';
  return ['warehouse', 'category'].find((d) => !levels.includes(d)) || 'warehouse';
}

function groupNode({ chain, id, name, code, level, dimension, leaves, compare, extra = {} }) {
  const f = figures(sumLeaves(leaves, compare), compare);
  return {
    node: {
      node_id: chain, parentId: null, type: 'group', level, groupType: dimension,
      id, name, product_value: code ?? '', childCount: 0, itemCount: leaves.length, uom: commonUom(leaves), ...f, ...extra,
    },
    figures: f,
  };
}

function itemNode({ chain, leaf, labelDimension, level, compare, showWarehouse }) {
  const { row } = leaf;
  const f = figures(leaf, compare);
  const name = row[DIMENSIONS[labelDimension].name] ?? '';
  return {
    node: {
      node_id: chain, parentId: null, type: 'item', level, name,
      warehouse_id: row.warehouse_id, warehouse_name: row.warehouse_name ?? '',
      category_id: row.category_id ?? '', category_name: row.category_name ?? '',
      product_id: row.product_id, product_value: row.product_value ?? '', product_name: row.product_name ?? '',
      uom: row.uom ?? '',
      // The item is named by its product but no group level above names the warehouse: the screen appends it ("Producto · Almacén").
      // A product that never moved has no warehouse to name.
      showWarehouse: showWarehouse && !leaf.noHistory,
      noHistory: leaf.noHistory === true,
      unit_cost: leaf.unitCost, unit_cost_ref: leaf.unitCostRef, ...f,
    },
    figures: f,
    sortName: labelDimension === 'product' ? `${row.product_value ?? ''} ${row.product_name ?? ''}` : name,
  };
}

/**
 * Distinct products of the answer and how many have stock: a product counts once, summed over its warehouses. "Con stock" is any
 * stock but zero (a negative one is stock too, and the table lists it), "sin stock" is exactly zero.
 */
function productKpis(leaves, compare) {
  const byProduct = new Map();
  for (const l of leaves) {
    const cur = byProduct.get(l.row.product_id) || { qty: 0, qtyRef: 0, noHistory: false };
    cur.qty += l.qty;
    cur.qtyRef += l.qtyRef ?? 0;
    cur.noHistory = cur.noHistory || l.noHistory === true;
    byProduct.set(l.row.product_id, cur);
  }
  const products = [...byProduct.values()];
  const withStock = products.filter((p) => Math.abs(cleanAmount(p.qty)) > EPSILON).length;
  // The same counts at the compared date (null without a comparison): the rows carry every product that had stock then, and the
  // universe is the same `productCount` ("de N") for both dates, so "sin stock" then is that universe minus "con stock" then.
  const withStockRef = compare ? products.filter((p) => Math.abs(cleanAmount(p.qtyRef)) > EPSILON).length : null;
  // ETP-6711: products that never had a movement, counted once each; the same number at the compared date ("ever", not dated).
  const noHistory = products.filter((p) => p.noHistory).length;
  return {
    productCount: products.length,
    productsWithStock: withStock,
    productsWithoutStock: products.length - withStock,
    productsWithStockRef: withStockRef,
    productsWithoutStockRef: compare ? products.length - withStockRef : null,
    productsNoHistory: noHistory,
    productsNoHistoryRef: compare ? noHistory : null,
    soldOutCount: compare ? products.filter((p) => cleanAmount(p.qtyRef) > EPSILON && Math.abs(cleanAmount(p.qty)) <= EPSILON).length : null,
  };
}

/** The id of a node: its parent's chain and its own key, `|`-joined (the first level has no parent chain). */
const chainOf = (parentChain, key) => (parentChain ? `${parentChain}|${key}` : key);

/** `members` bucketed by `keyOf(member)`, each bucket in input order and the buckets in first-seen order. */
function bucketBy(members, keyOf) {
  const buckets = new Map();
  for (const member of members) {
    const key = keyOf(member);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(member);
  }
  return buckets;
}

/** Adds the item nodes of `members` under `parentChain`: one per leaf, or one per product when the products are merged. */
function addItemLevel(ctx, members, depth, parentChain) {
  const { compare, mergeProducts, labelDimension, showWarehouse, compareSiblings, out } = ctx;
  const itemLeaves = mergeProducts
    ? [...bucketBy(members, (leaf) => leaf.row.product_id).values()].map((list) => mergeByProduct(list, compare))
    : members;
  const items = itemLeaves.map((leaf) => itemNode({
    chain: chainOf(parentChain, `item:${leaf.row.warehouse_id}:${leaf.row.product_id}`), leaf, labelDimension, level: depth, compare, showWarehouse,
  }));
  items.sort(compareSiblings);
  for (const item of items) { item.node.parentId = parentChain || null; out.push(item.node); }
  return items.length;
}

/** Adds the group nodes of `dimension` under `parentChain`, each followed by its own subtree. */
function addGroupLevel(ctx, dimension, members, depth, parentChain) {
  const { compare, compareSiblings, out } = ctx;
  const dim = DIMENSIONS[dimension];
  // The leaves with no stock history have no warehouse: under a warehouse level they share one synthetic group instead of a blank one.
  const synthetic = (id) => dimension === 'warehouse' && id === NO_HISTORY_GROUP_ID;
  const groups = [...bucketBy(members, (leaf) => (dimension === 'warehouse' && leaf.noHistory ? NO_HISTORY_GROUP_ID : String(leaf.row[dim.id] ?? '')))].map(([id, list]) => {
    const first = list[0].row;
    const noHistory = synthetic(id);
    const g = groupNode({
      chain: chainOf(parentChain, `${dimension}:${id}`), id, name: noHistory ? ctx.noHistoryName : (first[dim.name] ?? ''),
      code: dim.code ? first[dim.code] : null, level: depth, dimension, leaves: list, compare,
      extra: noHistory ? { noHistory: true, note: ctx.noHistoryNote } : {},
    });
    return { ...g, list, sortName: dim.code ? `${first[dim.code] ?? ''} ${first[dim.name] ?? ''}` : (first[dim.name] ?? '') };
  });
  // The no-history group is last at its level whatever the sort.
  groups.sort((a, b) => Number(a.node.noHistory === true) - Number(b.node.noHistory === true) || compareSiblings(a, b));
  for (const g of groups) {
    g.node.parentId = parentChain || null;
    out.push(g.node);
    g.node.childCount = addLevel(ctx, g.list, depth + 1, g.node.node_id);
  }
  return groups.length;
}

/** Adds the nodes under `parentChain` for `members` to `ctx.out`, returns how many direct children it added. */
function addLevel(ctx, members, depth, parentChain) {
  const dimension = ctx.levels[depth];
  return dimension ? addGroupLevel(ctx, dimension, members, depth, parentChain) : addItemLevel(ctx, members, depth, parentChain);
}

/** Sets `indent` / `indentClass` on every row of `out` (tree order: a parent comes before its children). */
function assignIndents(out) {
  const indentOf = new Map();
  for (const row of out) {
    row.indent = row.parentId ? indentOf.get(row.parentId) + 1 : 0;
    row.indentClass = `ind-${Math.min(row.indent, 6)}`;
    indentOf.set(row.node_id, row.indent);
  }
}

/**
 * The grouped tree of a stock answer.
 *
 * @param {object[]} rows leaf rows of `sql.query`
 * @param {object} [opts]
 * @param {string} [opts.groupBy] first level: `warehouse` | `category` | `product` | `none` (absent or '' = `defaultGroupBy`)
 * @param {string} [opts.thenBy] second level, same values; ignored when equal to the first or when the first is `none`
 * @param {string} [opts.defaultGroupBy] the contract's `groupBy` default
 * @param {boolean} [opts.compare] a comparison date was asked; inferred from the rows when absent
 * @param {string} [opts.sortBy] `name` (default) | `qty` | `value`, applied among siblings
 * @param {string} [opts.sortDir] `asc` (default) | `desc`
 * @param {string} [opts.noHistoryName] name of the synthetic no-history warehouse group (default: the English / Spanish text)
 * @param {string} [opts.noHistoryNote] its explanatory note
 * @returns {{groupBy: string, thenBy: string, compare: boolean, rows: object[], totals: object, kpis: object}}
 */
export function buildGroupedTree(rows, opts = {}) {
  const input = Array.isArray(rows) ? rows : [];
  const compare = opts.compare ?? input.some((r) => r.qty_ref !== null && r.qty_ref !== undefined);
  const levels = resolveGroupLevels(opts.groupBy, opts.thenBy, opts.defaultGroupBy);
  const sortBy = SORT_FIELDS.has(opts.sortBy) ? opts.sortBy : 'name';
  const compareSiblings = comparatorFor(sortBy, opts.sortDir);
  const allLeaves = input.map((r) => toLeaf(r, compare));
  // The table, the totals and the stock KPIs read the leaves in the report; the product counts read every leaf of the scope.
  const leaves = allLeaves.filter((l) => isInReport(l.row));
  const labelDimension = itemLabelDimension(levels);
  // "Sin agrupar": one item per warehouse x product, so the item names its warehouse. Grouped by category alone: one item per product.
  const showWarehouse = levels.length === 0;
  const mergeProducts = levels.length === 1 && levels[0] === 'category';
  const out = [];
  const noHistoryName = opts.noHistoryName ?? NO_HISTORY_DEFAULTS.en_US.name;
  const noHistoryNote = opts.noHistoryNote ?? NO_HISTORY_DEFAULTS.en_US.note;
  addLevel({ levels, compare, mergeProducts, labelDimension, showWarehouse, compareSiblings, noHistoryName, noHistoryNote, out }, leaves, 0, '');
  assignIndents(out);

  const total = figures(sumLeaves(leaves, compare), compare);
  return {
    groupBy: levels[0] ?? NO_GROUP,
    thenBy: levels[1] ?? NO_GROUP,
    compare,
    rows: out,
    totals: { ...total, itemCount: leaves.length, uom: commonUom(leaves) },
    kpis: {
      stockValue: total.value, units: total.qty, stockValueRef: total.value_ref, unitsRef: total.qty_ref,
      ...productKpis(allLeaves, compare),
      currency: allLeaves.find((l) => l.row.currency)?.row.currency ?? null,
    },
  };
}

/** The rows whose node_id is in `ids`, in order, re-parented (and re-indented) to the nearest row kept. */
function pickNodes(rows, ids) {
  const byId = new Map(rows.map((r) => [r.node_id, r]));
  const indentOf = new Map();
  const nearestKept = (r) => {
    let p = r.parentId ? byId.get(r.parentId) : null;
    while (p && !ids.has(p.node_id)) p = p.parentId ? byId.get(p.parentId) : null;
    return p;
  };
  return rows.filter((r) => ids.has(r.node_id)).map((r) => {
    const parent = nearestKept(r);
    const indent = parent ? indentOf.get(parent.node_id) + 1 : 0;
    indentOf.set(r.node_id, indent);
    return { ...r, parentId: parent ? parent.node_id : null, indent, indentClass: `ind-${Math.min(indent, 6)}` };
  });
}

/** A row shows when every ancestor is open (in `expanded`); the roots always show. */
function rowsUnderExpanded(rows, expanded) {
  const open = new Set(expanded);
  const shown = new Set();
  const visible = [];
  for (const row of rows) {
    if (row.parentId && !(shown.has(row.parentId) && open.has(row.parentId))) continue;
    shown.add(row.node_id);
    visible.push(row);
  }
  return visible;
}

/**
 * The builder options of a request: the screen's `groupBy` / `thenBy` / `sortBy` / `sortDir`, the contract's
 * own `groupBy` default, and `compare` (a `compareDate` was sent; absent, the rows decide). One definition
 * for `/query` and `/render`, so a printed tree is the screen's.
 */
export function groupsOptions(contract, params = {}, locale = 'en_US') {
  const declared = (contract?.parameters || []).find((p) => p.name === 'groupBy')?.default;
  const defaults = NO_HISTORY_DEFAULTS[locale] || NO_HISTORY_DEFAULTS.en_US;
  return {
    noHistoryName: pickLabel(contract?.labels?.groupsNoHistory, locale, defaults.name),
    noHistoryNote: pickLabel(contract?.labels?.groupsNoHistoryNote, locale, defaults.note),
    groupBy: params.groupBy,
    thenBy: params.thenBy,
    defaultGroupBy: isDimension(declared) ? declared : DEFAULT_GROUP_BY,
    compare: params.compareDate ? true : undefined,
    sortBy: params.sortBy,
    sortDir: params.sortDir,
  };
}

/** The `/query` answer of a `tree: 'groups'` report: `{ kind: 'tree', shape: 'groups', groupBy, thenBy, compare, rows, totals, kpis }`. */
export function buildGroupsQueryAnswer(rows, params, contract, locale = 'en_US') {
  return { kind: 'tree', shape: 'groups', ...buildGroupedTree(rows, groupsOptions(contract, params, locale)) };
}

/** A `yyyy-MM-dd` day in the order of the language (MM/DD/YYYY in en_US), '' when it is not one. */
function dayText(day, locale) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day ?? ''));
  if (!m) return '';
  return locale === 'en_US' ? `${m[2]}/${m[3]}/${m[1]}` : `${m[3]}/${m[2]}/${m[1]}`;
}

/**
 * The comparison headers of the flat exports, each one text so the CSV can pass it through csvField whole: the measure's label
 * with the stock date, and the compared label with the compared date ("Unidades (01/12/2026)", "Unidades comparadas (31/10/2026)").
 * Empty without a comparison.
 */
function comparisonHeaders(params, contract, locale, compare) {
  if (!compare) return {};
  const labels = buildContractLabels(contract, locale);
  const cur = dayText(params.dateTo, locale);
  const ref = dayText(params.compareDate, locale);
  return {
    unitsCur: `${labels.groupsUnits} (${cur})`, unitsRef: `${labels.groupsUnitsRef} (${ref})`,
    valueCur: `${labels.groupsValue} (${cur})`, valueRef: `${labels.groupsValueRef} (${ref})`,
  };
}

/** The narrow symbol of a currency ('€' for EUR), '' when it cannot be resolved: the header "Valor (€)". */
function currencySymbol(code) {
  if (!code) return '';
  try {
    return new Intl.NumberFormat('es-ES', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0).find((p) => p.type === 'currency')?.value || '';
  } catch {
    return '';
  }
}

const isNil = (v) => v === null || v === undefined;

function variationKind(v) {
  if (isNil(v) || Math.abs(v) < EPSILON) return 'zero';
  return v > 0 ? 'up' : 'down';
}

/**
 * What the print says about a row's change in amount, read like the screen does: `none` when there is no figure to compare, `zero`
 * for no change, else `up` / `down`. The templates only pick the wording ("—" for none and zero, a "+" for up); the % is printed
 * as it is, the Profit & Loss way, so it needs no kind of its own.
 */
export function renderVariation(node) {
  const kindOf = (variation) => (isNil(variation) ? 'none' : variationKind(variation));
  return { qtyVarKind: kindOf(node.qtyVariation), valueVarKind: kindOf(node.valueVariation) };
}

/**
 * What the flat exports (Excel / CSV) say about a printed row, the way the Profit & Loss export does: `group` is the top-level
 * group the row sits in (a top group names itself), `printCode` the product reference, `printName` the name the row has on screen
 * (an item that sits under no warehouse group names its warehouse: "Producto · Almacén").
 */
function renderFlatFields(rows) {
  const byId = new Map(rows.map((r) => [r.node_id, r]));
  const rootOf = (r) => {
    let top = r;
    while (top.parentId && byId.has(top.parentId)) {
      top = byId.get(top.parentId);
    }
    return top;
  };
  return rows.map((r) => {
    const root = rootOf(r);
    return {
      ...r,
      group: root.type === 'group' ? (root.name ?? '') : '', // an item under no group sits in none
      printCode: printCodeOf(r),
      printName: r.type === 'item' && r.showWarehouse && r.warehouse_name && (r.name === r.product_name) ? `${r.name} · ${r.warehouse_name}` : (r.name ?? ''),
    };
  });
}

/** The product reference a printed row shows: an item named by its product, or a product group; none for any other row. */
function printCodeOf(r) {
  if (r.type === 'item') return r.name === r.product_name || r.name === '' ? (r.product_value ?? '') : '';
  return r.groupType === 'product' ? (r.product_value ?? '') : '';
}

/**
 * What a /render prints for a `tree: 'groups'` report, from the interactive view's request params (the
 * counterpart of `buildRenderChartTree`; one definition for both engines).
 *
 *  - `visibleNodeIds` (comma-joined node_ids as /query returned them): the exact rows on screen; wins.
 *  - `expandedNodeIds`: the groups that are open; a row shows when all its ancestors are open
 *    (`none` = everything closed, so only the top rows print).
 *  - neither: the whole tree.
 *
 * `meta` is what the templates read: the whole answer's totals and KPIs, the compare flag, the display
 * `measure` (`both` | `units` | `value`) and every item (`groupsItems`, in tree order) for the flat
 * Excel / CSV exports, which are one row per warehouse x product whatever the screen had open.
 */
export function buildRenderGroupsTree(rows, params = {}, contract = {}, locale = 'en_US') {
  const tree = buildGroupedTree(rows, groupsOptions(contract, params, locale));
  const visibleIds = parseExpandedNodeIds(params.visibleNodeIds);
  const expanded = parseExpandedNodeIds(params.expandedNodeIds);
  let shown = tree.rows;
  if (visibleIds) shown = pickNodes(tree.rows, new Set(visibleIds));
  else if (expanded) shown = rowsUnderExpanded(tree.rows, expanded);
  return {
    rows: renderFlatFields(shown).map((r) => ({ ...r, ...renderVariation(r) })),
    meta: {
      groupsTree: true,
      groupsCurrencySymbol: currencySymbol(tree.kpis.currency),
      groupsHeaders: comparisonHeaders(params, contract, locale, tree.compare),
      groupsCompare: tree.compare,
      groupsMeasure: ['units', 'value'].includes(params.measure) ? params.measure : 'both',
      groupsGroupBy: tree.groupBy,
      groupsThenBy: tree.thenBy,
      groupsTotals: { ...tree.totals, ...renderVariation(tree.totals) },
      groupsKpis: tree.kpis,
      groupsItems: tree.rows.filter((r) => r.type === 'item'),
    },
  };
}

/** The template a groups render prints through, per format: its own set, not the report's NEO-row templates. */
export const groupsTemplateFile = (format) => ({ xlsx: 'template-groups-excel.hbs', csv: 'template-groups-csv.hbs' }[format] || 'template-groups.hbs');

# Report queries, rendering and access checks

The production server (`tools/report-server/server.js`) and the functional application's Vite plugin (`vite-plugins/report-api.js`)
share the request validators and access checks in `cli/src`. Choose the route by the data or file the caller needs.

## Printables and private rendering (ETP-6775)

| Route | Purpose | Source |
|---|---|---|
| `POST /api/reports/printables` | Document previews, printing, downloads, email PDFs, list exports, design samples and Model 349 drafts | `cli/src/report-printables.js` and the functional application's trusted `templates/reports/printables.js` |
| `POST /api/reports/:id/render` | Existing report contracts, including `print-*` document reports | Installed artifacts, with document checks in `cli/src/report-documents.js` |
| `POST /api/reports/:id/query` | Interactive report data as JSON | `cli/src/report-query.js` |

### Printable request

Send `application/json` with the `__Host-go_session` cookie and matching `X-Go-CSRF`. The handler resolves the session through
`/sws/go/session` on every request. It requires a client, role and active organization in the role's list (or organization `0`).
NEO enforces record visibility within the tenant. The client cannot choose an identity, template, helpers, recipe, browser options or
renderer URL. The server returns the file directly with `Cache-Control: private, no-store` and restricts HTML to inline styles and data images.

For example, this body requests one PDF containing two orders, each starting on a new page.

```json
{"kind":"document","format":"pdf","locale":"es_ES","spec":"sales-order","recordIds":["A1","B2"],"showExchangeRate":true}
```

`kind`, `format` and `locale` are required. Use `en_US`, `es_ES` or `es_AR`. The streamed request body is limited to 16 MiB.
`cli/src/printable-request.js` rejects extra fields and enforces these bounds.

| `kind` | Formats | Additional fields and checks |
|---|---|---|
| `document` | `html`, `pdf` | `spec` and `recordIds` (1–100 IDs, each 1–32 ASCII letters or digits). For each ID, NEO `GET /sws/neo/printable-data/{spec}/{id}` checks the role, organization and exact tab and builds the data. All records must pass before rendering. |
| `listing` | `html`, `pdf`, `xlsx`, `csv` | Window `spec`, `columns[{key,label,type}]`, `rows` and `meta:{title,filters:[{label,value}]}`. NEO must grant the window and expose the artifact's primary entity. Cells are supplied display values and never trigger record lookups. |
| `document-preview`, `listing-preview` | `html` | Server-owned sample data and optional design settings. No record IDs or rows. |
| `model-349` | `pdf` | `spec:"fiscal-models"`, `meta:{year,period,contact,phone}` and at most 10,000 editable `rows[{key,name,nif,base}]`. Year has four digits and period has 1–4 uppercase letters or digits. NEO `fiscal349/operators` supplies the organization's name and tax ID. This prints a draft without filing it. |

- Supported documents are `sales-invoice`, `sales-order`, `purchase-order`, `sales-quotation`, `goods-shipment`, `return-material-receipt` and `return-to-vendor-shipment`. Only orders and quotations accept the optional `showExchangeRate:true`. NEO resolves the rate.
- Listings accept 1–256 unique columns, up to 10,000 rows, 500,000 cells (rows × columns) and 100 filters. Rows may contain only declared keys. Cells and filter values are null, booleans, finite numbers or strings up to 16,384 characters. Column types are `string`, `date`, `amount`, `boolean`, `number`, `quantity`, `price`, `decimal` and `integer`.
- Optional `settings` for documents, listings and samples accept `variant` (classic, compact, modern), `font` (sans, serif, mono), `fontSize` (small, normal, large), `rowStripes` and `showLogo` (on, off), `color` (`#RRGGBB`) and `footerText` (up to 500 characters). Movement documents keep their own design.

Malformed input returns `400 INVALID_PRINT_REQUEST`. Requests exceeding the body, batch or table size limits return `413 PRINT_REQUEST_TOO_LARGE`.
Session and CSRF errors follow the table below. A refused record returns `403 PRINT_ACCESS_DENIED`, including a missing record.
An unavailable upstream returns `502 PRINT_DATA_UNAVAILABLE` or `502 REPORT_RENDER_FAILED`. The endpoint never uploads attachments.

### Existing render and query contracts

`/render` accepts up to 16 MiB of JSON with `format` (html, preview, pdf, xlsx or csv), `params`, `locale`, `limit` and
`dynamicLabels`. Report-specific filters still apply. The server rejects reserved renderer and identity fields in `params` and in
the `/query` body, including nested fields. In production, `format:"html"` on `/render` uses local Handlebars.

For an installed `print-*` artifact, send exactly one of `params.documentId` (html, preview or pdf) or `params.documentIds`
(pdf only). The same ID bounds apply. After session, CSRF and report checks, the server verifies the active role and organization
and queries the artifact's primary NEO entity with a one-row ID filter for **every** record. This applies tab predicates on shared
tables before report SQL runs. Multi-document PDFs reuse the trusted template, with separate page breaks and QR data per record.

### Service configuration and delivery

`cli/src/jsreport-client.js` is shared by the report server and CLI render and preview commands. Set `JSREPORT_URL` to a private
HTTP(S) origin such as `http://jsreport:5488` and supply `JSREPORT_USERNAME` and `JSREPORT_PASSWORD` through the server environment.
Keep them out of browser variables and source control. The client uses HTTP Basic on `/api/report`, refuses redirects, times out
after 90 s and verifies HTTP 200 and the PDF or XLSX signature when applicable. Renderer failures return `502 REPORT_RENDER_FAILED`
without exposing upstream bodies. There is no default origin or public fallback.

For a host-side development server, export the same service credentials locally and run the following from Core with GO at
`../modules/com.etendoerp.go`. The local Compose overlay binds only loopback. `JSREPORT_PORT` controls the host port and the client
still needs the matching `JSREPORT_URL`. Use `make report-stop` to stop the service.

The standalone `sf-report-serve` CLI checks standard Docker installation locations on macOS, Linux and Windows.
For a custom installation, set `JSREPORT_DOCKER_BIN` to a trusted absolute executable path such as `/opt/docker/bin/docker`.
The CLI ignores `PATH` for Docker lookup and stops if an explicit path is invalid.

```sh
export JSREPORT_URL="http://127.0.0.1:${JSREPORT_PORT:-5488}"
make report-build
make report-serve-detach
```

Release `@etendo-ai/schema-forge-cli` with the new handlers and update the consuming application's dependency before rollout.
`LOCAL_CORE=1` is an opt-in development shortcut. Build the report server with the functional application's assembled context,
including the trusted printable modules and dictionaries. Deploy the matching GO endpoint and provision the private renderer
and credentials. Infrastructure must remove public jsreport routes, isolate the service and restrict outbound access.

## Query request and answer (ETP-6080)

`handleReportQuery` returns the interactive report's data as JSON.

Body: `{ params, locale, limit?, fold? }`. `params` are the contract's parameters, the same values `/render` takes. A JSON `null` body reads as `{}`. `limit` caps the main query only and must be a positive safe integer. `fold: true` asks for a long entry list without its lines (ETP-6932, see *Entry list body*).

| Report kind | Answer |
|---|---|
| Account tree (contract with `sql.operandsQuery`) | `{ kind: 'tree', rows }`, every level at once, with variation fields when `compareTo: 'true'` |
| Account tree with `periods` (needs `sql.periodQuery`, ETP-6239) | `{ kind: 'tree', rows, periods, hiddenCount }`, rows with `cells[]`, `visible`, `parentIds` (see *Columns by period*) |
| Split (`splitBy` + `splitNodeId` + `splitSign`, needs `sql.splitQuery`) | `{ kind: 'split', rows }` |
| Split with `periods` (needs `sql.splitPeriodQuery`, ETP-6239) | `{ kind: 'split', rows, periods, hiddenCount }`, rows with `cells[]` |
| Grouped listing (`tree: 'groups'` + `sql.query`, ETP-6417: Stock) | `{ kind: 'tree', shape: 'groups', groupBy, thenBy, compare, rows, totals, kpis }` (see *Grouped listing*) |
| Listing (General Ledger, Journal Entries) | `{ kind: 'rows', rows, openingRows }` |
| Entry list with `fold: true` and more than 20,000 rows (ETP-6932) | `{ kind: 'entries', entries }` |

Errors are `{ error, code }`:

| Status | Code | Meaning |
|---|---|---|
| 401 | `NO_SESSION` | no session cookie, Etendo rejected it, or no resolvable client |
| 403 | `CSRF_REJECTED` | missing or mismatched `X-Go-CSRF` |
| 403 | `REPORT_ACCESS_DENIED` | the role cannot open this report (no SQL runs) |
| 403 | `ORG_ACCESS_DENIED` | the role has no access to the requested organization (no SQL runs) |
| 502 | `REPORT_ACCESS_UNAVAILABLE` | the report-access check could not be read (fail closed) |
| 502 | `SESSION_BACKEND_UNAVAILABLE` | the session check failed |
| 404 | `REPORT_NOT_FOUND` | unknown report id: not a deployed `report-contract.json` (`reportContractPath`). `/render` answers it too (ETP-6783), after the session and access checks, so an anonymous caller learns nothing about which ids exist |
| 400 | `INVALID_BODY`, `INVALID_PRINT_REQUEST` | the body is not JSON (`/query` answers the first; `/render` the second, also for a field it does not accept, and reads the body after the session check, so an anonymous malformed request still gets 401) |
| 400 | `QUERY_NOT_SUPPORTED`, `INVALID_LIMIT`, `SPLIT_NOT_SUPPORTED` | bad request for this report |
| 400 | `INVALID_PERIODS`, `PERIOD_RANGE_TOO_LONG` | a bad `periods` value (ETP-6239); `/render` answers the same `{ error, code }` |
| 400 | `INVALID_DATE`, `FUTURE_DATE` | a declared `type: 'date'` parameter is not a real `yyyy-MM-dd` day, or a `noFuture: true` one is after tomorrow (ETP-6417); `/render` answers the same `{ error, code }` |
| 400, 403, 404, 409, 422 … | NEO's own `code`/`error` (e.g. `organization_not_resolved`), else `REPORT_DATA_REJECTED` | `/render` of a `source: 'neo'` report: NEO refused the data request; its status and JSON body (`error`, `detail`, `hint`) are passed through (ETP-6661) |
| 502 | `REPORT_DATA_UPSTREAM_FAILED` | `/render` of a `source: 'neo'` report: NEO answered 5xx, or 401 (the server's own credential to NEO, not the user's session) |
| 504 | `REPORT_TIMEOUT` | the query ran past the statement timeout (ETP-6146); the UI shows a translated message |
| 499 | `REPORT_CANCELLED` | the client disconnected; the SQL was cancelled (nobody reads this answer) |
| 500 | `QUERY_FAILED` | logged server-side; the SQL and the DB message never reach the client |
| 502 | `REPORT_RENDER_FAILED` | the private renderer (jsreport) failed |
| 500 | `RENDER_FAILED` | `/render` failed for any reason not listed above (ETP-6783); `reportRenderErrorBody` sends no server text (path, SQL, stack), the cause is logged |
| 500 | `INTERNAL_ERROR`, `SELECTOR_FAILED` | an unexpected failure of the server itself, of `GET /api/reports`, or of a selector (ETP-6783); fixed code, cause logged |

The dev plugin's render does not map NEO errors this way yet (it still answers 500); see follow-up: Dev report plugin parity for NEO client errors.

## Compression and `Server-Timing` (ETP-6601)

`cli/src/report-http.js`, production report server only (the dev plugin writes its own answers).

- Every JSON answer of 1 KB or more is gzipped (level 1, off the event loop) when `Accept-Encoding` names gzip. It always carries `Vary: Accept-Encoding`. The HTML and binary answers of `/render` are not compressed here.
- `/query` and a successful `/render` carry `Server-Timing`, in ms, so the browser's network panel shows where the time went. A request refused early carries only the marks it reached.

| Mark | Route | Time spent in |
|---|---|---|
| `auth` | both | session lookup and report access check |
| `wait` | `/query` | tenant queue and pool connection |
| `org` | both | organization access check (on `/render` it includes reading the contract) |
| `sql` | both | the report's SQL; on `/render` it includes the connection, the company logo, and the NEO call of a `source: 'neo'` report |
| `serialize` | `/query` | building the answer, stringify and gzip |
| `render` | `/render` | grouping, template and jsreport |

`handleReportQuery` fills the optional `timings` dep; without it nothing is measured.

## One SQL runner

`runReportSql(pool, contract, { clientId, params, locale, limit, mainSql })` runs the contract's main query plus the optional `openingQuery` and `operandsQuery`, with the same placeholder rules everywhere. `/query`, the report-server `/render` and the dev plugin's render all call it, so the screen and the exports read the same numbers. `limit` is spliced into the SQL text, so anything but a positive safe integer throws a `TypeError`.

## Access checks (`cli/src/report-auth.js`)

`/render` and `/query` run, in order: session, CSRF, `assertReportAccess`, `assertReportOrgAccess`, then SQL.

- `assertReportAccess(session, reportId, { etendoBase })` reads NEO `myreportaccess` (`SFMyReportAccess` in `com.etendoerp.go`). `governed` lists the report ids the Informes access catalog controls; `reportAccess` lists the ones the role can open (any tier). A governed report missing from `reportAccess` throws `403 REPORT_ACCESS_DENIED`. A report outside `governed` (a printable, a report open by design) passes.
- Fail closed: a network error, a non-2xx answer or an unreadable body throws `502 REPORT_ACCESS_UNAVAILABLE`. It is never reported as 401 or 403.
- Deploy skew: a backend that does not send `governed` yet (older `com.etendoerp.go`) is not enforced. Drop that branch once every environment runs the module version that sends it.
- `assertSelectorAccess(session, type, { etendoBase })` (ETP-6786) guards `GET /api/report-selectors/:type`: `403 SELECTOR_ACCESS_DENIED` unless `type` is in `selectors` of the same answer. There is no deploy-skew pass here: without the list every selector is refused, so `com.etendoerp.go` must be deployed first.

### Answers remembered for 30 s (ETP-6601)

The production server keeps the `/sws/go/session` and `myreportaccess` answers in memory for 30 s (`createAuthCache`, one per process), so a run of filter changes does not ask Tomcat each time. `/query` and `/render` use it; the selectors and the dev engine do not.

- The key is a SHA-256 of the session cookie (plus `Origin`/`Referer` for the access answer). Changing role or environment rotates the cookie, so it applies at once.
- It keeps the answer, not the verdict: the CSRF token, the report and the organization are checked on every request, the organization against the database.
- Only a complete answer is kept: a 401, a 5xx, a network error, a session with no client or an access answer with no `governed` list is asked again.
- The 30 s run from the answer; use does not extend them. At most 500 entries, the oldest leaves first.

**Accepted delay:** for up to 30 s a holder of the cookie and its CSRF token can still read reports after the session is closed or revoked, the user's role changes or loses a report or an organization, or the company is blocked. The rest of the application is not affected.

## `expandedNodeIds` (`cli/src/report-grouping.js`)

Hidden report parameter, a comma-joined string of expanded tree row ids. Absent or blank means "not sent": the export keeps the `accountLevel` cutoff (the old viewer sends `''` for every parameter it has no value for). `'none'` (`NO_EXPANDED_NODES`) means nothing is open, so only the top rows print. Any other value prints exactly those rows.

Functional reference for the first consumer: `docs/generated-custom-windows/profit-loss.md` in `etendo_schema_forge`.

## Entry list body (`body: 'entries'`, ETP-6513)

A contract with `"body": "entries"` is a journal-style list (one row per line, folded into entries by `fact_acct_group_id` + day). `buildReportDescriptor` forwards `body` when declared. On `/render`, `resolveReportData` (both engines) adds `meta.journal = buildRenderJournal(rows, params, contract, locale)` when `expandedEntries` is sent; otherwise nothing changes.

Hidden parameters read by `buildRenderJournal` (`cli/src/report-grouping.js`):

- `expandedEntries`: `'all'` (`JOURNAL_EXPAND_ALL`), `'none'` (`JOURNAL_EXPAND_NONE`) or comma-joined entry keys. Absent or blank: no `meta.journal`.
- `entryKeys`: comma-joined keys to keep (`'none'` keeps nothing). Absent or blank: every entry.
- `entrySort`: `date` or `entry`, optional `:desc`. Default `date` ascending. The sort is stable. Both keys order by date, then entry number: the number restarts every fiscal year and follows the date within it, so this is fiscal year, then number (ETP-6513 CP-36). Groups appear in the sort order.
- `entryGroupBy`: one of `JOURNAL_GROUPINGS` (`''`, `day`, `month`, `family`).

Shape: `{ by, groups: [{ key, label, entries, debit, credit }], totals: { debit, credit, entries, unbalanced } }`. Each entry: `key, factAcctGroupId, date, entryNo, documentType, docBaseType, isReturn, documentNo, family, bpName, description, lines, debit, credit, balanced, partial, open`. `balanced` is the whole entry: the SQL returns `entry_balanced` (all the entry's lines, ignoring line filters such as account, contact or org) and `entry_partial` (the lines returned are not the whole entry) on every row; `toJournalEntries` uses them, and falls back to the sum of the lines received (`partial: false`) when the rows carry no `entry_balanced` (mock data). Group labels come from `journalGroupLabel` (the contract's `entryFamily` option label for `family`; `Intl` in UTC for `day` / `month`). The UI string `unbalanced` is in `REPORT_UI_STRINGS`.

**Folded answer (ETP-6932).** `/query` with `fold: true` on a `body: 'entries'` contract answers `{ kind: 'entries', entries }` when the query returns more than `FOLD_MIN_ROWS` (20,000) rows: what `toJournalEntries` builds, without `lines`. At 50k accounting lines a year that is 4.6 MB instead of 23.3 MB (0.48 / 1.54 MB with gzip). The SQL still reads every line: only the answer shrinks. The view asks for an open entry's lines with `factAcctGroupId` plus its own filters. Up to the threshold, or for any other value of `fold` or any other report, the answer is unchanged, so either side can be deployed first. The threshold matches the SPA's `NARROW_MAX_ROWS`; change both together.

`docTypeLabel(docbasetype, isreturn, translatedName, locale)` (`cli/src/report-i18n.js`) is the document-type label the reports print (return variants of MMR/MMS first, then `DOC_TYPE_LABEL_OVERRIDES`, else the translated name). The jsreport helper `translateDocType` keeps its own copy because it is stringified into the container; change both.

Functional reference: `docs/generated-custom-windows/report-journal-entries.md` in `etendo_schema_forge`.

## Account blocks body (`body: 'ledger'`, ETP-6512)

A contract with `"body": "ledger"` is a general ledger: one row per line in account-code order, plus `openingRows` (`sql.openingQuery`, the balance before the period, by account and dimension). On `/render`, `resolveReportData` (both engines, through `interactiveBodyMeta` in the report-server) adds `meta.ledger = buildRenderLedger(rows, openingRows, params, contract, locale)` when `expandedAccounts` is sent; otherwise nothing changes.

Pure functions (`cli/src/report-grouping.js`), shared by the SPA view and `/render`:

- `toLedgerAccounts(rows, openingRows, { includeZero, locale })` returns one account per code, in code order (plain `<`, like PostgreSQL's C collation), each `{ key, value, name, accountId, opening, lines, debit, credit, movement, closing }`.
  - `opening` and `closing` are `{ amtacctdr, amtacctcr, total }`.
  - Each line carries `runningBalance` from the opening; the raw accumulator is cleaned once per row, as in `buildNestedGroups`.
  - The line's `documentType` is already `docTypeLabel`led. `document` is the type plus the number, and `detail` is the contact · the description: the two printed cells.
  - `includeZero` adds the accounts with an opening ≠ 0 and no line.
- `shapeLedger(accounts, openingRows, { search, sort, groupBy })` returns `{ by, sort, accounts: [{ ...account, groups }], totals }`.
  - `groups` is one group with key `''` when not grouped. Grouped by one of `LEDGER_GROUPINGS` (`bpartner`, `product`, `project`, `costcenter`), each group gets its own opening (`foldOpeningBalance` with the dimension) and running balance. A key with an opening balance (≥ 0.005) and no line in the period still gets its group, so the groups add up to the account.
  - The search hides lines, but the balances are computed before it. An account whose code or name matches keeps every line. Amounts match plain, fixed, or grouped either way, with no locale formatter, so the view and the export agree.
  - `sort: 'amount'` (`LEDGER_SORTS`) orders by |amount| and sets `runningBalance` to null.
- `buildRenderLedger` reads these hidden parameters:
  - `expandedAccounts`: `'all'` (`LEDGER_EXPAND_ALL`), `'none'` (`LEDGER_EXPAND_NONE`) or comma-joined codes. Absent or blank: no `meta.ledger`.
  - `ledgerSearch`, `ledgerSort`, `ledgerGroupBy` and `includeZero`.
  
  Each account adds `expanded` and `showLines` (open and has a line: a flat export prints its lines, else one row with its sums). Group labels come from `ledgerGroupLabel` (the value, or the contract's `labels.ledgerNoValue`).

Functional reference: `docs/generated-custom-windows/report-general-ledger.md` in `etendo_schema_forge`.

## Tax tree body (`body: 'taxes'`, ETP-6618)

A contract with `"body": "taxes"` is the Tax Report's dynamic view (flag `dynamic-tax-report`, backend-only). Its data does not come from `/query` (which runs SQL contracts only): the screen POSTs straight to NEO `/sws/neo/tax-report`, whose handler answers `response.data = { purchase, sales, view }`. `view` is built by the handler only when the flag is on; it is the whole tree, already grouped, filtered, sorted and totalled (`{ groupBy, sort, sortDirection, search, taxIds, taxCategoryIds, sides: [{ side, ...amounts, invoiceCount, contactCount, groups }], kpis }`). Nothing in core recomputes an amount.

On `/render`, `resolveReportData` adds `meta.taxes = buildRenderTaxes(data, params, contract, locale)` (`cli/src/report-grouping.js`) when `expandedGroups` is sent and the answer carries `view`; otherwise it returns null and the render is exactly the old one (rows stay the NEO object the legacy templates read).

- `expandedGroups`: `'all'` (`TAX_EXPAND_ALL`), `'none'` (`TAX_EXPAND_NONE`), `'default'` (`TAX_EXPAND_DEFAULT`: every group open except the ones that list invoices) or comma-joined group keys.
- `taxViewRows(view, isOpen)` flattens the tree into `{ kind: 'side' | 'group' | 'invoice', key, depth, side, path, ... }` rows, children only under open groups (`path`: the titles of the row's groups, outermost first; a rate group's title is `21 %`). `buildRenderTaxes` adds `sideLabel` and `pathText` (`path` joined with ` › `) to every row, so the flat Excel / CSV sheets can name each row's side and groups; `taxGroupOpener(expanded)` builds `isOpen`; `taxGroupKeys(view)` lists every group key (expand all).
- KPI labels: `labels.kpi_<id>`, or `labels.kpi_<id>_withholding` when `taxType` is `withholding` (`taxKpiLabel`). Side labels: `labels.salesReceipts` / `labels.purchasesPayments`.
- The contract must **not** declare a parameter named `groupBy`: `resolveGrouping` would fold the rows. The grouping, search and sort are view state the screen sends to NEO as `groupBy`, `search`, `sort`, `sortDirection` (plus `taxIds`, `taxCategoryIds`).
- Classic grouped reports (`resolveGrouping`, `groupBy` with a `groupByField`) order the groups by that field's value, case-insensitive; rows with no value (null, undefined or empty) form a group that always sorts after every named group (ETP-6711).

Functional reference: `docs/generated-custom-windows/tax-report.md` in `etendo_schema_forge`.

## Columns by period (ETP-6239)

**Compatibility: without `periods`, nothing changes.** `runReportSql`, `handleReportQuery`, the render and every response are exactly what they were; the new code only runs when the request carries `periods` AND the contract declares the period query. A contract without `sql.periodQuery` / `sql.splitPeriodQuery` ignores `periods`. That is what lets this ship to core `main` alone, ahead of the functional change that sends it (the report-server runs core `main`).

### Contract keys

- `sql.periodQuery`: per-account amounts for each period, `account_id, idx, own_amt, own_amt_sly, own_amt_prev`. It reads `fact_acct` once over the date hull (grouped by account and day, `MATERIALIZED`), then joins the days to the periods.
- `sql.splitPeriodQuery`: the same, grouped by `dimension_id, dimension_name, idx`, for the account split (`splitBy`/`splitNodeId`).
- Both must contain `__PERIODS__`, the `VALUES` list `(idx, from, to, slyFrom, slyTo, prevFrom, prevTo)`, and keep the main query's predicates (a parity test per contract; Profit & Loss: `report-profit-loss-account-tree.test.js` in the functional repo). The existing `sql.query` / `sql.splitQuery` are never changed for this: other callers (the MCP handler) mirror them by hand.

### `periods` and `__PERIODS__` (`cli/src/report-periods.js`)

`periods` is a request value, **not a declared contract parameter**: `applyPlaceholders` pastes a declared one into the SQL raw. It is a string of tuples joined by commas, bucket 0 (the whole range) first:

```
2026-01-01..2026-03-31|2025-01-01..2025-03-31|2025-12-01..2026-02-28,2026-01-01..2026-01-31|2025-01-01..2025-01-31|2025-12-01..2025-12-31,...
 range      |same period last year|previous period            (one tuple per bucket)
```

`buildPeriodValues(raw, { maxBuckets, grain, hiddenCount, capRange })` validates it and returns `{ values, hull, periods, hiddenCount, grain }`; every date that reaches the SQL is re-serialised from a parsed real day, so nothing from the request is concatenated. Rules (anything else is `400 INVALID_PERIODS`, except the length rules, `400 PERIOD_RANGE_TOO_LONG`):

| Rule | Limit |
|---|---|
| Shape | non-empty string up to 2000 characters; each tuple is `range\|sly\|prev`, each range `yyyy-MM-dd..yyyy-MM-dd` and a real day (no 31 Feb) |
| Order | `from <= to` in every range |
| `columns` (`grain`) | `total`, `month` or `quarter`; `total` takes exactly one tuple, a grain takes the range plus at least one period |
| Periods inside the range | every period after bucket 0 lies within bucket 0 |
| Length | a month bucket and its compared ranges at most 31 days, a quarter 92 (`PERIOD_RANGE_TOO_LONG`) |
| Compared range distance | its `from` and `to` at most 460 days from its period's (plus the range's own length for bucket 0, whose "previous period" shifts by it) |
| Bucket count | at most `SCREEN_MAX_BUCKETS` = 13 (the range plus 12 months, the most any mode shows; `SCREEN_PERIODS` in `report-periods.js`) on `/query` and for pdf/html; `EXPORT_MAX_BUCKETS` = 25 for xlsx/csv (`maxPeriodBucketsFor(format)`), else `PERIOD_RANGE_TOO_LONG` |
| Range cap (`capRange`, xlsx/csv only) | bucket 0 and its compared ranges may not end after `from` + 24 months (`PERIOD_RANGE_TOO_LONG`); on screen and in the PDF any range works |
| `hiddenCount` | integer 0-1000 (the earlier periods the screen left out) |
| Reserved token | a parameter value containing `__PERIODS__` is refused (`assertNoPeriodsToken`) |

**Substitution.** The `VALUES` text replaces `__PERIODS__` **after** `applyPlaceholders` (`substitutePeriods`), so the request can never inject it. `applyPlaceholders` runs over the **date hull** (`hullParams`: the earliest to the latest date of any range, `compareTo=false`, no year), which fills the main query's window clauses exactly. A period query without the placeholder is a contract bug: `500 QUERY_FAILED` (logged), never a literal sent to the database.

### Response shapes

`/query` with `periods`, **in every `columns` mode, `total` included** (one period):

```json
{ "kind": "tree",
  "periods": [{ "idx": 0, "dateFrom": "2026-01-01", "dateTo": "2026-03-31", "partial": false },
              { "idx": 1, "dateFrom": "2026-01-01", "dateTo": "2026-01-31", "partial": false }],
  "hiddenCount": 0,
  "rows": [{ "node_id": "...", "parentId": "...", "amount": 100, "amount_ref": 80,
             "cells": [{ "amount": 100,
                         "sly":  { "amount": 80, "variationAmount": 20, "variationPct": 25, "trend": "improves" },
                         "prev": { "amount": 90, "variationAmount": 10, "variationPct": 11.1, "trend": "improves" } }],
             "visible":   { "none": true, "sly": true, "prev": true },
             "parentIds": { "none": "...", "sly": "...", "prev": null } }] }
```

- `cells[i]` belongs to `periods[i]`; `idx` 0 is the range. `sly` is the same period last year, `prev` the previous period, each with `addVariation`'s `variationAmount`, `variationPct` and `trend` (`trend` only when the contract declares `"trend": "result"`).
- `visible` and `parentIds` answer, for each comparison mode, whether the row shows and its nearest ancestor that shows (`showOnlyAccountsWithValue`: a row shows in a mode when any of its cells, current or compared in that mode, is non-zero, or it is *always shown*). The client switches mode with no new request. In comparison mode (`sly`/`prev`) only the range total and the last `comparedPeriods` periods (`SCREEN_PERIODS[grain].compared`: 6 months, 4 quarters) count, the ones the screen shows with a comparison; `none` and a render look at every requested period. `parentId` stays the unfiltered one.
- The top-level `amount` / `amount_ref` / variation fields are bucket 0's current and same-period-last-year values.
- Each period is the existing `buildAccountReportTree` run on that period's own amounts (`buildPeriodAccountTree`), so roll-ups, formulas and ShowValueCond behave as in a single-range report. Consequence: a clamped period need not add up to the clamped total for a *P/N* summary node; each column equals the report for its own range.
- **Split** (`splitBy` + `splitNodeId`, with `periods`): `{ kind: 'split', rows, periods, hiddenCount }`, each row `{ node_id, name, sign, amount, amount_ref, cells }`, signed like the account and sorted by the range's absolute amount.

### Balance block and income-summary split (ETP-6083)

Both are opt-in and structural (no report id in code); a contract without them answers exactly as before.

**`balanceCheck: true`** (contract top level, server-side, not forwarded in the descriptor). The `/query` tree answer (plain or with `periods`) gets `balance: { balanced, activo, pnPasivo, diff }`: the rows with no `parentId` (the top of each side) per `group` in the displayed sign, the first group (Activo) against the second (Patrimonio Neto y Pasivo); `diff = activo - pnPasivo`, `balanced` when `|diff| < 0.005`. Anything but exactly two root groups -> `balance: null`. `balanceRef` is the same shape for the comparison: with `periods`, `{ sly, prev }` (bucket 0); without, the plain `amount_ref` block, present only with `compareTo=true`. `/query` only: `/render` does not ship it (no template prints it). Computed from the rows the answer shows. The roots of a side may include its TOTAL, a formula row (`isFormula`) over its siblings: when a side has one, that row is the side's value, otherwise the non-formula roots are summed. `activo` / `pnPasivo` are simply the first / second root group (document order), not looked up by name.

**`listReportRoots: true`** (contract top level, server-side; ETP-6083, the Balance Sheet). `buildAccountReportTree` gets `listRoots`: each report root ("A - ACTIVO" / "P - PATRIMONIO NETO Y PASIVO") is listed as an indent-0 row marked `isReportRoot`, its children hang under it, and a root that holds a formula child (its TOTAL) is worth that TOTAL, never the TOTAL added to the groups it totals. Read on every path that builds an account tree: `/query` (plain and period), and `/render` through `buildRenderAccountTree` (so the old viewer's exports list the roots too). Templates print no group band over an `isReportRoot` row. Without the flag a root is a container, never a row (Profit & Loss). The Java port `AccountReportTree` (com.etendoerp.go, MCP) does not list the roots, by decision.

**Result split.** A query that returns `result_onthefly` (`result_onthefly_ref` for the comparison) on a node, or `own_result` / `own_result_sly` / `own_result_prev` in the period queries (the same columns in the split queries), marks the income-summary account: the amount it shows includes an unregularized result. The raw debit - credit goes through the row's sign multiplier and the row gets, in DISPLAYED sign, `result: { onTheFly, posted }` with `posted = amount - onTheFly`:

- tree row: `result` (current) and `resultRef` (the comparison period) when `result_onthefly_ref` is returned;
- period row: `cells[i].result = { onTheFly, posted, sly: {onTheFly, posted}, prev: {onTheFly, posted} }` (a missing `sly`/`prev` result column reads as on-the-fly 0); the row's own top-level `result` / `resultRef` are bucket 0 current / same period last year;
- split rows (`kind: 'split'`), plain (`result`, `resultRef`) and with periods (`cells[i].result`).

Summary and formula nodes get none: only the node whose query returned the columns.

**Result scope and start (ETP-6405).** A result row may also return `result_scope` (period queries: `own_result_scope`) and `result_from` / `result_from_ref` (period queries: `own_result_from` / `own_result_from_sly` / `own_result_from_prev`, as `'yyyy-MM-dd'` text). They are copied as is onto the matching split: `result.scope` / `result.from`, `resultRef.scope` / `resultRef.from`, `cells[i].result.scope`, `cells[i].result.from`, `.sly.from`, `.prev.from`. The core never reads them. The Balance Sheet uses them for its retained-earnings row: `scope: 'prior'` says the calculated part is the result of earlier fiscal years not yet regularized, and `from` is the first day it covers (the day after the last regularization, absent when there was none), so the client can open the matching Profit & Loss. A row without them is unchanged.

### Render side (`/render`)

No `/render` answer carries server text from an unexpected failure (ETP-6783): the report id is checked with `reportContractPath` (the deployed contracts are the allow-list), and every other failure goes through `reportRenderErrorBody`, which keeps the status and message only of the failures the caller can act on (`ReportPeriodsError`, `ReportTimeoutError`, NEO's refusal) and answers `500 RENDER_FAILED` otherwise.

Both engines pass `periodRows` and `periodSpec` from `runReportSql` into `buildRenderAccountTree(rows, operandRows, params, contract, period)`, which builds the same period tree and keeps the rows of the export's `compareMode` (`none`, `sly`, `prev`; anything else is `none`; `selectPeriodMode`). The `hiddenCount` / `columns` / `compareMode` params are read from the request like `periods`.

`buildPeriodMeta(spec, { format, compareMode })` adds to the template data (`{}` without periods, so a plain render's data is unchanged):

- `meta.periods`: `[{ idx, dateFrom, dateTo, partial }]`.
- `meta.notes`: `{ hiddenCount, hasPartial }`. `hasPartial` is true when a period is `partial`, or (ETP-6995) when with `compareMode` `sly` / `prev` a compared month / quarter is (see `periodCompared` below).
- `meta.columnPages` and `meta.columnPageSize` (PDF only): the period indexes cut in pages, 2 per page with a comparison (the range counts as a group), and without one every group in a single page (`buildPeriodMeta` does not split it). `columnPageSize` is that page size. A template must print through `periodPages`, which moves the range last and re-cuts the pages at that size; it also caps the size at 7 and balances the pages, so 12 months + the range come out as 7 + 6.

The templates read them through the canonical helpers in `cli/src/report-html-helpers.js` (`createReportHelpers`, mirrored in `JSREPORT_HELPER_SOURCES` so they cross into the jsreport container; `cli/test/report-jsreport-helpers-builder.test.js` guards that parity): `periodLabel(period, columns, locale, totalLabel)` (`sep 26`, `T3 26` / `Q3 26`, `*` when partial, the caller's label for the range), `periodOrder(periods)` (indexes with the range last, for Excel/CSV), `periodPages(columnPages, pageSize)` (the PDF pages with the range last, cut at `meta.columnPageSize`), `periodCompared(periodsParam, idx, mode, columns, locale)` (what a Comparado group is compared against: `ene 25`, `T1 25` or the compared dates; ETP-6995: a month / quarter carries `*` when the compared range ends before its calendar month / quarter does, or the current period starts inside one. The current period's own flag is not copied, and the current `from` is used rather than the compared one. A balance at a date, recognised by bucket 0 comparing one day against a longer range, ignores where the period starts: only the compared date's month / quarter end counts) and `periodComparedHeader(caption, ...)` (`Comparado (ene 25)`, for the single Excel / CSV header cell), `periodMode(value)` (`sly`/`prev`, else empty) and `periodSpan(groups, mode)` (columns a group header spans). Never write a second copy in a report's own `helpers.js`. `periodPages(columnPages, pageSize, maxPerPage, includeTotal)` / `periodOrder(periods, includeTotal)` (ETP-6292): a template may pass its own cap per page (default 7) and `includeTotal` false or `'false'` (the request param `periodTotal`) to leave the range column out, for a report whose last period already is the range (the Balance Sheet).

Functional reference for the first consumer, with the client side (Columnas, the PDF pages, the 24-month export cap in the UI): `docs/generated-custom-windows/profit-loss.md` in `etendo_schema_forge`.

### Export filter grid: `excludeFromSummary` (ETP-6083)

`filterAndTransformParams` (`cli/src/report-filters.js`, used by `/render` and the dev plugin) builds the filter grid printed in PDF/HTML headers. A contract parameter with `"excludeFromSummary": true` stays a live control in the viewer but is never printed. Use it for a parameter that only drives the interactive view, such as the `ledgerStart` `dateFrom` of a point-in-time balance. Section-level `excludeFromSummary` works the same way for a whole section. Absent or `false`: unchanged.

### Export filter grid: `dynamicLabels` (ETP-6618)

`filterAndTransformParams(params, contract, locale, { dynamicLabels })` picks each printed label in this order: the parameter's `dynamicLabel` (only when `dynamicLabels` is `true`), then `summaryLabel`, then `label`. `/render` reads `dynamicLabels` from the request body, next to `format`, `params` and `locale`. Only the literal `true` turns it on, so the export of an interactive view can name its filters as its panel does. Example: the Tax Report view sends `{ format: 'pdf', params, locale, dynamicLabels: true }`, and its `dateFrom` / `dateTo` print as Desde / Hasta. Absent or not `true`, as from the classic viewer and from Stock today, the grid prints `summaryLabel` / `label` exactly as before. The dev engine (`vite-plugins/report-api.js` in `etendo_schema_forge`) reads the same field.

## Shared DB pool, timeout and cancel (ETP-6146)

`cli/src/report-db.js`. The report server (`tools/report-server/server.js`) keeps one module-level pool for `/render`, `/query`, the logo lookup and the selectors, capped at `REPORT_DB_POOL_MAX` pooled connections. Dedicated cancellation connections are an explicit exception to that cap, described below. `handleReportQuery` takes `pool` (shared, never ended) instead of `createPool` (per request, ended: the dev engine); `createPool` still works.

**Dates are text (ETP-6100).** `getSharedPool` sets `types: reportPgTypes`, so SQL `date` and `timestamp` (without time zone) columns arrive as the text Postgres sends (`yyyy-MM-dd`, `yyyy-MM-dd HH:mm:ss` with an optional fraction), whatever the server timezone. They are calendar values: `pg`'s default turns them into a `Date` at the server's local midnight, which JSON sends as the day before east of UTC. Every other type keeps `pg`'s parser (`timestamptz` included). A pool created elsewhere for report SQL must pass the same `types` (the dev engine's `createReportPool` does). Read the day with `sqlDateDay` (`report-grouping.js`, first 10 characters); the `formatDate` report helper accepts the trailing time.

| Env | Default | Meaning |
|---|---|---|
| `REPORT_DB_POOL_MAX` | 10 | max connections |
| `REPORT_DB_CONNECT_TIMEOUT_MS` | 10000 | wait for a connection |
| `REPORT_DB_IDLE_TIMEOUT_MS` | 30000 | idle connection lifetime |
| `REPORT_STATEMENT_TIMEOUT_MS` | 30000 | `statement_timeout` of the pool's connections (`/query`, selectors); past it `/query` answers `504 REPORT_TIMEOUT` |
| `REPORT_RENDER_STATEMENT_TIMEOUT_MS` | 120000 | `statement_timeout` for `/render` (large PDF/XLSX/CSV exports), set on its connection and reset afterwards; past it `/render` answers `504 REPORT_TIMEOUT` |
| `REPORT_TENANT_CONCURRENCY` | 2 | in-flight `/query` per `ad_client_id`; the rest wait |
| `REPORT_TENANT_WAIT_TIMEOUT_MS` | 30000 | maximum tenant queue wait; past it `/query` answers `504 REPORT_TIMEOUT` without starting SQL |

`/query` checks out one connection per request. When the browser aborts (`res` closes before the answer is finished), the backend query is cancelled with `pg_cancel_backend(processID)` and the connection is destroyed instead of reused. An abort before the connection is ready, or between the statements of one report, stops the next statement from running. The cancel goes over a short-lived dedicated connection (application_name `etendo-report-cancel`), not the pool, so it works when the pool is saturated. The pooled connection is held until that cancel finishes, including cleanup after failure. Each checked-out client can have only one cancel, so the per-process connection budget is at most **2 × `REPORT_DB_POOL_MAX`** (20 by default), including dedicated cancels. Cancellation connections use `REPORT_DB_CONNECT_TIMEOUT_MS` for connection, statement and client query timeouts. A 57014 (SQLSTATE, language independent) after our own abort is `REPORT_CANCELLED`; any other 57014 is `REPORT_TIMEOUT`. The pool logs an idle-client error instead of crashing, and is closed on SIGTERM/SIGINT.

Tenant waiters leave the queue on abort or after `REPORT_TENANT_WAIT_TIMEOUT_MS`; either path removes the waiter without consuming a slot, preserving FIFO handoff for remaining requests. This bounds queue residence time even when a browser stays connected. It does not impose a maximum queue length for a burst of simultaneous requests.

The session lookup and the report-access check of `/query` run in parallel; a session failure still wins over an access one.

## Grouped listing: `tree: 'groups'` (ETP-6417)

A contract that declares `tree: 'groups'` and has `sql.query` (`isGroupsTree`) is answered as a grouped listing, the first consumer being the Stock report. `buildQueryResponse` hands the `sql.query` rows to `buildGroupsQueryAnswer` (`cli/src/report-groups.js`), which groups them on the server; no other shape reads these rows. Why it is not the chart tree: those builders are accounting-shaped (fixed opening/debit/credit/closing, a debit-credit balance check, signs) and the user chooses the grouping on screen, so one leaf query plus one builder beats a SQL per grouping.

**Input.** One leaf row per (warehouse, product): `warehouse_id, warehouse_name, category_id, category_name, product_id, product_value, product_name, uom, qty, unit_cost, value`, with `qty_ref, unit_cost_ref, value_ref` when comparing, and optionally `in_report` (a zero-stock leaf the request leaves out: counted only by the KPIs) and `currency`.

**`no_history` (ETP-6711).** Optional boolean column (`true` / `'t'` / `'true'` / `1`): a stockable product that never had a stock movement, in any warehouse. Its leaf has an empty `warehouse_id` and qty 0 (`qty_ref` 0 when comparing). Its `unit_cost` / `value` / `value_ref` / `unit_cost_ref` are read like any other leaf's: the contract SQL answers the product's cost and value 0 when it has one, null when it has none (and the same at the compared date). `in_report` still decides whether it is in the table: with `in_report` false it stays out of the tree and the totals and only feeds the KPIs, like any other out-of-report leaf. Where it goes:

- **Warehouse level** (first or second): all no-history leaves under the same parent share ONE synthetic group, `node_id` `warehouse:__no_history__` (`NO_HISTORY_GROUP_ID`), `noHistory: true`, `name` from the contract label `groupsNoHistory` and `note` from `groupsNoHistoryNote` (the locale's text, else the built-in English / Spanish default). It is always the last group at its level, whatever `sortBy` / `sortDir`.
- **Category / product / no grouping:** the leaves stay where they are and the item carries `noHistory: true`; its warehouse is empty (the Warehouse column shows "—" on screen / PDF and stays empty in Excel / CSV).
- **Value rule (ETP-6711).** A leaf's `value` / `value_ref` is null unless it has BOTH a cost and a quantity (a never-moved product has the quantity 0): qty 0 with no cost => null ("—"), qty 0 with a cost => 0, qty N with no cost => null. The builder no longer turns a null value of a zero quantity into 0 (the old `worth`); the contract SQL already answers `value` = qty x cost, so null cost gives null. Groups and totals keep "null only when no leaf has a value"; a variation against a null value is null.
- **One item per warehouse x product, whatever the grouping (ETP-6711).** Grouped by category alone the products of several warehouses are no longer merged (`mergeProducts` is gone) and items no longer append the warehouse to their name (`showWarehouse` is gone): the warehouse is a column of its own, `warehouse_name` on every item. `meta.groupsShowWarehouse` of a render is false only when `warehouse` is a group level (`groupBy` or `thenBy`), where the warehouse is a group row. Under a product group the items are still named by their warehouse.
- Every item carries `noHistory` (boolean). A no-history leaf is ignored by `commonUom`, so a never-moved product in another unit does not turn a group or total unit into "—".
- `/query` takes the labels' locale from the request `locale` (`buildGroupsQueryAnswer(rows, params, contract, locale)`); `/render` from its own locale. `groupsOptions(contract, params, locale)` resolves them.

**Request.** `groupBy`, `thenBy` (`warehouse` | `category` | `product` | `none`; unknown values are whitelisted away, a repeated dimension or `none` drops a level, an empty first level falls back to the contract's `groupBy` default), `sortBy` (`name` | `qty` | `value`) and `sortDir`, applied among siblings, and `compareDate` (its presence turns `compare` on). `groupsOptions` is the one definition for `/query` and `/render`, so a printed tree is the screen's.

**Answer.** `rows` is the flat tree in display order (`node_id`, `parentId`, `indent`, `type: 'group' | 'item'`, `childCount`, `qty`, `value`, the `_ref` and variation fields, `soldOut`, `uom`); unit cost is only on items. `totals` has the sums, `itemCount` and `uom`; `kpis` has `stockValue`, `units`, their `_Ref`, `productCount`, `productsWithStock` (quantity different from zero), `productsWithoutStock` (exactly zero), `productsWithStockRef`, `productsWithoutStockRef` (the same two counts at the compared date, null without a comparison; ref "without" = `productCount` minus ref "with"), `productsNoHistory` / `productsNoHistoryRef` (products with a `no_history` leaf, counted once; the Ref is the same number when comparing, null without a comparison: "never" does not depend on the date; they are part of `productCount` and `productsWithoutStock`), `soldOutCount` (compared > 0 and current exactly 0) and `currency`. **`uom`** (ETP-6417 CP-26): on an item its own unit of measure (`''` when it has none); on a group and on `totals` the single unit all the leaves under it share (leaves flagged out with `in_report` false do not count), or **`null` when they mix several** (`commonUom`; `''` and a named unit count as different, no leaves = `''`). A `null` `uom` says the node's `qty` / `qty_ref` / `qtyVariation` / `qtyVariationPct` are a sum of unlike units and must not be shown: the screen, the PDF, the Excel and the CSV print "—" (an empty cell in the machine formats) for them and no unit; `value`, `value_ref` and their change still sum. `kpis.units` / `unitsRef` remain in the answer but are no longer displayed (no units card). Rules, KPI definitions and an example answer are in `docs/dynamic-reports.md` in `etendo_schema_forge`.

**No row cap.** `runReportSql` skips `limit` for a groups contract (and `/render` skips `applyLimitToSql`): a cap would drop leaves and make the totals lie, exactly as for the chart tree. The statement timeout is the only bound.

### Date validation: `invalidDateParam`

`invalidDateParam(contract, params)` runs on `/query` and, through `checkRenderOrgAccess`, on `/render`, **before any SQL**. It is contract-driven: every declared `type: 'date'` parameter that the request fills must be a real `yyyy-MM-dd` calendar day (`2026-02-30` is not one), else `400 INVALID_DATE` instead of the SQL failing as a 500 `QUERY_FAILED`. A parameter declared `noFuture: true` must also not be after tomorrow on the server's clock (the day of slack keeps a client ahead of the server from being refused for its own "today"), else `400 FUTURE_DATE`. Empty or absent values are left to the contract's `required` / default rules; valid input is never touched.

### `accessReportId`: a drill contract is governed as another report

`assertReportAccess` runs against `reportAccessId(artifactsDir, reportId)`: the contract's `accessReportId` when it declares one (a string of the report-id shape), else the requested id; a missing or unreadable contract also falls back to the requested id (never an error, a bad contract is answered later). `/query` and `/render` both use it. The Stock drills `inventory-stock-movements` and `inventory-stock-document` declare `accessReportId: "inventory-stock-report"`, so a role that cannot open Stock cannot read its movements. Declare it on every new drill contract: an undeclared one is "outside `governed`" and passes. Deploy order matters: with an older core the key is ignored.

### Render side of the groups tree

**The groups format is the default of `/render` for a `tree: 'groups'` contract (ETP-6942).** Both engines pass the request through `resolveRenderParams(artifactsDir, reportId, params)` once, before any check or query, and every later step (org and date checks, SQL, row cap, tree, template choice, printed filters) reads the params it returns:

| Request | What prints |
|---|---|
| `expandedNodeIds` or `visibleNodeIds` | those rows, groups format |
| neither (or blank) | the whole tree, groups format (`expandedNodeIds: 'all'`) |
| `params._viewer: "classic"` | the classic viewer: the report's own source (NEO) and templates, whatever nodes the params name |

- `_viewer` travels **inside `params`**: `readRenderRequest` answers `400 INVALID_PRINT_REQUEST` to an unknown top-level body field, while the params of a report other than `print-*` are free-form. `resolveRenderParams` removes it, so it never reaches the NEO handler, `meta.params` or the printed filters. The classic viewer must send it for a `tree: 'groups'` report; blank node params do not identify it. Any other report does not send it.
- A **required** `type: 'date'` parameter left out of a groups render (Stock's `dateTo`) is today on the server's clock, the same day the `noFuture` check reads. The other params may be absent: `groupBy` takes the contract's default, `thenBy` / `compareDate` mean none, `measure` means `both`, and a missing org is still judged by `assertReportOrgAccess`.
- Any other report gets its params back untouched; the chart tree still needs its nodes (`isChartTreeRender`).
- **For an API caller that names neither nodes nor `_viewer`**, besides the format: `limit` is ignored (a cap would drop leaves, see "No row cap" above), and the org check runs, so a role limited to some organizations that sends no `orgId` can get `403 ORG_ACCESS_DENIED` where the NEO path answered.
- **Deploy order:** the frontend that sends `_viewer` first, in production, then this change to core's `develop`. It is safe that way round because a server without `resolveRenderParams` accepts the extra param and prints the classic format as before: it goes into the NEO body, where the Stock handler does not read it, and `filterAndTransformParams` prints no param the contract does not declare. The other way round, the classic viewer prints the groups format until the frontend is updated. **The core PR must not be merged into core's `develop` before the functional change is in production**: `promote-develop-to-main.yml` merges the whole of `develop` into `main`, so once there the change goes out with the next promotion, whoever runs it. And `main` is what gets deployed: the functional repo's `deploy-staging.yml` (job `deploy-report-server`) checks out `schema_forge_core` with no `ref`, so it builds the image from core's default branch (`main`), not from the pinned package version. Once this is on `main`, the next functional deploy of any environment ships it, whatever version is pinned.

`isGroupsTreeRender(contract, params)` is true when the resolved params carry `expandedNodeIds` or `visibleNodeIds`; then `/render` reads the contract's SQL even for a `source: 'neo'` contract (`checkRenderOrgAccess` only reads `__ORGID__` for the groups render). `buildRenderGroupsTree(rows, params, contract, locale)` returns the rows on screen (`visibleNodeIds` wins, else the groups open in `expandedNodeIds`, else the whole tree) and puts the whole answer in `meta` (`groupsTotals`, `groupsKpis`, `groupsCompare`, `groupsMeasure`, `groupsGroupBy` / `groupsThenBy`, `groupsHeaders` with the dates in the comparison column headers, `groupsCurrencySymbol`, `groupsItems`). The template set is `groupsTemplateFile(format)`: `template-groups.hbs` (HTML/PDF), `template-groups-excel.hbs`, `template-groups-csv.hbs`, which live in the report's artifact directory.

Two row decorators feed the templates so they only choose wording:

- **`renderFlatFields(rows)`** adds the Excel/CSV columns the way the Profit & Loss export does: `group` (the top-level group the row sits in), `printCode` (product reference) and `printName` (an item under no warehouse group reads "Producto · Almacén").
- **`renderVariation(node)`** says what the print shows for a change, as the screen does: `qtyVarKind` / `valueVarKind` (`none` | `zero` | `up` | `down`, the amount is "—" with no change). The % is not classified: the templates print `qtyVariationPct` / `valueVariationPct` as they are, the way the Profit & Loss export does (`formatCurrency` in the PDF, `round2` in Excel and CSV, empty without a base).

### Template helpers: every helper must exist in core

The report server (`tools/report-server/server.js`) registers helpers from **core's** `cli/src/report-html-helpers.js`, not from the functional repo's copy under `templates/reports/helpers/`. A template that calls a helper core does not define renders as an error in production while passing in a local render that uses the functional copy. Rule: **every helper a template uses must exist in core's `cli/src/report-html-helpers.js`** (`createReportHelpers`, and its string twin `JSREPORT_HELPER_SOURCES` / `buildJsreportHelpersString` for the jsreport path). Guards: `cli/test/report-stock-templates.test.js` (core: renders the three groups templates with core's helpers) and, in the functional repo, `tools/app-shell/test/report-stock-templates-core-helpers.test.js` (the helpers the Stock templates use are all defined by the published core).

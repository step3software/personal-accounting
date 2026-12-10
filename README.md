# Personal Accounting

A local web app imports account-export CSVs into one saved register and updates one Excel workbook on disk. Review classification rules, inspect each rule's matches, and keep manual classifications in Excel.

## Run on Windows

Double-click **Start-PersonalAccounting.cmd**, or run:

```powershell
.\scripts\start.ps1 -OpenBrowser
```

The app runs at http://127.0.0.1:4317. Keep the launcher window open while using it; Ctrl+C stops the server. This starts a local process, not an installed service. The launcher uses Node.js on PATH or an installed Codex runtime. Node.js 20 or newer is supported; there are no npm dependencies to install. Updating the workbook uses desktop Microsoft Excel on Windows. CSV import/export works independently.

Alternatively, from the repository:

```powershell
node server.mjs
```

For another port or a separate data folder:

```powershell
.\scripts\start.ps1 -Port 4319 -DataDirectory C:\AccountingData -OpenBrowser
```

## Import and inspect

1. Drag one or more CSV exports into the import area, or use **Choose files**. Import starts immediately. If one file cannot be read, other readable files still import; the status names failed files. Long error details scroll within the status area without moving the register.
2. The register shows date, **Account**, description, signed amount, classification and import notes. Positive amounts are inflows; negative amounts are outflows. Card purchases are normalized to outflows.
3. Search or filter by account, import notes, or possible duplicates. **Source** shows the original fields for any transaction.
4. In **Import history**, optionally enter a friendly account label. It updates the transactions from that particular file import; original account identifiers remain in the source detail and export. Clearing the label restores detected identifiers.
5. **Download CSV** exports the source register, including original classifications and source columns. Excel review decisions live in the workbook.

The importer recognizes these export layouts:

| Layout | Account identification | Amount convention |
| --- | --- | --- |
| Bank export with Full description and Daily Posted Balance | Account identifier in an acct_<identifier> filename | Signed Amount, including currency symbols and parenthesized negatives |
| Card export with Debit, Credit and Card No. | Card No. on each row | Credit minus Debit |
| Card activity with Card Member and Account # | Account # on each row; Card Member retained separately | Positive card charges become negative register amounts |
| Discover export with Trans. Date and Post Date | Discover by default; this export does not supply an account number | Positive charges become outflows; negative payments/credits become inflows |

Discover transaction and posting dates are mapped separately, and the original category and amount are retained. You can rename the default Discover label in Import history without changing original source values.

No account name is required to import. Missing identifiers receive an explicit unidentified label. A cardholder name does not establish whether an account is joint or individual; supplied rows are not excluded based on the cardholder.

Every data row is retained. Unknown layouts and unresolved dates/amounts become rows with import notes and original values. Blank source lines are recorded in file notes and retained with the original file; they do not create phantom transactions. Source bytes can be downloaded with **Original**.

Uninterpretable nonblank debit or credit values leave the transaction amount unresolved rather than treating that component as zero. The row and original values remain available.

Repeated imports append all rows again. Possible duplicates and identical files are flagged; nothing is automatically suppressed. **Undo import** removes just the selected import and its rows, without a mandatory confirmation. Reimport its original file to add the rows again.

Money sent to Nadrat is classified **Nadrat** when the outgoing description explicitly identifies Nadrat and a payment/transfer to that recipient. A matching cardholder name alone does not trigger that classification. Monthly spending is available in Excel. Budgets and income allocation remain later work.

## Review classification rules in Excel

Click **Update Excel** to create or refresh one workbook directly on disk. The default is **Documents/PersonalAccounting.xlsx**. Expand **Workbook path** to choose another path. Save your Excel edits before updating. If Windows reports that the file is in use, close it and retry; imports and CSV export remain available.

| Sheet | Work |
| --- | --- |
| Spending | Monthly category totals, two labeled averages, net cash activity and editable reporting sections. |
| Rules | Edit decisions, categories, review notes, match conditions and Priority. Click the Matches count to jump to its transaction group. |
| Matches | Inspect every rule/transaction pair, including overlaps. Filter Rule ID to review one rule. |
| Register | Review source transactions, rule suggestions, editable Manual category and Review note, and formula-driven Final category. |
| Imports | Inspect source IDs/hashes, accounts, row counts and observed date ranges. |

Type **Use**, **Ignore** or **Proposed** in Decision. These are ordinary editable cells without validation lists or sheet protection. A manual category takes precedence, then an existing source classification, then a selected rule marked Use. All transactions remain visible while review is unfinished.

Smaller numeric **Priority** values win; worksheet sorting does not change precedence. Ignore removes a rule from suggestion selection, but its matches remain in the audit. Category and manual edits recalculate in Excel. Save and click Update Excel after editing patterns, priorities or decisions to refresh matches and selection.

Patterns are case-insensitive regular expressions, one per line (OR). A leading AplPay wrapper and repeated whitespace are normalized only for matching. Direction is any, inflow or outflow. Exact amount is signed dollars: blank means no amount condition; zero means exactly zero. Uninterpretable conditions appear in Rule issue while other rules and all source rows remain available.

Each update reads saved review by stable rule/transaction IDs. If a newer review is saved during the update, it is read again and merged. Atomic replacement retains the exact displaced file, so a save arriving after the last check is recovered and merged too. Custom table columns and formulas, renamed managed sheets, and other worksheets are preserved. The app refreshes its five PA_ tables; keep other content outside their growing data areas. Undoing an import removes those source rows at the next refresh; a recovery copy retains the earlier workbook.

Excel updates a working copy. Only a completed save replaces the original. Windows File.Replace retains the displaced version in the same operation; first creation uses a non-overwriting move. Each displaced workbook gets a sibling **.backup-<timestamp>-<id>.xlsx** recovery copy. Failed replacement retains both the original and completed working copy. No persistent Excel process or service is installed.

The personal starter rules and populated workbook stay private. The repository template is empty; new workbooks can start without rules and you can add Rules rows. Excel owns classification review. Its decisions do not change the source register or CSV download. Monthly averages are available on Spending. Budgets and allocation remain later work.

## Review monthly spending

Spending uses Final category and signed amounts from Register. Category matching is case-sensitive: Food and food remain distinct and each transaction is counted once. It shows twelve monthly columns for the latest transaction year, YTD totals, an average from January through the month before the latest observed month, and an average through the latest observed month. Headers and denominator cells name both periods. Months without category activity count as zero. January has no earlier-month average; an empty register has no average. Observed dates do not establish full account coverage; inspect Imports for each account range.

Spending is positive outward. Credits reduce their spending category. Income, financing and transfers are positive inward. Mortgage and loan repayments are cash-budget spending; Nadrat stays spending. Unclassified outflows are included in the spending total, while unclassified inflows remain separate. All source rows remain in Register, including possible duplicates and missing dates/amounts.

Edit Section beside a category to change reporting: Spending, Income, Financing or Transfers. Starting sections follow existing transaction types. An unfamiliar section appears in Other sections. Save before Update Excel to preserve choices. New category labels are listed on Update Excel; until then, their net amount appears in Categories added since refresh. Category links open the first transaction. Filter Register by Final category and Date for all contributing rows. No protection or validation list is added.

## Local data

The data folder is **%LOCALAPPDATA%\PersonalAccounting** by default. On other platforms it uses the local share folder under the home directory. The exact folder is printed at startup.

On the first read, the app converts an existing register.json once into **operations/initial-state.json**, the starting record of the current version-2 history. The original register.json stays byte-for-byte intact for recovery; normal reads never consult it after conversion. New imports, account-label changes, undo operations and the chosen workbook path are separate JSON records under **operations**. Complete records are published atomically and replayed in deterministic order. Independent app instances can save without replacing each other's work or acquiring a launch lock. Interrupted conversion preserves the original and can be retried.

Back up the **whole data folder**, including register.json when present and the operations folder. Operation files contain original CSV bytes and transaction data; undo removes an import from the active register view while its history remains saved. Restarting the updated app reconstructs the same register, including existing IDs and manual classifications. There is one active storage format after conversion; the old file is a recovery copy. Stop older running versions before updating so all app instances use the current storage behavior.

CSV exports use the combined source register. The updater reads saved Excel review before refreshing the workbook. Stop old app versions before recording workbook settings; they cannot interpret the new workbook-path operation.

No hosted deployment, external account connection, or external classification service is used. The server listens on loopback. The app does not add blocking validations, required approval gates, disabled import controls, or automatic rejection of unfamiliar layouts. Actual file-read or disk-write failures are reported without intentionally replacing the previously saved register.

## Development

Run the focused suite:

```powershell
node --test
```

Expected result: all importer, persistence and HTTP workflow tests pass. These cover independent writers, one-time snapshot conversion, preserved IDs and manual choices, interrupted conversion/publication and unresolved debit/credit components. Tests use synthetic data and isolated temporary folders. No real transaction files are included in the repository.

Browser regressions can run with an existing Playwright installation:

```powershell
node scripts/check-browser.mjs
```

Set PLAYWRIGHT_MODULE to an installed Playwright package path when it is not on the module path. Set BROWSER_EXECUTABLE_PATH to an installed Chromium/Chrome executable when needed. These optional developer checks install nothing and are separate from running the app. They verify mixed reads, stale responses, account editing, error details, Discover import/export and workbook-update failure/retry.

| Change | Owning file | Focused evidence |
| --- | --- | --- |
| CSV parsing, layout/sign mapping, account detection, Nadrat matching | lib/import-csv.mjs | tests/import.test.mjs |
| Append-only import/rename/undo history and reconstructed register | lib/register-store.mjs | tests/store.test.mjs, tests/server.test.mjs |
| Excel CSV columns and literal text export | lib/export-csv.mjs | tests/store.test.mjs |
| Rules and connected workbook model | lib/classification-rules.mjs, lib/workbook-model.mjs | tests/rules.test.mjs |
| Monthly spending, reporting sections and averaging periods | lib/spending-summary.mjs | tests/spending.test.mjs, scripts/check-spending.mjs, scripts/check-review-fixes.mjs |
| Native Excel update and atomic replacement | lib/update-workbook.mjs, scripts/update-workbook.ps1, scripts/publish-workbook.ps1 | tests/workbook.test.mjs, scripts/check-excel.mjs |
| HTTP entry points and static UI | server.mjs | tests/server.test.mjs |
| Drop/picker, latest refresh, account editing and source display | web/app.js | scripts/check-browser.mjs |
| Layout and keyboard-visible controls | web/index.html, web/styles.css | Desktop and narrow browser inspection |

Example trace: **Choose files** in web/app.js posts file bytes to /api/import in server.mjs; normalizeFile assigns each row an account and signed amount; RegisterStore publishes an independent JSON operation; reads replay current-format history for display and export by stable transaction ID.

For the installed Windows/Excel workflow, run node scripts/check-excel.mjs. Run node scripts/check-spending.mjs for independent monthly cash reconciliation, both averages, live edits and reporting preservation. It uses isolated synthetic workbooks and the actual HTTP update endpoint to verify rule edits, new transactions, manual categories, custom formulas and other sheets. The generic template is authored with scripts/build-workbook-template.mjs and the bundled spreadsheet library, then normalized with the spreadsheets skill formatter (font, middle alignment and four input print roles and Spending output role). That developer tooling is not needed to run the app.

- [Project instructions](AGENTS.md)
- [Roadmap and owner decisions](docs/plans/PA01.md)
- [Bounded import preparation](docs/plans/PA01.preparation.json)

Run `node scripts/check-review-fixes.mjs` for the native Excel capitalization and live-category-edit regression. Workbook publication regressions include late saves and concurrent first creation using synthetic files.

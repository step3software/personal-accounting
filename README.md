# Personal Accounting

A local web app for importing account-export CSVs into one saved transaction register. Drop multiple files, inspect every transaction's account and original source, and download a CSV that opens in Excel.

## Run on Windows

Double-click **Start-PersonalAccounting.cmd**, or run:

```powershell
.\scripts\start.ps1 -OpenBrowser
```

The app runs at http://127.0.0.1:4317. Keep the launcher window open while using it; Ctrl+C stops the server. This starts a local process, not an installed service. The launcher uses Node.js on PATH or an installed Codex runtime. Node.js 20 or newer is supported; there are no npm dependencies to install.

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
5. **Export for Excel** downloads the full register as UTF-8 CSV, including account and source columns. This slice does not generate a formatted XLSX budget workbook.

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

Money sent to Nadrat is classified **Nadrat** when the outgoing description explicitly identifies Nadrat and a payment/transfer to that recipient. A matching cardholder name alone does not trigger that classification. Other classification workflows, monthly spending analysis, budgets and income allocation remain later work.

## Local data

The data folder is **%LOCALAPPDATA%\PersonalAccounting** by default. On other platforms it uses the local share folder under the home directory. The exact folder is printed at startup.

On the first read, the app converts an existing register.json once into **operations/initial-state.json**, the starting record of the current version-2 history. The original register.json stays byte-for-byte intact for recovery; normal reads never consult it after conversion. New imports, account-label changes and undo operations are separate JSON records under **operations**. Complete records are published atomically and replayed in deterministic order. Independent app instances can save without replacing each other's work or acquiring a launch lock. Interrupted conversion preserves the original and can be retried.

Back up the **whole data folder**, including register.json when present and the operations folder. Operation files contain original CSV bytes and transaction data; undo removes an import from the active register view while its history remains saved. Restarting the updated app reconstructs the same register, including existing IDs and manual classifications. There is one active storage format after conversion; the old file is a recovery copy. Stop older running versions before updating so all app instances use the current storage behavior.

Exports use the combined current register. This version does not read Excel edits back into the app.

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

Set PLAYWRIGHT_MODULE to an installed Playwright package path when it is not on the module path. Set BROWSER_EXECUTABLE_PATH to an installed Chromium/Chrome executable when needed. These optional developer checks install nothing and are separate from running the app. They verify mixed file reads, out-of-order responses, account-label typing, long error details and Discover import/export.

| Change | Owning file | Focused evidence |
| --- | --- | --- |
| CSV parsing, layout/sign mapping, account detection, Nadrat matching | lib/import-csv.mjs | tests/import.test.mjs |
| Append-only import/rename/undo history and reconstructed register | lib/register-store.mjs | tests/store.test.mjs, tests/server.test.mjs |
| Excel CSV columns and literal text export | lib/export-csv.mjs | tests/store.test.mjs |
| HTTP entry points and static UI | server.mjs | tests/server.test.mjs |
| Drop/picker, latest refresh, account editing and source display | web/app.js | scripts/check-browser.mjs |
| Layout and keyboard-visible controls | web/index.html, web/styles.css | Desktop and narrow browser inspection |

Example trace: **Choose files** in web/app.js posts file bytes to /api/import in server.mjs; normalizeFile assigns each row an account and signed amount; RegisterStore publishes an independent JSON operation; reads replay current-format history for display and export by stable transaction ID.

- [Project instructions](AGENTS.md)
- [Roadmap and owner decisions](docs/plans/PA01.md)
- [Bounded import preparation](docs/plans/PA01.preparation.json)

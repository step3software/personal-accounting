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

1. Drag one or more CSV exports into the import area, or use **Choose files**. Import starts immediately.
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

Repeated imports append all rows again. Possible duplicates and identical files are flagged; nothing is automatically suppressed. **Undo import** removes just the selected import and its rows, without a mandatory confirmation. Reimport its original file to add the rows again.

Money sent to Nadrat is classified **Nadrat** when the outgoing description explicitly identifies Nadrat and a payment/transfer to that recipient. A matching cardholder name alone does not trigger that classification. Other classification workflows, monthly spending analysis, budgets and income allocation remain later work.

## Local data

The server saves register.json under **%LOCALAPPDATA%\PersonalAccounting** by default. On other platforms it uses the local share folder under the home directory. The exact path is printed at startup.

This file contains imported transactions and original CSV bytes. It stays outside the source checkout. Copy that data folder to back it up. Restarting the app or refreshing the browser reopens the same saved register. Exports use a copy of the data; this version does not read Excel edits back into the app.

No hosted deployment, external account connection, or external classification service is used. The server listens on loopback. The app does not add blocking validations, required approval gates, disabled import controls, or automatic rejection of unfamiliar layouts. Actual file-read or disk-write failures are reported without intentionally replacing the previously saved register.

## Development

Run the focused suite:

```powershell
node --test
```

Expected result: all importer, persistence and HTTP workflow tests pass. Tests use synthetic data and isolated temporary folders. No real transaction files are included in the repository.

| Change | Owning file | Focused evidence |
| --- | --- | --- |
| CSV parsing, layout/sign mapping, account detection, Nadrat matching | lib/import-csv.mjs | tests/import.test.mjs |
| Append, rename, undo and atomic local persistence | lib/register-store.mjs | tests/store.test.mjs |
| Excel CSV columns and literal text export | lib/export-csv.mjs | tests/store.test.mjs |
| HTTP entry points and static UI | server.mjs | tests/server.test.mjs |
| Drop/picker, filters, account label and source display | web/app.js | Browser import flow |
| Layout and keyboard-visible controls | web/index.html, web/styles.css | Desktop and narrow browser inspection |

Example trace: **Choose files** in web/app.js posts file bytes to /api/import in server.mjs; RegisterStore serializes the write; normalizeFile assigns each row an account and signed amount; the saved rows are displayed and exported by ID.

- [Project instructions](AGENTS.md)
- [Roadmap and owner decisions](docs/plans/PA01.md)
- [Bounded import preparation](docs/plans/PA01.preparation.json)

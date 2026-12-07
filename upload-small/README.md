# Barge Bill Check

Reads Pelican River Towing invoices (including scans), checks every line against the barge contract, shows what to dispute and what can be billed to each client, and fills `results_template.xlsx`.

All data and company names are fictional. Diesel prices are real public data from the EIA.

## Run it
Static site, no server code, no build step, no login.

    python3 -m http.server 8000     # then open http://localhost:8000

`/?empty` opens an empty copy.

## Pages
A sidebar switches between pages (each has its own link, e.g. `/#disputes`):

| Page | What it shows |
|---|---|
| Overview | The CEO's two answers, total billed, amount to dispute and which invoices, amount we cannot check, and client billing by month |
| Disputes | Every disputed line with the reason, and reviewer sign-off |
| Client billing | The 9 job and month rows, with how each figure is worked out |
| Invoices | Every invoice read from PDF, billed against owed |
| Cannot check | Invoices with no PDF, and anything that could not be read |
| Data problems | Fixes for the accounts team |
| Action log | Follow-up actions with owner, priority, due date, outcome, days taken and lessons |
| Playbook | How to do the monthly check, for a new joiner |
| Sources & rules | Source files, EIA diesel prices, and how the tool is modelled |

Upload and Export sit in the top bar on every page, and PDFs can be dropped anywhere.

## How it works
| File | Job |
|---|---|
| `app.js` | Upload, PDF text (pdf.js), OCR for scans (tesseract.js), dashboard, trace, export |
| `parser.js` | Positioned text to structured invoice rows, with a rows-vs-total check |
| `actions.js` | Next steps for each role, the contact card and the action log |
| `engine.js` | Contract checks, credit memos, client billing, data problems, template filling |
| `data/rules.js` | Contract terms |
| `data/diesel.js` | EIA monthly Gulf Coast No 2 Diesel Retail Prices, with source and pull date |
| `data/invoices/` | The pack's PDFs, read through the same code path as an upload. `manifest.json` lists them |

No invoice figures are typed into the code. Invoices never leave the browser: every library, including the OCR model and the Nunito Sans font (SIL OFL), is served from `vendor/`.

## Independent check
`python3 test/verify.py` (needs `pdftotext`, `pdftoppm` and `tesseract`) re-derives the PDF total and the freight, escalator and demurrage disputes without using the tool's code. Invoice figures are read from the PDFs, including the scan. The storage dispute needs a cross-document check and is covered by the tool only.

## Limits
- Parsing is built for Pelican's four invoice layouts. A row it cannot read is flagged and counted as "cannot check".
- Months with no saved diesel price show "cannot check" until the price is entered on screen.
- Uploads last for the browser session.
- Action timings are estimates (disputes start from an APQC benchmark of 5 days) until 3 actions of a type are finished.
- Contacts are placeholders. The action log and edited contacts are saved in one browser only, and the tool sends nothing: "Open email draft" uses your own email app.


## Human sign-off and the decision log

The tool recommends and a person decides. Nothing is paid, billed or sent by the tool.

- **Your decision** column on every disputed line: Approve dispute, Hold (need info), or Pay anyway (a reason is required). Decisions are recorded with a time and a reviewer name. They do not change the contract-based numbers.
- **Download decision log (CSV)** gives the audit trail: invoice, line, amounts, the tool's finding, the reviewer's decision and note.
- **Draft dispute note** on each invoice with disputed lines writes a ready-to-edit email to the barge line. It leaves out lines that are on hold or marked pay anyway.
- **Self-check** strip: how many PDFs read cleanly (line items add up to the invoice total), how many came from a scan, and how many have no PDF and stay unknown.
- **How this tool is modelled** (collapsible, at the bottom): objects, links, rules, actions and guardrails.

The Export button and the template are unchanged.

## Due dates

Each invoice prints its terms ("Net Due in 30 Days"). The tool adds those days to the invoice date and counts from today. The data does not say what has been paid, so a passed due date means "confirm payment", not "unpaid".

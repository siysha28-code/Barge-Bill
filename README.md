# Barge Bill Check

Reads Pelican River Towing invoices (including scans), checks every line against the barge contract, shows what to dispute and what can be billed to each client, and fills `results_template.xlsx`.

All data and company names are fictional. Diesel prices are real public data from the EIA.

## Run it
Static site, no server code, no build step, no login.

    python3 -m http.server 8000     # then open http://localhost:8000

`/?empty` opens an empty copy.

## How it works
| File | Job |
|---|---|
| `app.js` | Upload, PDF text (pdf.js), OCR for scans (tesseract.js), dashboard, trace, export |
| `parser.js` | Positioned text to structured invoice rows, with a rows-vs-total check |
| `engine.js` | Contract checks, credit memos, client billing, data problems, template filling |
| `data/rules.js` | Contract terms |
| `data/diesel.js` | EIA monthly Gulf Coast No 2 Diesel Retail Prices, with source and pull date |
| `data/invoices/` | The pack's PDFs, read through the same code path as an upload. `manifest.json` lists them |

No invoice figures are typed into the code. Invoices never leave the browser: every library, including the OCR model, is served from `vendor/`.

## Independent check
`python3 test/verify.py` (needs `pdftotext`) re-derives the PDF total and the freight, escalator and demurrage disputes without using any of the tool's code. The storage dispute needs a cross-document check and is covered by the tool only.

## Limits
- Parsing is built for Pelican's four invoice layouts. A row it cannot read is flagged and counted as "cannot check".
- Months with no saved diesel price show "cannot check" until the price is entered on screen.
- Uploads last for the browser session.


## Human sign-off and the decision log

The tool recommends and a person decides. Nothing is paid, billed or sent by the tool.

- **Your decision** column on every disputed line: Approve dispute, Hold (need info), or Pay anyway (a reason is required). Decisions are recorded with a time and a reviewer name. They do not change the contract-based numbers.
- **Download decision log (CSV)** gives the audit trail: invoice, line, amounts, the tool's finding, the reviewer's decision and note.
- **Draft dispute note** on each invoice with disputed lines writes a ready-to-edit email to the barge line. It leaves out lines that are on hold or marked pay anyway.
- **Self-check** strip: how many PDFs read cleanly (line items add up to the invoice total), how many came from a scan, and how many have no PDF and stay unknown.
- **How this tool is modelled** (collapsible, at the bottom): objects, links, rules, actions and guardrails.

The Export button and the template are unchanged.

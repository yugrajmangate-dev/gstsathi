# GSTSathi

A team of AI agents that closes an Indian small business's GST month. They read purchase invoices, match the books with GSTR-2B, check each rupee of input tax credit against the CGST Act, and draft follow-ups to suppliers in English, Hindi or Marathi. A person approves anything that leaves the business.

**Live demo:** [gstsathi.onrender.com](https://gstsathi.onrender.com) (free hosting, so the first load can take up to a minute) · **Walkthrough video:** [youtu.be/wCV45r6vCYo](https://youtu.be/wCV45r6vCYo)

![GSTSathi report for a sample month: eligible credit, credit at risk, blocked credit and the to-do list](docs/media/3-report.jpg)

## The problem

A GST-registered business in India can claim input tax credit (ITC) only for invoices its suppliers have reported in GSTR-1, which then appear in the buyer's GSTR-2B. Every month someone has to match the purchase register against GSTR-2B, chase suppliers who filed late, short or with the wrong invoice number, and keep blocked credits (Section 17(5)) and time-barred ones out of the claim. Small businesses do this by hand in Excel or pay an accountant to. Mistakes mean lost credit, interest or a notice.

## What it does

1. **Intake agent** reads invoice PDFs and photos with Gemini. Every field is then checked by rules: GSTIN format and check digit, who the invoice is billed to, place of supply (IGST against CGST + SGST), equal CGST and SGST, the tax rate for the invoice date, and the period. Anything doubtful goes to a person instead of the books.
2. **Reconciliation agent** matches the books with GSTR-2B: exact invoice numbers first, then typo-tolerant matches (same supplier, same amounts, dates within 3 days).
3. **Compliance agent** decides how much credit is eligible, at risk or blocked under Section 16(2)(aa), the 16(4) time limit, the 180-day payment rule (Rule 37) and Section 17(5), with sector exceptions.
4. **Follow-up agent** drafts one message per supplier whose filings hold back credit, in the supplier's language.
5. **Report**: what to claim in GSTR-3B, what to chase, what to leave out.

## Rules decide; the model reads and writes

| Task | Who decides |
|---|---|
| Reading an invoice PDF or photo | Gemini reads; rules check every field; doubtful invoices go to a person |
| Matching books with GSTR-2B | A deterministic two-pass matcher; the model never decides a match |
| Whether credit is eligible | Rules for Sections 16(2)(aa), 16(4), Rule 37 and 17(5) |
| Spotting blocked purchases that keyword rules miss | Gemini may suggest a 17(5) category; a suggestion can only move credit to "at risk" for a person to confirm, never block it |
| Supplier messages | Gemini drafts; a draft is used only if it names every invoice and is in the right script, otherwise a template; a person approves before anything is sent |

## Architecture

```mermaid
flowchart LR
  UI["Web UI (React)"] -->|JSON API| API["Node HTTP server"]
  API --> ORCH["Orchestrator: durable runs"]
  ORCH --> I["1 Intake agent"] --> R["2 Reconciliation agent"] --> C["3 Compliance agent"] --> F["4 Follow-up agent"] --> REP["5 Report"]
  I -. "reads files" .-> LLM[("Gemini")]
  C -. "17(5) suggestions" .-> LLM
  F -. "drafts" .-> LLM
  I --> RULES[["GST rules: GSTIN check digit, place of supply, rate slabs, ITC conditions"]]
  C --> RULES
  ORCH --> DB[("SQLite: runs, step outputs, audit trail, decisions")]
```

- **Explicit orchestration.** The month is a fixed graph of steps. Each step's output is stored in SQLite (built into Node), with an event for every step, model outcome, retry and human decision. That event log is the audit trail shown in the UI.
- **Failure handling in layers.** The Gemini client retries rate limits, server errors and network failures, waiting as long as Gemini asks (up to 20 s). The orchestrator then retries the step with exponential backoff. A failed run resumes at the failed step and reuses finished steps, also after a server restart. Each agent has a safe fallback when the model fails for good: the review queue, keyword rules only, or the template.
- **Untrusted model output.** Every model answer is coerced into a schema and checked by rules before it is used: an invoice whose GSTINs, amounts or tax rate do not add up goes to a person.
- **No runtime dependencies.** The server uses Node's built-in `http` and `node:sqlite`. React and esbuild are used only at build time.

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Evaluation

- **Reconciliation eval** (`npm run eval -- 42 521`): synthetic months with valid GSTINs, GST 2.0 rates and 7 labelled fault types, including twin invoices. The two-pass matcher scores 100%. The eval found a real bug in the first, single-pass version, which scored 91.9%.
- **Sample month, end to end**: a test runs all five agents on the sample month and checks every count, verdict and rupee total.
- **55 automated tests** (`npm test`) cover the rules, matcher, agents, orchestrator (retries, resume after a restart), importers, Gemini client and HTTP API.

## Try it

The sample month (Sahyadri Engineering Works, Pune, November 2026) hides a short-filed invoice, a mistyped invoice number, two invoices the supplier never filed, a misprinted GSTIN, an invoice billed to another business, a staff lunch and a box of festive hampers. Its three invoices still to be read are real PDF files, so the same month runs on Gemini or, without an API key, on a scripted offline model.

### Run locally

Needs Node 24 or later.

```bash
npm install
npm run build
npm start            # http://localhost:3000
```

To enable Gemini (needed for your own data), copy `.env.example` to `.env` and set `GEMINI_API_KEY` to a free key from Google AI Studio. For development, `npm run dev` builds the UI and restarts the server on changes. Checks: `npm test`, `npm run typecheck`, `npm run eval -- 42 521`.

### Use your own month

- **Purchase register (CSV).** Columns: Supplier GSTIN, Supplier name, Invoice no, Invoice date, Taxable value, IGST, CGST, SGST, and optionally Description, Paid on and Language (en, hi or mr). Column names are matched loosely, so exports with headers such as "GSTIN of Supplier", "Bill No" or "Central Tax" work. A template is linked from the upload form. Repeated invoices are skipped with a warning, since claiming them twice would double the credit.
- **GSTR-2B (JSON)** as downloaded from the GST portal. B2B invoices are reconciled. Credit notes, amendments and imports are reported but not yet reconciled.
- **Invoices to read**: up to 10 PDF, PNG, JPEG or WebP files of up to 5 MB each.

Uploaded data is kept for 24 hours, then deleted.

## API

| Method and path | What it does |
|---|---|
| `GET /api/health` | Which models are available |
| `GET /api/sample` | The sample month's data; `GET /api/sample/documents/:id` returns its PDFs |
| `GET /api/upload-info` | Upload limits and business types |
| `GET /api/templates/purchase-register.csv` | A purchase register template |
| `POST /api/runs` | Starts a run: `{ "dataset": "sample", "model": "scripted" \| "gemini" }`, or your own data with `"dataset": "upload"` |
| `GET /api/runs/:id` | Run status, step records, agent outputs and decisions |
| `GET /api/runs/:id/progress?after=N` | Step status and audit events after event N, for live updates |
| `GET /api/runs/:id/documents/:docId` | An invoice file from the run |
| `POST /api/runs/:id/resume` | Resumes a failed or interrupted run at the failed step |
| `POST /api/runs/:id/follow-ups/:gstin` | `{ "action": "approve" \| "reject" }`, recorded in the audit trail |

## Deploy

`render.yaml` describes a Render web service: build with `npm ci --include=dev && npm run build`, start with `npm start`, health check `/api/health`. Set `GEMINI_API_KEY` in the Render dashboard. On a public deployment, Gemini runs are capped per visitor and per day (`LIVE_RUNS_PER_IP_PER_HOUR`, `LIVE_RUNS_PER_DAY`) to protect the free quota. Free Render instances lose the SQLite file when they restart, which is fine for a demo; for real use, point `DATABASE_PATH` at a persistent disk.

## Project layout

| Folder | Contents |
|---|---|
| `src/core` | GSTIN validation, the matcher, GST rules |
| `src/agents` | Intake, compliance and follow-up agents |
| `src/orchestrator`, `src/pipeline` | Durable step runner and the monthly graph |
| `src/llm` | Gemini client and the model interface |
| `src/io` | Purchase register CSV and GSTR-2B importers |
| `src/demo` | Sample month, PDF writer and scripted offline model |
| `src/server` | HTTP API |
| `src/eval` | Synthetic data and the reconciliation eval |
| `web/src` | Web UI |
| `test` | Automated tests |

## Limitations

- B2B invoices only for now: credit notes, amendments, imports and ISD credits are reported, not reconciled.
- GSTR-2B JSON layouts vary between downloads. The importer accepts the known variants and reports anything it skips; it has been tested with files in the portal's format, not yet with a real download.
- The rules reflect the law as of December 2026, including the GST 2.0 rates. GSTSathi is decision support, not legal or tax advice.

## License

MIT, see [LICENSE](LICENSE).

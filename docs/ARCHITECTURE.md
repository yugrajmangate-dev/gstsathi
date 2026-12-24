# GSTSathi architecture

Indian small businesses must match their purchase invoices ("books") with GSTR-2B every month to claim input tax credit (ITC). Mismatches block credit and cost cash. GSTSathi runs that monthly close with a team of agents around a deterministic core that never guesses. Overview and setup: README.md.

## Agents (each has one job and named tools)
1. **Intake agent** (`src/agents/intake.ts`): the model reads each invoice image or PDF into a JSON schema. Its output is coerced, never trusted, then checked by rules: supplier GSTIN check digit, buyer GSTIN, place of supply (IGST vs CGST + SGST), CGST = SGST, tax rate against the slab table for the invoice date, period and future dates. Errors or confidence under 0.8 go to a human review queue. A file the model rejects (a permanent error) also goes to the review queue instead of failing the month.
2. **Reconciliation agent** (`src/core/reconcile.ts`): deterministic two-pass matcher. Exact invoice numbers first, then typo-tolerant matches (same supplier and amounts, dates within 3 days). The model never decides a match.
3. **Compliance agent** (`src/agents/compliance.ts`, rules in `src/core/rules.ts`): GSTR-2B presence (Section 16(2)(aa)), the 30 November time limit (16(4)), the 180-day payment rule (Rule 37) and blocked credits (17(5)) with sector exceptions. For purchases the rules do not recognise, the model may suggest a 17(5) category; a suggestion only moves credit to "at risk" for a person to confirm, it never blocks credit.
4. **Follow-up agent** (`src/agents/followup.ts`): one draft per supplier in English, Hindi or Marathi. A model draft is kept only if it names every invoice and, for Hindi or Marathi, is mostly in Devanagari (the model is asked once more if not); otherwise a plain template is used. Drafts wait for a person to approve or reject them; decisions are stored and logged.
5. **Report** (`buildReport` in `src/pipeline/month.ts`): totals and the actions to take: review queue, invoices in GSTR-2B but not in the books, follow-ups to send, AI-flagged purchases to confirm, blocked credit, eligible credit to claim.

## Orchestrator (`src/orchestrator/`, `src/pipeline/month.ts`)
Explicit graph: intake → reconcile → compliance → follow-up → report. SQLite (built into Node) stores runs, step outputs, an event trail, run metadata and human decisions. Only retryable model errors (429, 5xx, network) are retried, with exponential backoff. Re-running a failed run resumes at the failed step: finished steps are reused, also after a restart. On start, the server resumes runs a restart interrupted.

## Model access (`src/llm/provider.ts`)
`LlmProvider` has one method, `json(request)`, with a JSON Schema for the answer. `GeminiProvider` calls the REST API (`responseJsonSchema`, temperature 0, 90 s timeout) and retries 429/5xx/network errors itself, honouring Gemini's `retryDelay` up to 20 s; longer waits (such as a daily quota) fail fast as retryable, so the orchestrator decides. Invalid or blocked answers are permanent errors: at temperature 0 a retry repeats them, and each agent has a fallback. `ScriptedProvider` (`src/demo/scripted.ts`) answers for the sample month offline; `MockProvider` serves the tests.

## Data in (`src/io/`)
- `books.ts`: purchase register CSV. Loose header matching (Tally/Excel names), Indian date formats, amounts with ₹ and lakh grouping, duplicate invoices skipped with a warning, invalid GSTINs warned, optional description, payment date and supplier language columns.
- `gstr2b.ts`: GSTR-2B JSON from the portal (`data.docdata.b2b`; invoice totals as `txval/igst/cgst/sgst` or `iamt/camt/samt`, or item rows) or a plain list. Warns about sections not reconciled yet (credit notes, amendments, imports) and about invoices marked ITC-unavailable or reverse charge.

## Sample month (`src/demo/`)
A Pune manufacturer's November 2026: 15 invoices in the books, 16 in GSTR-2B, 3 invoice PDFs to read, with one of each kind of problem. `pdf.ts` is a dependency-free PDF writer (Helvetica, text, lines, rectangles); `invoice.ts` lays out a GST tax invoice. Because the invoices are real PDFs, the same month runs on Gemini. The scripted model fails the first follow-up draft with a simulated 429 so the demo shows a retry.

## HTTP API and UI (`src/server/`, `web/src/`)
`node:http` server with a small router: start runs (sample or upload), poll progress by event id, fetch the full run view, serve invoice files, resume, approve or reject follow-ups, and serve the built UI. Runs execute in the background in the same process; the UI polls every 0.6 s while a run is active. The React UI shows the agents as a live pipeline, the credit totals and actions, follow-up cards (approve, copy, open in email once approved), invoice previews next to the extracted fields and findings, and the audit trail.

Safety for a public demo: uploads are checked by declared type and file signature and size-limited; POSTs must be JSON (a cross-site form cannot send it); the page has a strict Content Security Policy; static paths cannot leave the `public` folder; there is no endpoint that lists runs and run ids are random UUIDs; runs are deleted after 24 hours; Gemini runs are capped per visitor and per day.

## Evals (`src/eval/`, `npm run eval`)
Synthetic months with valid GSTINs, GST 2.0 rates and 7 labelled fault types, including twin invoices. The eval caught a real matching-order bug: the single-pass matcher scored 91.9% (seed 42, 521 cases), the two-pass matcher 100%. The sample month test checks the whole pipeline's output. Next: extraction accuracy on the sample PDFs (and photos of them) with Gemini.

## Stack and build
TypeScript on Node 24+, SQLite built in, no runtime dependencies. esbuild bundles the UI (`public/assets/`) and the server (`dist/server.js`); `npm start` runs plain Node. Deployment: Render (`render.yaml`).

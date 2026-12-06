# GSTSathi architecture

Indian small businesses must match their purchase invoices ("books") with GSTR-2B every month to claim input tax credit (ITC). Mismatches block credit and cost cash. GSTSathi runs that monthly close with a team of agents and a deterministic core that never guesses.

## Agents (explicit roles, explicit tools)
1. **Intake agent**: invoice PDFs/photos → structured invoices via Gemini vision, validated against a schema. Checks: GSTIN check digit, tax math (taxable value × rate), place of supply (IGST vs CGST+SGST from state codes), tax period. Low-confidence fields go to a review queue.
2. **Reconciliation agent**: calls `reconcile()` (deterministic, `src/core/reconcile.ts`); the LLM only explains results, it never invents matches.
3. **Compliance agent**: blocked credits under Section 17(5) (keyword rules + LLM classification of line items), time limits, supplier filing status → ITC eligible / at risk / blocked, each with a reason.
4. **Follow-up agent**: drafts supplier messages in English, Hindi or Marathi for missing or mismatched invoices. A human approves before anything is sent.

## Orchestrator
Explicit graph: intake → validate → reconcile → compliance → follow-up → report. Run state persisted (SQLite) with per-step logs, retries with backoff and idempotent steps; every tool call is logged as an audit trail.

## Evals
Synthetic dataset with injected errors (typos, wrong GSTIN, short-filed amounts, missing filings) to measure extraction accuracy and reconciliation precision/recall; runs with the tests.

## Stack
TypeScript on Node, Fastify API, React (Vite) UI, SQLite, Gemini behind a provider interface. Deploy on Render or Vercel.

# GSTSathi architecture

Indian small businesses must match their purchase invoices ("books") with GSTR-2B every month to claim input tax credit (ITC). Mismatches block credit and cost cash. GSTSathi runs that monthly close with a team of agents around a deterministic core that never guesses.

## Agents (each has one job and named tools)
1. **Intake agent** (`src/agents/intake.ts`): the model reads each invoice image or PDF into a JSON schema. Its output is coerced, never trusted, then checked by rules: supplier GSTIN check digit, buyer GSTIN, place of supply (IGST vs CGST + SGST), CGST = SGST, tax rate against the slab table for the invoice date, period and future dates. Errors or confidence under 0.8 go to a human review queue.
2. **Reconciliation agent** (`src/core/reconcile.ts`): deterministic two-pass matcher. Exact invoice numbers first, then typo-tolerant matches (same supplier and amounts, dates within 3 days). The model never decides a match.
3. **Compliance agent** (`src/agents/compliance.ts`, rules in `src/core/rules.ts`): GSTR-2B presence (Section 16(2)(aa)), the 30 November time limit (16(4)), the 180-day payment rule (Rule 37) and blocked credits (17(5)) with sector exceptions. For purchases the rules do not recognise, the model may suggest a 17(5) category; a suggestion only moves credit to "at risk" for a person to confirm, it never blocks credit.
4. **Follow-up agent** (`src/agents/followup.ts`): one draft per supplier in English, Hindi or Marathi. A model draft is kept only if it names every invoice; otherwise a plain template is used. Drafts wait for a person to approve them.

## Orchestrator (`src/orchestrator/`, `src/pipeline/month.ts`)
Explicit graph: intake → reconcile → compliance → follow-up → report. SQLite (built into Node) stores runs, step outputs and an event trail. Only retryable model errors (429, 5xx) are retried, with exponential backoff. Re-running a failed run resumes at the failed step: finished steps are reused, also after a restart.

## Evals (`src/eval/`, `npm run eval`)
Synthetic months with valid GSTINs, GST 2.0 rates and 7 labelled fault types, including twin invoices. The eval caught a real matching-order bug: the single-pass matcher scored 91.9% (seed 42, 521 cases), the two-pass matcher 100%. Next: rendered invoice images with known values, to score extraction end to end.

## Stack
TypeScript on Node 24+, SQLite built in, Gemini via REST behind `LlmProvider` (`MockProvider` for tests and the offline demo). Planned: HTTP API + React UI, deployed on Render.

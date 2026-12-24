# Devpost submission draft (Zyrelyx Global AI Hackathon)

Live demo: https://gstsathi.onrender.com

Fields still open: YouTube link, repository link, final review by the entrant. Check scene 3's Gemini claims (GSTIN finding, hampers suggestion) against the first real Gemini run.

- **Project name:** GSTSathi
- **Tagline:** A team of AI agents that closes an Indian small business's GST month: reads invoices, reconciles GSTR-2B, applies the ITC rules and drafts supplier follow-ups in their language.
- **Built with:** typescript, node.js, gemini, sqlite, react, esbuild, render

## Inspiration
India has more than a crore GST-registered businesses, most of them small. Every month each one must match its purchase register with GSTR-2B to claim input tax credit. Late, short or mistyped supplier filings block credit, and some purchases are never claimable under Section 17(5). Owners do this in Excel or pay an accountant, and mistakes cost cash, interest or a notice.

## What it does
GSTSathi runs the monthly close with five steps:
1. **Intake agent**: Gemini reads invoice PDFs and photos into a schema; rules then check every field (GSTIN check digit, billed-to GSTIN, place of supply, CGST = SGST, the rate for that date). Doubtful invoices go to a review queue.
2. **Reconciliation agent**: a deterministic two-pass matcher (exact numbers, then typo-tolerant), so the model never decides a match.
3. **Compliance agent**: Sections 16(2)(aa), 16(4), Rule 37 and 17(5) with sector exceptions decide each rupee. Gemini may suggest a blocked category the keywords missed, which only moves credit to "at risk" for a person to confirm.
4. **Follow-up agent**: one message per supplier in English, Hindi or Marathi. A draft is used only if it names every invoice and, for Hindi or Marathi, is in Devanagari; a person approves before anything is sent.
5. **Report**: what to claim in GSTR-3B, what to chase, what to leave out.

Anyone can try a realistic sample month without an API key (scripted offline model), or upload their own purchase register CSV and GSTR-2B JSON.

## How we built it
- **Orchestration**: an explicit graph with durable runs in SQLite (built into Node): step outputs, an audit trail of every step, model outcome, retry and human decision. A failed run resumes at the failed step, also after a restart.
- **Failure handling in layers**: the Gemini client retries 429, 5xx and network errors, honouring Gemini's retry delay; the orchestrator retries steps with backoff; each agent has a safe fallback when the model fails for good.
- **Untrusted model output**: every answer is coerced into a schema and checked by rules before use.
- **Evaluation**: synthetic months with valid GSTINs, GST 2.0 rates and 7 labelled fault types. The eval caught a matching-order bug (91.9% to 100% after the fix); 55 automated tests.
- **Zero runtime dependencies**: Node's HTTP server and SQLite; React and esbuild only at build time. The sample invoices are real PDFs from a small PDF writer, so the same month runs on Gemini.
- **Public demo safety**: rationed Gemini runs, 24-hour retention, upload signature checks, JSON-only POSTs, strict Content Security Policy.

## Challenges we ran into
- Matching order: a greedy single pass paired twin invoices wrongly; the eval exposed it and a two-pass matcher fixed it.
- Keeping the model away from money decisions while still using it where it helps (reading, suggesting, writing).
- GSTR-2B JSON layouts vary; the importer accepts the known variants and reports what it skips.

## Accomplishments that we're proud of
A system a small business could actually trust: every rupee decision is explainable by a rule, every model output is checked, and nothing leaves without approval.

## What we learned
Agents are most reliable when each has one job, a strict output schema, and a deterministic check after it.

## What's next for GSTSathi
Credit notes and amendments, WhatsApp delivery of approved follow-ups, Tally export, and multi-month tracking of supplier compliance.

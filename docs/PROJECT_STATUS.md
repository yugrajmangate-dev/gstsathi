# Status: 2-zyrelyx-ai-agents (GSTSathi)

Submit by Wed Dec 30 (deadline Thu Dec 31, 8:45 PM IST). Design: docs/ARCHITECTURE.md.

## Done
- 2026-12-07: registration form prefilled (user ticks 2 boxes + Register).
- 2026-12-07: core: GSTIN validation, two-pass reconciliation, GST rules (dated rate slabs, invoice validation, ITC eligibility under 16(2)(aa), 16(4), Rule 37, 17(5)).
- 2026-12-07: agents (intake, compliance, follow-up), Gemini + mock providers, SQLite run store, orchestrator with retries and resume, the monthly pipeline.
- 2026-12-07: eval with 7 fault types; 100% on seeds 1, 42, 2026 (it scores the old single-pass matcher at 91.9%).
- Tests: 28 passing (`npm test`), `npm run typecheck` clean.

## Waiting on user
- Free Gemini API key from Google AI Studio, saved by you in `.env` as `GEMINI_API_KEY=...` (any time now; it lets me test real extraction early).
- Render account (free) for the live deployment.

## Next (me)
1. HTTP API (upload invoices + GSTR-2B JSON, start run, run status and audit trail, approve follow-ups) and a React UI with an offline demo mode.
2. Verify Gemini on real invoice images (`responseJsonSchema`, model name); extraction eval on rendered invoices.
3. Deploy, README with setup, architecture diagram, demo video script.

# Status: 2-zyrelyx-ai-agents (GSTSathi)

Submit by Wed Dec 30 (deadline Thu Dec 31, 8:45 PM IST). Design: docs/ARCHITECTURE.md.

## Done
- 2026-12-07: registration form prefilled (user ticks 2 boxes + Register).
- 2026-12-07: TypeScript project; `src/core/gstin.ts` (format + mod-36 check digit, verified on 27AAPFU0939F1ZV) and `src/core/reconcile.ts` (matched / amount / date / probable / missing both ways, ITC totals). 7 tests passing (`npm test`), `npm run typecheck` clean.

## Waiting on user
- Gemini API key in `.env` (GEMINI_API_KEY), Vercel or Render account (calendar: Dec 14, earlier is better).

## Next (me)
1. Synthetic dataset generator + eval script (precision/recall).
2. Provider interface + Gemini vision extraction with schema validation (mock provider for tests).
3. Orchestrator graph with SQLite run state, step logs, retries.
4. Compliance rules (17(5) blocked credits), follow-up drafts, Fastify API, React UI, deploy.

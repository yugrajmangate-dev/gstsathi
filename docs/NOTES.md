# Notes: 2-zyrelyx-ai-agents

Decisions, requirements and lessons go here.

## Log
- 2026-12-07: fuzzy matching tightened after a failing test: same supplier + same amounts + dates within 3 days + 1 edit (short numbers) or 2 (long). Prevents pairing monthly bills with identical amounts.
- 2026-12-07: the eval is a regression check for the deterministic matcher: its faults are the ones the matcher was designed for, so 100% is expected, not a claim about real data. It becomes a real quality measure once Gemini extraction is in the loop (render invoices with known values, score field accuracy end to end).

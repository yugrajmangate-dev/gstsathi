# Notes: 2-zyrelyx-ai-agents

Decisions, requirements and lessons go here.

## Log
- 2026-12-07: fuzzy matching tightened after a failing test: same supplier + same amounts + dates within 3 days + 1 edit (short numbers) or 2 (long). Prevents pairing monthly bills with identical amounts.
- 2026-12-07: the eval is a regression check for the deterministic matcher: its faults are the ones the matcher was designed for, so 100% is expected, not a claim about real data. It becomes a real quality measure once Gemini extraction is in the loop (render invoices with known values, score field accuracy end to end).
- 2026-12-07: GST rules follow GST 2.0: slabs 0/5/18/40% from 22 Sep 2025 (12% and 28% retired; 28% kept for tobacco until 1 Feb 2026), plus 0.25% and 3% special rates. Rates are a dated table, so older invoices validate against the old slabs. Sources (secondary, to confirm against CBIC notifications): https://cleartax.in/s/gst-rates, https://tallysolutions.com/gst/new-gst-rate-structure/, https://busy.in/gst/gst-section-16-4-itc-time-limit-2026/, https://www.grantthornton.in/en/insights/articles/whats-changing-with-the-180-day-itc-reversal-rule-under-gst/
- 2026-12-07: matching-order bug: a single pass let a typo match (DL/76 -> DL/77) take an invoice that a later book entry matched exactly, so a correctly filed invoice looked missing. Fixed with two passes (exact first). Regression test added, and a twin-invoice fault type in the eval: old matcher 91.9%, new 100% (seed 42).
- 2026-12-07: design rules for the model: output is coerced and validated, never trusted; it never decides a match; a 17(5) suggestion can only move credit to "at risk"; a follow-up draft must name every invoice or the template is used. Only 429/5xx errors are retried.
- 2026-12-07: run state uses node:sqlite (no dependency). Gemini model defaults to the `gemini-flash-latest` alias; confirm the model list and `responseJsonSchema` support once a key is available.

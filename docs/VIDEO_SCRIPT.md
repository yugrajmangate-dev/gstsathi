# Technical walkthrough video script (target 4 to 5 minutes)

Judging weights: architecture and engineering depth 35%, innovation 25%, real-world utility and scalability 25%, execution and demo 15%. The script spends most time on how the agents work and fail safely. Narration in quotes; read it in your own words.

## Before recording
- Live site open (Render URL), or `npm run build && npm start` locally with GEMINI_API_KEY set.
- Second tab: the GitHub repository at README.md (architecture diagram).
- Terminal at the project folder, font 18, for scene 6.
- Do one practice run on Gemini so the model is warm.

## 1. The problem (0:00 to 0:30)
Screen: home page.
"Every month, an Indian small business has to match its purchase invoices with GSTR-2B to claim input tax credit. Suppliers file late, short, or with the wrong invoice number, and some purchases are blocked by law. Most owners do this by hand in Excel or pay an accountant. GSTSathi does the monthly close with a team of AI agents, and a person approves anything that leaves the business."

## 2. Run the month (0:30 to 1:30)
Screen: click "Run on Gemini" for the sample month.
"This is a real month for a Pune manufacturer: 15 invoices in the books, 16 in GSTR-2B, and three invoice PDFs that have not been entered yet."
Point at the pipeline as each agent lights up.
"The intake agent reads the PDFs with Gemini. Every field is then checked by rules: the GSTIN check digit, who the invoice is billed to, place of supply, and the tax rate for that date. The reconciliation agent matches books with GSTR-2B. The compliance agent decides, rupee by rupee, what is eligible under Sections 16 and 17(5). The follow-up agent drafts messages to suppliers."

## 3. Results (1:30 to 2:30)
Screen: totals and "What to do now".
"Eligible: one lakh seventeen thousand, safe to claim. At risk: twenty-nine thousand, waiting on suppliers. Blocked: seven hundred rupees, a staff lunch, which Section 17(5) blocks."
Screen: Invoices read tab, scroll to Vishwakarma Hardware.
"The model read this invoice confidently, but the supplier's GSTIN fails its check digit, so it goes to a person instead of the books. Rules decide; the model only reads."
Screen: Credit check tab, the Diwali hampers row.
"Keyword rules did not catch 'Diwali hampers for distributors'. Gemini suggested it may be a gift under 17(5). A suggestion can only move credit to 'at risk' for a person to confirm; it can never block credit on its own."

## 4. Follow-ups and approval (2:30 to 3:10)
Screen: Follow-ups tab; a Marathi draft and a Hindi draft.
"Each supplier gets one message in their language. A draft is used only if it names every invoice; otherwise a template is used. Nothing is sent until a person approves it."
Click Approve on one; then "Open in email" becomes available.

## 5. Failure handling (3:10 to 4:00)
Screen: Audit trail tab of a run on the offline model (it always simulates one rate limit; start it before recording).
"Everything is recorded: every step, model call, retry and human decision. In this run the follow-up step was rate-limited; it retried with backoff and finished."
Screen: README architecture diagram.
"The orchestrator is an explicit graph with durable state in SQLite. The Gemini client retries rate limits and server errors, honouring the delay Gemini asks for. If a step still fails, the run stops and can be resumed at that step, even after a server restart, reusing the work already done. And if the model fails for good, each agent falls back safely: the review queue, keyword rules only, or a template."

## 6. Evaluation and engineering (4:00 to 4:40)
Screen: Terminal: `npm run eval -- 42 521`, then `npm test`.
"The matcher is evaluated on synthetic months with seven kinds of real-world faults. The first version scored 91.9%; the eval found a matching-order bug, and the two-pass matcher now scores 100%. Fifty-three tests cover the rules, agents, orchestrator, importers and API. The server has no runtime dependencies: Node's own HTTP server and SQLite."

## 7. Close (4:40 to 5:00)
"GSTSathi: close your GST month in minutes, not days. Try the sample month on the live site, or upload your own purchase register and GSTR-2B."

## After recording
Upload to YouTube (Public or Unlisted per the rules) and send me the link.

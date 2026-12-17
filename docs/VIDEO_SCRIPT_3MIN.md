# Short demo video script (target 2:45, limit 3:00)

For SLAY HACKS and GenHacks: GenHacks allows up to 3 minutes, and both judge the demo itself more than the architecture.
Zyrelyx keeps the longer technical walkthrough in docs/VIDEO_SCRIPT.md (architecture is 35% of its score).
Recorded on the live site https://gstsathi.onrender.com. Narration is in quotes; read it in your own words. Stop at 3:00.

## Before recording
- Open the live site 5 minutes early and run the sample month once, so the server is awake and Gemini is warm.
- Second tab: the GitHub README at the architecture diagram.
- Do one practice run with a timer. If it goes over 3:00, shorten scene 3's narration first.

## 1. The problem (0:00 to 0:20)
Screen: home page.
"Every month, an Indian small business has to match its purchase invoices with GSTR-2B to claim tax credit. Suppliers file late or wrong, and owners do it by hand in Excel. GSTSathi closes the month with a team of AI agents, and a person approves anything that leaves the business."

## 2. Run the month (0:20 to 1:05)
Screen: click "Run on Gemini" for the sample month.
"This is a real month for a Pune manufacturer: 15 invoices in the books, 16 in GSTR-2B, and three PDFs not entered yet."
Point at the pipeline as each agent lights up.
"The intake agent reads the PDFs with Gemini, and rules check every field. The reconciliation agent matches books with GSTR-2B. The compliance agent applies the credit rules. The follow-up agent drafts messages to suppliers."

## 3. Results (1:05 to 1:55)
Screen: totals.
"Eligible: one lakh seventeen thousand, safe to claim. At risk: twenty-nine thousand, waiting on suppliers. Blocked: seven hundred rupees, a staff lunch, which the law blocks."
Screen: Invoices read tab, Vishwakarma Hardware.
"The model read this invoice confidently, but the supplier's GSTIN fails its check digit, so it goes to a person. Rules decide; the model only reads."
Screen: Credit check tab, the Diwali hampers row.
"Gemini flagged these hampers as a possible gift. A model suggestion can only mark credit 'at risk' for a person to confirm; it never blocks credit on its own."

## 4. Follow-ups and approval (1:55 to 2:25)
Screen: Follow-ups tab; a Marathi draft and a Hindi draft.
"Each supplier gets one message in their own language. Nothing is sent until a person approves it."
Click Approve on one.

## 5. How it is built (2:25 to 2:50)
Screen: README architecture diagram.
"Under the hood: an orchestrator with durable state in SQLite, retries and resume if a step fails, and a safe fallback for every agent. The matcher scores 100% on our fault-injected test months, with 53 tests. GSTSathi: close your GST month in minutes, not days."

## After recording
- Upload to YouTube as Public, embedding on, title "GSTSathi: AI agents that close your GST month".
- Check the link in a private window, then send it to me: it goes into the SLAY HACKS and GenHacks entries.

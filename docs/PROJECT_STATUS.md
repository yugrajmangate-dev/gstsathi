# Status: 2-zyrelyx-ai-agents (GSTSathi)

Submit by Wed Dec 30 (deadline Thu Dec 31, 8:45 PM IST). Overview and setup: README.md. Design: docs/ARCHITECTURE.md.

## Done
- 2026-12-07: core: GSTIN validation, two-pass reconciliation, GST rules (dated rate slabs, invoice validation, ITC eligibility under 16(2)(aa), 16(4), Rule 37, 17(5)).
- 2026-12-07: agents (intake, compliance, follow-up), Gemini + mock providers, SQLite run store, orchestrator with retries and resume, the monthly pipeline.
- 2026-12-07: eval with 7 fault types; 100% on seeds 1, 42, 2026 (it scores the old single-pass matcher at 91.9%).
- 2026-12-08: registered on Devpost (listed under "Your hackathons"; solo).
- 2026-12-08: sample month (Sahyadri Engineering Works, Nov 2026) with 3 real PDF invoices from a dependency-free PDF writer; scripted offline model with Marathi, Hindi and English drafts and one simulated 429.
- 2026-12-08: importers: purchase register CSV (loose column names, duplicates skipped) and GSTR-2B JSON (portal layouts or a plain list).
- 2026-12-08: Gemini client: own retries honouring retryDelay, timeouts, permanent errors for invalid answers; intake sends files the model rejects to review; report adds actions for invoices missing from the books and AI-flagged purchases.
- 2026-12-08: HTTP API (node:http) and React UI: live pipeline, totals and actions, follow-up approvals, invoice previews, audit trail, resume. Checked in Chrome on the built app: full sample run, approval, previews; no console errors or CSP violations.
- 2026-12-08: README (problem, architecture diagram, setup, API, limits), render.yaml (Node 26), .env.example, MIT LICENSE (package.json already declared MIT).
- 2026-12-08: deploy rehearsal: fresh clone, `npm ci --include=dev && npm run build && npm start` with default paths; the sample run through the API gave the expected totals (₹1,17,531 eligible, ₹29,280 at risk, ₹700 blocked, 4 follow-ups). The Linux esbuild binary is in the lockfile.
- Checks on 2026-12-08: 53 tests pass (`npm test`), `npm run typecheck` clean (server and web), `npm run build` OK, eval 100% (seed 42 with 521 cases, seed 2026 with 300).

## Waiting on user
- Demo video by Dec 24, then the final Devpost review and submit.

- 2026-12-08: walkthrough video script (docs/VIDEO_SCRIPT.md, 5 minutes, weighted to architecture and failure handling) and Devpost text (docs/SUBMISSION.md). Check the scene 3 Gemini claims against the first real Gemini run.

## Next (me)
1. With the key: run the sample month on Gemini; confirm `gemini-flash-latest` and `responseJsonSchema`; extraction eval on the sample PDFs and on photos of them.
2. Done 2026-12-14: deployed to Render, live link in README.
3. Test the GSTR-2B importer with a real portal download (an anonymised one).
4. Demo video script, an architecture image for Devpost, submission text.

## Known gaps
- Credit notes, amendments, imports and ISD are reported, not reconciled.
- On Render's free tier the SQLite file is lost on restart (fine for the demo).

- 2026-12-10: Devpost draft "GSTSathi" filled (overview, story with architecture and setup, tags, repo link) and docs/GSTSathi-architecture-and-setup.pdf uploaded as the required file. Not submitted. Still open: live Render link (add to Try it out and story), YouTube video, terms tick, final submit.
- 2026-12-10: screenshots of the app (home, running, report, follow-ups) taken from a local run of the sample month, plus a 3:2 cover; uploaded to the Devpost thumbnail and gallery with captions, saved. Images in docs/media; report screenshot in the README.
- 2026-12-14: first real Gemini run (key in .env). Sample month on gemini-flash-lite-latest: 36 s, every step first attempt, same totals as the scripted model (eligible 1,17,531, at risk 29,280, blocked 700), both faulty invoices sent to review, 4 drafts written by the model in English, Hindi and Marathi. Default model changed from gemini-flash-latest (227 s, 503s and a small free quota). Next: Render deploy, then the GSTSathi video by Dec 24; check photos of invoices, not only PDFs.
- 2026-12-14: live at https://gstsathi.onrender.com (Render free plan, Singapore). Checked through the live API: the sample month finishes on the scripted model in 8 s and on gemini-flash-lite-latest in 12 s, both with the expected totals (eligible 1,17,531, at risk 29,280, blocked 700, 4 drafts).
- 2026-12-17: SLAY HACKS and GenHacks entries created from the existing "GSTSathi" Devpost project (drafts, 3 of 5 steps: architecture PDF uploaded to both; GenHacks track "AI, Agentic Systems, Cybersecurity, and Dev Tools"). Left in both: video link, terms tick, Submit. GenHacks caps the video at 3 minutes, so docs/VIDEO_SCRIPT_3MIN.md (2:45) is for SLAY HACKS and GenHacks (record Dec 24); the 4-5 minute walkthrough in docs/VIDEO_SCRIPT.md stays for Zyrelyx (record Sun Dec 27). SLAY HACKS' finalization text still says Dec 7; the overview says the Devpost deadline (Dec 26, 3:30 AM IST) governs.
- 2026-12-24: 3-minute demo video for SLAY HACKS and GenHacks, made from a real Gemini run on the live site (captions, no voice): https://youtu.be/NLcWx066RT0 (Public, 2:53). Frames come from video/capture.mjs (its own headless Chrome over the DevTools protocol; video/ is git-ignored). Both Devpost entries now have the video link; only the terms tick and Submit are left (SLAY HACKS closes Sat Dec 26, 3:30 AM IST; GenHacks Sun Dec 27, 3:30 AM IST).
- Fixed on Dec 24 (was seen in 2 of the 3 runs recorded for the video): gemini-flash-lite sometimes writes Hindi or Marathi follow-ups in Latin script with typos ("GST Filding", "Novemeber"), or in English under a Marathi label. The draft check only makes sure every invoice is named. Now the prompt asks for Devanagari script, and a Hindi or Marathi draft must be at least half Devanagari letters (names, invoice numbers and GST terms not counted). If not, the model is asked once more, then the English template is used. 55/55 tests pass.
- 2026-12-24: SLAY HACKS and GenHacks submitted (the Devpost project page lists both under "Submitted to"). It is one Devpost project, so the video link is shared with the Zyrelyx draft. A voiced version (Mac text-to-speech voice Tara, en-IN, same slides retimed, 2:56) is at video/GSTSathi-demo-voice.mp4; not uploaded yet. Live check after the Devanagari fix: a Gemini run of the sample month on the live site gave all 4 drafts from the model, the 3 Hindi/Marathi ones in Devanagari on the first try.
- 2026-12-24 (evening): architecture and setup PDF refreshed (5 pages: live link, video, 55 tests, Devanagari check, real Gemini runs) and README's video link filled in. Zyrelyx still needs only the entrant's terms tick and Submit (by Wed Dec 30).
- 2026-12-24/25: the voiced video is public at https://youtu.be/wCV45r6vCYo and is the link on the shared Devpost project; the refreshed PDF was uploaded to the Zyrelyx entry's file field. Checked 2026-12-25: the Zyrelyx entry shows SUBMITTED (5/5 steps; submitted by the entrant). All three Devpost events for GSTSathi are now submitted: SLAY HACKS, GenHacks, Zyrelyx. The project can still be edited until Dec 31, 8:45 PM IST. The 4-5 minute walkthrough planned for Dec 27 is no longer needed.
- 2026-12-26: keep-awake workflow (.github/workflows/keep-awake.yml) pings https://gstsathi.onrender.com/api/health every 10 min from Dec 26 to Jan 8, 6 PM IST, the judging windows of SLAY HACKS, GenHacks and Zyrelyx, so judges don't wait for a cold start (measured 13 s). It stops by itself; about 330 Render hours over the two months, within the 750 a month free.
- 2026-12-27: check found gstsathi.onrender.com answering 502 (x-render-routing: no-deploy) for minutes while waking, and GitHub ran the keep-awake cron only ~7 times a day (5 of 7 failed on the 502). Fix: the server visits its own RENDER_EXTERNAL_URL/api/health every 10 min until KEEP_AWAKE_UNTIL (render.yaml: 2027-01-08T12:30:00Z = Jan 8, 6 PM IST), src/server/keepAwake.ts, 3 tests (58/58). The GitHub workflow stays as a backup and now retries for up to ~3 min instead of failing on the first 502.
- 2026-12-27 (8:30 PM): the self-visit did not work. After 25 minutes with no outside request (GitHub's job did not run), the service had gone to sleep and answered 502 no-deploy, although the server had logged that it would visit itself every 10 minutes. Render does not count a service's requests to itself. Code removed again (58 to 55 tests). Until an outside scheduler is set up (cron-job.org, needs the entrant's free account), this Mac pings it every 8 minutes while it is on; GitHub's job remains a backup.
- 2026-12-27 (11:10 PM): outside pinger live. cron-job.org (entrant's free account) calls /api/health every 5 minutes (Asia/Kolkata) until Jan 8, 2027, 6:00 PM IST, when the job expires by itself. First call 200 in 0.8 s. The Mac stopgap was stopped. Render showed 15.7 of 750 free hours used this month, so December is safe.

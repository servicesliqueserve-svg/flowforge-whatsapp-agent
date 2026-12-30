# FF-AI-003 — Webhook Reliability and Production Safety
Date: 2026-12-30. Local staging, not approved for deployment.

## Baseline and application
- PR #6 head: c73c79069380878b5bcddd28861487e820655e74.
- main (merged PR #4): 1d063dc6c49d0a38dc97723b462a2fe8967d44d6.
- Locally reconstructed PR #6 sources plus main's agent.js, package.json and README.md.
- This is a proposed patch against that combined baseline, not a remote merge.
- First merge current main into the PR #6 branch in an isolated worktree, review conflicts and confirm the baseline; then use git apply --check on the supplied patch before applying it. Review the diff and run the actual repository's full npm ci and npm test in an isolated non-production environment. No push/preview deploy until cost and authorization are confirmed.

## Controls
- Reject absent/empty verification token or missing challenge.
- Reject nonmatching phone metadata; reject mismatching business-account ID when configured; accept only WhatsApp messages events with required identifiers.
- Check signatures on the default Express route's case/trailing-slash variants.
- Claim message IDs before asynchronous calls, using a bounded process-local cache (7 days, 10,000 entries). At capacity skip rather than evict an unexpired ID.
- Default-deny outbound calls for model, WhatsApp (including read receipts), and onboarding. OUTBOUND_ENABLED=false and OUTBOUND_MAX_REQUESTS=0 are the approved zero-spend defaults. Enabling requires explicit permission; the nonzero limit is an attempt count, not a currency limit. It is shared only within one process and resets on restart. Confirm all services, instances, retries, API-provider billing, and host billing separately.
- Main's model-provider log remediation retained.

## Evidence
- Red run: 16 tests, 5 passed, 11 failures reproduced.
- Final dependency-free suite: 21 passed (17 FF-AI-003 tests + 4 security helper tests). Axios transport replaced with local fake; real source runs in isolated VM with no network imports.
- Initial offline dependency installation was blocked by uncached packages; a subsequent normal npm ci --ignore-scripts --no-audit --no-fund succeeded in an isolated copy (87 packages).
- Full npm test after installing dependencies: 25 passed; zero failures.
- Added actual loopback Express HTTP integration test with fully mocked Axios transport: signed handshake, unsigned/tampered rejection on route variants, wrong-phone isolation, concurrent duplicate suppression, outbound-off isolation, and /api/webhook returns 404 in the local Express app.
- Final complete npm test: **32 passed, zero failed** (including one parent HTTP test and six subtests). No live provider calls or actual credentials.
- Vercel team plan independently confirmed as Hobby; billing charge lookup returned costs_not_found, not a confirmed zero balance. Vercel restricts Hobby to personal/noncommercial use (https://vercel.com/legal/terms). Keep commercial deployment on hold; assess existing Railway/local hosting without purchasing anything.
- No real external requests or credentials in tests.

## Remaining release gates
- Durable, shared idempotency and quota store, transactional ingestion/outbox, retry/dead-letter strategy. Current in-memory dedup protects one process only; restart/parallel deployments can duplicate outcomes. Early acknowledgement and dropped events must be addressed before live use.
- Resolve actual callback /api/webhook vs source /webhook and confirm phone/WABA ownership, token validity, actual Meta version and live webhook mapping.
- Validate Railway and n8n endpoints/configuration without creating assets. Preserve R0.00 policy.
- Current production reference dpl_C8J8BhjxFMz3D86BwMXJHMevZbFL; older candidate dpl_25RLKshLdMZ3cyWWViKjutZJhNDL; preview dpl_D2K1q5AgSaq9zeAebobZbgekg2KH. Revalidate references before any change. Previous deployment is not automatically safe.
- Confirm authenticated, disabled-by-default onboarding in production; no live route test or mutation performed.
- Production, PR merge and paid calls remain HOLD.

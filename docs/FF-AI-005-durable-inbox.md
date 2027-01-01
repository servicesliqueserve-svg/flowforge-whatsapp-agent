# FF-AI-005 — durable inbox and guarded worker (staging only)

## Scope

Based on the locally reconstructed, validated FF-AI-004 tree (main PR #4 plus
PR #6 security changes). This patch is incremental to FF-AI-004, not a clean
patch against the remote main or PR #6. No production or GitHub write.

- A valid matching signed webhook is acknowledged only after a SQLite
  transaction commits the entire validated message batch. Unavailable storage,
  missing/mismatched encryption key, or capacity return HTTP 503; Meta can retry.
- The same ledger retains the existing attempt counter and legacy message
  digests. New inbox entries use AES-256-GCM authenticated encryption with a
  distinct deployment key; finished jobs retain a digest tombstone, not payload.
- Up to 10,000 inbox rows including tombstones. Full capacity fails closed;
  no automatic dedupe reset. Queue payloads expire after 24h on the next
  enqueue/lease maintenance pass, not by a guaranteed wall-clock deletion
  timer. Do not claim a production retention SLA.
- Worker is a single invocation and leases at most one item. Pre-dispatch
  process crashes reopen expired leases with bounded backoff and at most three
  leases. The attempt token fences stale workers. After dispatch begins, an
  uncertain provider outcome is held for review and never automatically replayed.
  No exactly-once external delivery guarantee; reconciliation still needed.
- Requires OUTBOUND_ENABLED=true, OUTBOUND_MAX_REQUESTS sufficient, and
  INBOX_WORKER_ENABLED=true before worker leases. Existing provider request
  reservation applies across channels. This is an attempt ceiling, not money
  metering. Zero remains the policy. No actual provider calls in tests.
- Worker can send a fallback if the model fails because existing agent behavior
  returns a fallback; it does not retry paid model calls automatically.

## Staging runbook

1. Backup existing volume/ledger through an approved method. Never reset the
   attempt counter or replace the existing database.
2. Supply a new random 32-byte hex inbox key via approved secret storage.
   The fingerprint binds the ledger to that key; key rotation requires an
   explicit migration. Synthetic staging keys only for synthetic data.
3. Run `node durable-inbox.js /data/forge-ledger.sqlite` once against the
   existing staging volume. It creates the inbox schema transactionally.
4. Set `INBOX_WORKER_ENABLED=false`, `OUTBOUND_ENABLED=false`,
   `OUTBOUND_MAX_REQUESTS=0`, `ONBOARDING_ENABLED=false`. Deploy in staging
   only. Keep Meta's production callback unchanged.
5. Send synthetic signed fixture to the private staging endpoint, inspect
   counts, restart and verify persistence. Check status 503 when storage or
   key unavailable; never send a real business message.
6. Worker entry point `node inbox-worker.js`. It requires no long-running
   poller; use an explicitly authorized orchestration runner to invoke it one
   job at a time. Do not expose an unauthenticated worker endpoint. For n8n,
   first validate credential-free staging reachability, then design a private
   authenticated trigger or controlled local runner; no workflow activation
   or customer data transmission in this change.
7. Production promotion requires separate approval, backup/rollback, a
   scheduled retention/maintenance mechanism and capacity planning, operational
   review/reconciliation, validated sender ID and WABA, Meta app publication
   requirements, callback and real credential validity, and strict spend gate.
   The prior deployment is not a safe substitute for these checks.

## Known limits

Single-host SQLite only; no distributed replicas, dedicated durable outbox or
external idempotency contract; no automated reconciliation, key rotation,
real Meta or model calls, monetary budget accounting or production permission
verification. Keep production on HOLD.

## Verified acceptance evidence (30 Dec 2026)

- The full Node test suite: 49 passed, 0 failed, both in the isolated
  development workspace and on FLOWFORGEI (Node 24).
- Actual n8n runtime smoke test: existing local n8n image was started as a
  disposable container with `--network none`, the FF-AI-005 source mounted
  read-only and a separate temporary n8n data directory. The inactive fixture
  workflow was imported into that disposable instance and executed once.
  Its signed synthetic HTTP request produced one persisted pending inbox
  record and zero reserved outbound attempts. Container was removed on exit.
  Existing n8n editor/health and readiness returned HTTP 200; its workflows
  and database were not changed.
- Production Railway configuration was read only. The existing main
  deployment remains sleeping. Credential names are visible, values redacted;
  token validity and actual WABA/phone match are not established. The last
  supplied Meta callback points to Vercel, which still lists that domain and
  a ready deployment. No callback change or live provider probe was performed.
- GitHub branch remains 12 commits ahead and 4 behind main
  (main observed SHA 1d063dc6c49d0a38dc97723b462a2fe8967d44d6). This
  incremental patch must be applied after FF-AI-004 on a controlled branch;
  no push or merge has occurred.
- FF-AI-004 Railway staging remains the deployed baseline. FF-AI-005 is
  validated locally, including real n8n, and has not yet been cloud-deployed.

> Historical checkpoint: the deployment and GitHub status above predate the later cloud migration and integrated review. See [FF-AI-006 production readiness](FF-AI-006-production-readiness.md) for the subsequent evidence and current HOLD decision.

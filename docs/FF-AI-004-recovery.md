# FF-AI-004 — Railway, n8n and durable safety recovery
2026-12-30 | local staging only | supersedes FF-AI-003 evidence where changed.

## Verified
- Workstation FLOWFORGEI: n8n /healthz and /healthz/readiness returned HTTP 200, status ok; running container flowforge-n8n, loopback 127.0.0.1:5678, restart unless-stopped, named volume flowforge-n8n-recovery-data mounted at /home/node/.n8n. No workflow run or config change.
- Existing callback /api/webhook and backend /webhook are routed to the same handlers in the staging candidate. Signature verification applies to both including Express path variants. Real local HTTP tests use simulated data, mock Axios and loopback only. Meta dashboard and live routing unchanged.
- Native SQLite durable ledger: atomic hashed message IDs, fixed maximum of 10,000 claims, atomic lifetime attempt counter, shared by local processes using the same file. Tests verify persistence across independent processes, concurrent attempts, missing/corrupt storage fails closed, and exclusive initialization.
- Full suite: 37 passed, zero failed on Node 24.24.0. No external provider requests.
- Railway connected by owner; actual project, billing, deployment, volume, and runtime still need independent verification. Do not claim live integration.

## Staging-only provisioning
Node 24 required. Choose an absolute path on an approved persistent disk, restrict permissions and backup outside source control; explicitly provision once using:
node durable-ledger.js /absolute/path/forge-ledger.sqlite

OUTBOUND_LEDGER_PATH must refer to that existing file. No auto-provision, reset, deletion or replacement. OUTBOUND_ENABLED=false and OUTBOUND_MAX_REQUESTS=0 remain default. No positive allowance without explicit spend approval. Missing or corrupt database blocks outbound operations. Request attempts including failures consume the lifetime cap; it is NOT a currency limit, does not account for provider pricing and does not reset automatically. Do not copy the DB to independent replicas or rely on network/shared filesystems without validating locking. For multiple hosts or serverless use existing verified PostgreSQL with atomic operations and durable outbox, not independent SQLite files. No writes to Supabase, n8n volume or Railway made.

Claim-before-send is at-most-once attempt behavior: failure after claiming can lose a reply. Acknowledgement precedes persistence; full transactional inbox/outbox, retries and dead-letter recovery remain release gates. At the claim cap the service stops accepting new messages for processing; retention/archival needs an approved plan. Existing model/session and HTTP authentication controls remain under review.

## Apply and rollback
This patch is complete against the locally reconstructed PR #6 + main combined baseline documented in FF-AI-003. Sync a worktree with current main, check patch applicability, run full suite with zero outbound enabled, verify Node 24 and approved persistent storage before deployment. Keep existing production aliases, callbacks and phone registrations unchanged. Remote branch push/merge remains on hold until deployment policy, billing and rollback are independently verified.

# FF-AI-006 — Production readiness review (no production authorization)

## Scope and evidence

- Branch base: `review/ff-ai-002-sync` at `3b00c2c8b043d46dddb7e42fea7a034574c93e03`, incorporating main at `1d063dc6c49d0a38dc97723b462a2fe8967d44d6`.
- Runtime source: validated FF-AI-005 archive SHA-256 `0fd7657810ff0248f25d58178a2b65e1b421ef3e483a5667dc8d87eef9580c75`. FF-AI-004 cumulative recovery incorporates FF-AI-003; FF-AI-005 adds the durable inbox.
- Retained the existing repository webhook/model test and adapted its mocked model success case to reserve one attempt in a temporary SQLite ledger. CI uses Node 24 to match package requirements. Environment example retains blank credentials and disables worker, onboarding and outbound requests. SQLite files and local environment variants are ignored.
- On FLOWFORGEI: clean dependency install (`npm ci --ignore-scripts --no-audit --no-fund`), 56/56 tests passed with outbound disabled except isolated mocked test cases.
- Existing private Railway staging FF-AI-005 deployment `9f3988c0-d33c-4119-8caf-a8af547fb92e`. Migration smoke preserved two legacy claims and one synthetic pending inbox record; usage counter zero; no provider calls. Same-volume backup is not a disaster-recovery copy.

## Production gates — HOLD

1. Reconcile the Meta phone-number ID and WABA mapping with the intended number (ending 7013 or 4812). Never infer identity from a display number or copy the synthetic staging configuration.
2. Confirm the existing Meta callback and credential validity without exposing secrets; confirm the required app mode, subscriptions and permissions.
3. Review complete code, CI, and integration results; no direct merge to main. The existing production service is GitHub-backed and must be preserved in place.
4. Obtain approval for an independently recoverable backup, production persistent volume and explicit ledger initialization/migration (no reset). Generate a distinct inbox key in approved secret storage. Keep `OUTBOUND_ENABLED=false`, `OUTBOUND_MAX_REQUESTS=0`, `INBOX_WORKER_ENABLED=false`, `ONBOARDING_ENABLED=false`.
5. Agree retention/deletion schedule and delivery reconciliation. Expiry is opportunistic; tombstones have a finite capacity; dispatching outcomes are quarantined rather than replayed. There is no exactly-once external delivery or monetary budget guarantee.
6. Define cutover and rollback, including database compatibility, existing production callback, deployment commit, health signals, backup verification and no automatic retry of ambiguous paid calls. Obtain separate authorization before changes, onboarding or live messages.

Do not merge Railway environments. Do not apply production settings or copy staging secrets. No paid infrastructure is authorized. Branch review does not authorize release.

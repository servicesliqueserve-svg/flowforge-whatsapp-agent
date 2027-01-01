#!/bin/sh
# Only intended for a disposable n8n container with --network none.
set -eu
export N8N_USER_FOLDER=/tmp/ffai005-n8n
export N8N_DIAGNOSTICS_ENABLED=false N8N_VERSION_NOTIFICATIONS_ENABLED=false N8N_TEMPLATES_ENABLED=false N8N_PERSONALIZATION_ENABLED=false
export OUTBOUND_ENABLED=false OUTBOUND_MAX_REQUESTS=0 INBOX_WORKER_ENABLED=false ONBOARDING_ENABLED=false
export OUTBOUND_LEDGER_PATH=/tmp/ffai005-ledger.sqlite
export INBOX_ENCRYPTION_KEY=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
export META_APP_SECRET=synthetic-n8n-signing-key WHATSAPP_VERIFY_TOKEN=synthetic-verify
export WHATSAPP_PHONE_NUMBER_ID=123456123 WHATSAPP_BUSINESS_ACCOUNT_ID=synthetic-waba
export WHATSAPP_ACCESS_TOKEN=synthetic-not-real META_MODEL_API_KEY=synthetic-not-real
cd /stage
node durable-ledger.js "$OUTBOUND_LEDGER_PATH"
node durable-inbox.js "$OUTBOUND_LEDGER_PATH"
node -e 'require("./index").listen(18005,"127.0.0.1")' &
app_pid=$!
trap 'kill "$app_pid" 2>/dev/null || true' EXIT
node -e '(async()=>{for(let i=0;i<30;i++){try{if((await fetch("http://127.0.0.1:18005/")).ok)return}catch{}await new Promise(r=>setTimeout(r,100))}process.exitCode=1})()'
n8n import:workflow --input=/stage/fixtures/ff-ai-005-n8n-smoke.json >/tmp/ffai005-import.log 2>&1 || { tail -20 /tmp/ffai005-import.log; exit 1; }
n8n execute --id=ffai005n8nsmoke --rawOutput >/tmp/ffai005-execute.log 2>&1 || { tail -25 /tmp/ffai005-execute.log; exit 1; }
node -e 'const assert=require("node:assert/strict"); const file=process.env.OUTBOUND_LEDGER_PATH; assert.equal(require("./durable-inbox").counts(file).pending,1); assert.equal(require("./durable-ledger").getUsed(file),0); console.log("FFAI005_N8N_SMOKE_PASS: one durable synthetic message; zero reserved outbound attempts")'

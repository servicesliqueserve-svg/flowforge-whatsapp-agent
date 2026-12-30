const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { once } = require("node:events");
const axios = require("axios");
const fs=require("node:fs"), os=require("node:os"), path=require("node:path");
const ledger=require("../durable-ledger");
const inbox=require("../durable-inbox");

test("real Express webhook boundary with fake Meta transport", async (t) => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"forge-http-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const ledgerPath=path.join(dir,"ledger.sqlite");
  ledger.initializeLedger(ledgerPath);
  inbox.migrate(ledgerPath);
  const vars = {
    OUTBOUND_LEDGER_PATH: ledgerPath,
    INBOX_WORKER_ENABLED: "true",
    INBOX_ENCRYPTION_KEY: "c".repeat(64),
    META_APP_SECRET: "synthetic-http-secret",
    WHATSAPP_VERIFY_TOKEN: "synthetic-http-verify",
    WHATSAPP_PHONE_NUMBER_ID: "123456123",
    WHATSAPP_BUSINESS_ACCOUNT_ID: "synthetic-waba",
    WHATSAPP_ACCESS_TOKEN: "synthetic-token",
    META_MODEL_API_KEY: "synthetic-model",
    OUTBOUND_ENABLED: "true",
    OUTBOUND_MAX_REQUESTS: "30",
    ONBOARDING_ENABLED: "false",
    NODE_ENV: "test",
  };
  const previous = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  Object.assign(process.env,vars);
  const originalPost = axios.post;
  const calls = [];
  let resolveReply;
  axios.post = async (url, body) => {
    calls.push({url,body});
    if (url.includes("chat/completions")) {
      return {status:200,data:{choices:[{message:{content:"synthetic response"}}]}};
    }
    if (body.type === "text") resolveReply?.();
    return {status:200,data:{messages:[{id:"wamid.synthetic-reply"}]}};
  };
  const app = require("../index");
  const server = app.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  function payload(id, phone="123456123") {
    return {object:"whatsapp_business_account",entry:[{id:"synthetic-waba",changes:[{field:"messages",value:{
      messaging_product:"whatsapp", metadata:{phone_number_id:phone,display_phone_number:"16505551111"},
      messages:[{id,from:"16315551181",timestamp:"1504902988",type:"text",text:{body:"synthetic http payload"}}]
    }}]}]};
  }
  function request(body, path="/webhook", signature="valid") {
    const raw = JSON.stringify(body);
    const headers={"Content-Type":"application/json"};
    if(signature==="valid") headers["x-hub-signature-256"]="sha256="+crypto.createHmac("sha256",vars.META_APP_SECRET).update(raw).digest("hex");
    if(signature==="bad") headers["x-hub-signature-256"]="sha256="+"0".repeat(64);
    return fetch(base+path,{method:"POST",headers,body:raw});
  }
  try {
    await t.test("valid GET challenge at the actual route", async()=>{
      const r=await fetch(base+"/webhook?hub.mode=subscribe&hub.verify_token=synthetic-http-verify&hub.challenge=123");
      assert.equal(r.status,200); assert.equal(await r.text(),"123");
    });
    await t.test("unsigned and tampered POSTs fail before transport on route variants",async()=>{
      for(const path of ["/webhook","/webhook/","/Webhook","/api/webhook","/API/WEBHOOK/"]){
        assert.equal((await request(payload("wamid.rejected"),path,"none")).status,403);
      }
      assert.equal((await request(payload("wamid.rejected"),"/webhook","bad")).status,403);
      assert.equal(calls.length,0);
    });
    await t.test("signed wrong-number event has no outbound effect",async()=>{
      assert.equal((await request(payload("wamid.wrong","999999"))).status,200);
      assert.equal(calls.length,0);
    });
    await t.test("two simultaneous signed copies yield one outbound reply",async()=>{
      let timer;
      const completed = new Promise((resolve,reject)=>{
        resolveReply=()=>{clearTimeout(timer);resolve()};
        timer=setTimeout(()=>reject(new Error("Mock reply timeout")),1000);
      });
      const p=payload("wamid.same");
      try{
        const rs=await Promise.all([request(p),request(p,"/api/webhook")]);
        assert.deepEqual(rs.map(r=>r.status),[200,200]);
        assert.equal(calls.length,0); // ACK is durable; no inline dispatch
        assert.equal(inbox.counts(ledgerPath).pending,1);
        await Promise.all([require("../inbox-worker").runOnce(),require("../inbox-worker").runOnce()]);
        await completed;
        assert.equal(calls.length,3);
        assert.equal(calls.filter(c=>c.body.type==="text").length,1);
      }finally{clearTimeout(timer);resolveReply=undefined;}
    });
    await t.test("outbound disabled still acknowledges without external requests",async()=>{
      process.env.OUTBOUND_ENABLED="false";
      const before=calls.length;
      assert.equal((await request(payload("wamid.blocked"))).status,200);
      assert.equal(calls.length,before);
      assert.equal(inbox.counts(ledgerPath).pending,1);
    });
    await t.test("/api/webhook accepts the same signed webhook as /webhook",async()=>{
      const r=await fetch(base+"/api/webhook?hub.mode=subscribe&hub.verify_token=synthetic-http-verify&hub.challenge=456");
      assert.equal(r.status,200); assert.equal(await r.text(),"456");
      const before=calls.length;
      assert.equal((await request(payload("wamid.alias"),"/api/webhook")).status,200);
      assert.equal(calls.length,before);
    });
    await t.test("valid signed event returns 503 before durable acknowledgement when the key is missing",async()=>{
      delete process.env.INBOX_ENCRYPTION_KEY;
      const before=inbox.counts(ledgerPath).pending;
      assert.equal((await request(payload("wamid.no-key"),"/api/webhook")).status,503);
      assert.equal(inbox.counts(ledgerPath).pending,before);
    });
  } finally {
    await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
    axios.post=originalPost;
    for(const [key,val] of Object.entries(previous)){
      if(val===undefined) delete process.env[key]; else process.env[key]=val;
    }
  }
});

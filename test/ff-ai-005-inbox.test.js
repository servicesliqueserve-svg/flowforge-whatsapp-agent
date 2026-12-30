const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const ledger=require('../durable-ledger');
const fixture=(t)=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'forge-inbox-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'ledger.sqlite');ledger.initializeLedger(file);
 return {file,key:'a'.repeat(64),message:{id:'wamid.test-005',from:'15555550123',type:'text',text:'synthetic private message'},phone:'123456123',waba:'synthetic-waba'};
};
test('matching webhook fails closed before ACK when durable inbox is not configured',async(t)=>{
 const f=fixture(t);
 const old={...process.env};
 Object.assign(process.env,{OUTBOUND_LEDGER_PATH:f.file,WHATSAPP_PHONE_NUMBER_ID:f.phone,WHATSAPP_BUSINESS_ACCOUNT_ID:f.waba,OUTBOUND_ENABLED:'false'});
 delete process.env.INBOX_ENCRYPTION_KEY;
 t.after(()=>{for(const k of Object.keys(process.env)){if(!(k in old))delete process.env[k]}Object.assign(process.env,old)});
 const r={code:0,sendStatus(n){this.code=n;return this}};
 await require('../webhook').handleIncoming({body:{object:'whatsapp_business_account',entry:[{id:f.waba,changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:f.phone},messages:[{id:f.message.id,from:f.message.from,type:'text',text:{body:f.message.text}}]}}]}]}},r);
 assert.equal(r.code,503);
});
test('encrypted inbox deduplicates across reopening and preserves legacy claims',t=>{
 const f=fixture(t), q=require('../durable-inbox');q.migrate(f.file);
 ledger.claimMessage(f.file,f.phone,'legacy-id');
 assert.equal(q.enqueue(f.file,f.key,f.phone,f.waba,[f.message,{...f.message,id:'legacy-id'}],1000),1);
 assert.equal(q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1001),0);
 const db=new DatabaseSync(f.file);const row=db.prepare('SELECT payload FROM inbox').get();db.close();
 assert.ok(!row.payload.includes(f.message.text));assert.ok(!row.payload.includes(f.message.from));assert.ok(!row.payload.includes(f.message.id));
 const job=q.lease(f.file,f.key,1001);assert.deepEqual(job.message,f.message);assert.equal(q.lease(f.file,f.key,1001),null);
});
test('pre-dispatch lease expiry retries after backoff; post-dispatch expiry quarantines',t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1000);
 const first=q.lease(f.file,f.key,1000);
 assert.equal(q.lease(f.file,f.key,91001),null); // expired lease; backoff
 const retry=q.lease(f.file,f.key,97000);assert.ok(retry);assert.equal(retry.attempts,2);assert.notEqual(first.token,retry.token);
 assert.equal(q.beginDispatch(f.file,first,97001),false);assert.equal(q.beginDispatch(f.file,retry,97001),true);
 assert.equal(q.lease(f.file,f.key,200000),null);
 assert.equal(q.counts(f.file).review,1);
});
test('completed message remains a dedupe tombstone and clears encrypted content',t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1000);
 const job=q.lease(f.file,f.key,1000);assert.equal(q.beginDispatch(f.file,job,1001),true);assert.equal(q.finish(f.file,job,'done'),true);
 assert.equal(q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1002),0);
 const db=new DatabaseSync(f.file);const row=db.prepare('SELECT state,payload FROM inbox').get();db.close();
 assert.equal(row.state,'done');assert.equal(row.payload,null);
});
test('inbox worker is opt-in and zero budget never leases or dispatches',async t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],Date.now());
 const w=require('../inbox-worker');const old={...process.env};Object.assign(process.env,{OUTBOUND_LEDGER_PATH:f.file,INBOX_ENCRYPTION_KEY:f.key,INBOX_WORKER_ENABLED:'true',OUTBOUND_ENABLED:'false',OUTBOUND_MAX_REQUESTS:'0',WHATSAPP_PHONE_NUMBER_ID:f.phone,WHATSAPP_BUSINESS_ACCOUNT_ID:f.waba});
 t.after(()=>{for(const k of Object.keys(process.env)){if(!(k in old))delete process.env[k]}Object.assign(process.env,old)});
 assert.equal(await w.runOnce(),'disabled');assert.equal(q.counts(f.file).pending,1);assert.equal(ledger.getUsed(f.file),0);
});
test('wrong key cannot enqueue or lease an existing inbox',t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1000);
 assert.throws(()=>q.enqueue(f.file,'d'.repeat(64),f.phone,f.waba,[{...f.message,id:'second'}],1000));
 assert.throws(()=>q.lease(f.file,'d'.repeat(64),1000));
 assert.equal(q.counts(f.file).pending,1);
});
test('three expired pre-dispatch leases stop retrying',t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1000);
 assert.equal(q.lease(f.file,f.key,1000).attempts,1);
 assert.equal(q.lease(f.file,f.key,91001),null);assert.equal(q.lease(f.file,f.key,96001).attempts,2);
 assert.equal(q.lease(f.file,f.key,186002),null);assert.equal(q.lease(f.file,f.key,196002).attempts,3);
 assert.equal(q.lease(f.file,f.key,286003),null);assert.equal(q.counts(f.file).review,1);
});
test('expired queued payload is cleared without dispatch',t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1000);
 assert.equal(q.lease(f.file,f.key,86401001),null);assert.equal(q.counts(f.file).expired,1);
 const db=new DatabaseSync(f.file);assert.equal(db.prepare('SELECT payload FROM inbox').get().payload,null);db.close();
});
test('capacity rejection rolls back the entire newly arriving batch',t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);
 const db=new DatabaseSync(f.file);
 db.exec("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<9999) INSERT INTO inbox(digest,state,created,available) SELECT 'old-'||x,'done',0,0 FROM n");db.close();
 assert.throws(()=>q.enqueue(f.file,f.key,f.phone,f.waba,[f.message,{...f.message,id:'second'}],1000),/capacity/);
 assert.equal(q.counts(f.file).pending,0);assert.equal(q.counts(f.file).done,9999);
});
test('provider timeout after dispatch is quarantined and never automatically replayed',async t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],Date.now());
 const w=require('../inbox-worker'),axios=require('axios'),oldPost=axios.post,old={...process.env};
 Object.assign(process.env,{OUTBOUND_LEDGER_PATH:f.file,INBOX_ENCRYPTION_KEY:f.key,INBOX_WORKER_ENABLED:'true',OUTBOUND_ENABLED:'true',OUTBOUND_MAX_REQUESTS:'30',WHATSAPP_PHONE_NUMBER_ID:f.phone,WHATSAPP_BUSINESS_ACCOUNT_ID:f.waba,WHATSAPP_ACCESS_TOKEN:'synthetic',META_MODEL_API_KEY:'synthetic'});
 let sends=0;axios.post=async(url,body)=>{
  if(url.includes('chat/completions'))return {status:200,data:{choices:[{message:{content:'mock reply'}}]}};
  if(body.type==='text'){sends++;const e=Error('ambiguous response');e.code='ETIMEDOUT';throw e}
  return {status:200,data:{success:true}};
 };
 t.after(()=>{axios.post=oldPost;for(const k of Object.keys(process.env)){if(!(k in old))delete process.env[k]}Object.assign(process.env,old)});
 assert.equal(await w.runOnce(),'review');assert.equal(await w.runOnce(),'idle');assert.equal(sends,1);assert.equal(q.counts(f.file).review,1);assert.equal(ledger.getUsed(f.file),3);
});
test('independent processes compete for one durable claim',async t=>{
 const f=fixture(t),q=require('../durable-inbox');q.migrate(f.file);
 const {spawn}=require('node:child_process');
 const modulePath=require.resolve('../durable-inbox');
 const child=(operation)=>new Promise((resolve,reject)=>{
  const code='const q=require('+JSON.stringify(modulePath)+');const f=JSON.parse(process.argv[1]);'+operation;
  const p=spawn(process.execPath,['-e',code,JSON.stringify(f)],{stdio:['ignore','pipe','pipe']});
  let out='',err='';p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);p.on('error',reject);p.on('exit',n=>n===0?resolve(out.trim()):reject(Error(err)));
 });
 const inserts=await Promise.all([child('console.log(q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1000))'),child('console.log(q.enqueue(f.file,f.key,f.phone,f.waba,[f.message],1000))')]);
 assert.deepEqual(inserts.sort(),['0','1']);
 const claims=await Promise.all([child('console.log(Boolean(q.lease(f.file,f.key,1000)))'),child('console.log(Boolean(q.lease(f.file,f.key,1000)))')]);
 assert.deepEqual(claims.sort(),['false','true']);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const ledger = require('../durable-ledger');
const inbox = require('../durable-inbox');
const tempDirs=[];
test.after(()=>{for(const dir of tempDirs)fs.rmSync(dir,{recursive:true,force:true})});

// Run actual source modules with only Axios replaced. Unknown imports fail,
// so no external networking, credentials, or paid API requests are possible.
function fixture(overrides = {}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'forge-test-'));
  tempDirs.push(dir);
  const ledgerPath=path.join(dir,'ledger.sqlite');
  ledger.initializeLedger(ledgerPath);
  inbox.migrate(ledgerPath);
  const env = {
    OUTBOUND_LEDGER_PATH: ledgerPath,
    INBOX_ENCRYPTION_KEY: 'b'.repeat(64),
    INBOX_WORKER_ENABLED: 'true',
    WHATSAPP_VERIFY_TOKEN: 'test-verification',
    META_APP_SECRET: 'test-app-secret',
    WHATSAPP_PHONE_NUMBER_ID: '123456123',
    WHATSAPP_BUSINESS_ACCOUNT_ID: 'synthetic-waba',
    WHATSAPP_ACCESS_TOKEN: 'test-access',
    META_MODEL_API_KEY: 'test-model',
    OUTBOUND_ENABLED: 'true',
    OUTBOUND_MAX_REQUESTS: '30',
    ...overrides,
  };
  const calls = [], logs = [], modules = new Map();
  const axios = { post: async (url, body, opts) => {
    calls.push({url, body, opts});
    if (url.includes('chat/completions')) return {status: 200, data: {
      choices: [{message: {content: 'SYNTHETIC_REPLY'}}], marker: 'SYNTHETIC_PROVIDER_DATA'
    }};
    return {status: 200, data: {messages: [{id:'wamid.synthetic'}], agent_id:'synthetic-agent'}};
  }};
  const logger = Object.fromEntries(['log','info','warn','error'].map(k => [k, (...args) => logs.push(args.map(String).join(' '))]));
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const module = {exports: {}};
    modules.set(file,module);
    const code = fs.readFileSync(path.join(__dirname,'..',file),'utf8');
    vm.runInNewContext(code, {module,exports:module.exports,process:{env},Buffer,console:logger,
      require(name) {
        if(name === 'axios') return axios;
        if(name === './durable-ledger') return ledger;
        if(name === './durable-inbox') return inbox;
        if(name === 'node:crypto') return crypto;
        if(/^\.\/[a-z-]+$/.test(name)) return load(name.slice(2)+'.js');
        throw new Error('Import blocked: '+name);
      }
    }, {filename:file,timeout:1000});
    return module.exports;
  }
  return {env,calls,logs,load};
}
function res(){return {code:0,value:null,status(n){this.code=n;return this},send(x){this.value=x;return this},sendStatus(n){this.code=n;return this}}}
function payload(phone='123456123',id='wamid.synthetic',waba='synthetic-waba'){
  return {object:'whatsapp_business_account',entry:[{id:waba,changes:[{field:'messages',value:{
    messaging_product:'whatsapp',metadata:{phone_number_id:phone,display_phone_number:'16505551111'},
    contacts:[{wa_id:'16315551181',profile:{name:'Synthetic user'}}],
    messages:[{id,timestamp:'1504902988',from:'16315551181',type:'text',text:{body:'Synthetic test'}}]
  }}]}]};
}
async function incoming(f,body=payload()){const r=res();await f.load('webhook.js').handleIncoming({body},r);if(r.code===200)await f.load('inbox-worker.js').runOnce();return r}
test('missing verification token configuration fails closed',()=>{const f=fixture({WHATSAPP_VERIFY_TOKEN:undefined});const r=res();f.load('webhook.js').verifyWebhook({query:{'hub.mode':'subscribe','hub.challenge':'123'}},r);assert.equal(r.code,403);});
test('valid verification challenge succeeds',()=>{const f=fixture();const r=res();f.load('webhook.js').verifyWebhook({query:{'hub.mode':'subscribe','hub.verify_token':'test-verification','hub.challenge':'123'}},r);assert.equal(r.code,200);assert.equal(r.value,'123')});
test('nonmatching phone number ID is ignored',async()=>{const f=fixture();assert.equal((await incoming(f,payload('wrong-id'))).code,200);assert.equal(f.calls.length,0)});
test('missing configured phone number is rejected',async()=>{const f=fixture({WHATSAPP_PHONE_NUMBER_ID:undefined});await incoming(f);assert.equal(f.calls.length,0)});
test('nonmatching configured business account is ignored',async()=>{const f=fixture();await incoming(f,payload('123456123','wamid.synthetic','other-waba'));assert.equal(f.calls.length,0)});
test('duplicates delivered concurrently produce one reply',async()=>{const f=fixture();await Promise.all([incoming(f),incoming(f)]);assert.equal(f.calls.filter(c=>c.body.type==='text').length,1)});
test('two distinct message IDs can produce two replies',async()=>{const f=fixture();await incoming(f);await incoming(f,payload('123456123','wamid.2'));assert.equal(f.calls.filter(c=>c.body.type==='text').length,2)});
test('no paid operations when outbound flag is absent',async()=>{const f=fixture({OUTBOUND_ENABLED:undefined});await incoming(f);await f.load('agent.js').getForgeReply('web-test','hello');await f.load('onboarding.js').onboardAgent('123456123','test-access');await Promise.allSettled([f.load('whatsapp.js').sendWhatsAppMessage('16315551181','test'),f.load('whatsapp.js').markRead('test')]);assert.equal(f.calls.length,0)});
test('no paid operations with zero request cap',async()=>{const f=fixture({OUTBOUND_MAX_REQUESTS:'0'});await incoming(f);await f.load('agent.js').getForgeReply('web-test','hello');assert.equal(f.calls.length,0)});
test('invalid or missing caps fail closed',async()=>{for(const cap of [undefined,'','-1','Infinity','1.5']){const f=fixture({OUTBOUND_MAX_REQUESTS:cap});await incoming(f);assert.equal(f.calls.length,0)}});
test('request cap prevents more than one attempted external post across channels',async()=>{const f=fixture({OUTBOUND_MAX_REQUESTS:'1'});await incoming(f);await f.load('agent.js').getForgeReply('web-test','hello');await f.load('onboarding.js').onboardAgent('123456123','test-access');assert.ok(f.calls.length<=1)});
test('valid signed request is accepted and tampering rejected',()=>{const f=fixture();const sig=f.load('webhook-signature.js');const raw=Buffer.from(JSON.stringify(payload()));const header='sha256='+crypto.createHmac('sha256',f.env.META_APP_SECRET).update(raw).digest('hex');const req={method:'POST',path:'/webhook',headers:{'x-hub-signature-256':header}};assert.doesNotThrow(()=>sig.verifyRequestSignature(req,res(),raw));assert.throws(()=>sig.verifyRequestSignature(req,res(),Buffer.from('tampered')));assert.throws(()=>sig.verifyRequestSignature({...req,headers:{}},res(),raw))});
test('matching message correctly sends a read receipt and reply without logging provider data',async()=>{const f=fixture();const r=await incoming(f);assert.equal(r.code,200);assert.equal(f.calls.length,3);assert.equal(f.calls[0].body.status,'read');assert.equal(f.calls[2].body.to,'16315551181');assert.equal(f.calls[2].body.text.body,'SYNTHETIC_REPLY');assert.equal(f.calls[2].opts.timeout,15000);assert.ok(!f.logs.some(x=>/SYNTHETIC_PROVIDER_DATA|SYNTHETIC_REPLY|16315551181|Synthetic test/.test(x)))});
test('status-only and unwrapped dashboard payloads have no outbound effects',async()=>{const f=fixture();await incoming(f,{field:'messages',value:payload().entry[0].changes[0].value});await incoming(f,{object:'whatsapp_business_account',entry:[{id:'synthetic-waba',changes:[{field:'messages',value:{metadata:{phone_number_id:'123456123'},statuses:[{id:'x',status:'delivered'}]}}]}]});assert.equal(f.calls.length,0)});
test('unsigned alternate Express webhook paths are rejected',()=>{const f=fixture();const sig=f.load('webhook-signature.js');for(const p of ['/webhook/','/Webhook','/WEBHOOK/']){assert.throws(()=>sig.verifyRequestSignature({method:'POST',path:p,headers:{}},res(),Buffer.from('{}')))}});
test('missing message ID or sender causes no outbound calls',async()=>{const f=fixture();const p=payload();delete p.entry[0].changes[0].value.messages[0].id;await incoming(f,p);const q=payload();delete q.entry[0].changes[0].value.messages[0].from;await incoming(f,q);assert.equal(f.calls.length,0)});
test('shared attempt budget permits exactly one direct request then blocks the rest',async()=>{const f=fixture({OUTBOUND_MAX_REQUESTS:'1'});const results=await Promise.allSettled([f.load('whatsapp.js').sendWhatsAppMessage('16315551181','first'),f.load('whatsapp.js').sendWhatsAppMessage('16315551181','second')]);assert.equal(f.calls.length,1);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);await f.load('agent.js').getForgeReply('web-test','hello');assert.equal(f.calls.length,1)});

test('missing durable ledger path blocks all outbound operations',async()=>{const f=fixture({OUTBOUND_LEDGER_PATH:undefined});await incoming(f);await f.load('agent.js').getForgeReply('web-test','hello');await Promise.allSettled([f.load('whatsapp.js').sendWhatsAppMessage('16315551181','test'),f.load('onboarding.js').onboardAgent('123456123','test-access')]);assert.equal(f.calls.length,0)});

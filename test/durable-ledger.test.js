const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {spawn}=require("node:child_process");
const ledgerFile=path.join(__dirname,"..","durable-ledger.js");
function temporary(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"forge-ledger-"));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return path.join(dir,"ledger.sqlite");
}
function child(file,operation){
 return new Promise((resolve,reject)=>{
   const p=spawn(process.execPath,["-e",`const l=require(${JSON.stringify(ledgerFile)});console.log(${operation});`,file],{stdio:["ignore","pipe","pipe"]});
   let stdout="",stderr="";p.stdout.on("data",x=>stdout+=x);p.stderr.on("data",x=>stderr+=x);
   p.on("error",reject);p.on("close",code=>code===0?resolve(stdout.trim()):reject(new Error(stderr)));
 });
}
test("unprovisioned file fails closed without creating an empty database",t=>{
 const l=require(ledgerFile),file=temporary(t);
 assert.throws(()=>l.getUsed(file));assert.equal(fs.existsSync(file),false);
});
test("claims and request attempts survive independent processes",async t=>{
 const l=require(ledgerFile),file=temporary(t);l.initializeLedger(file);
 assert.equal(await child(file,'l.claimMessage(process.argv[1],"phone","message")'),"true");
 assert.equal(await child(file,'l.claimMessage(process.argv[1],"phone","message")'),"false");
 assert.equal(await child(file,"l.reserveRequest(process.argv[1],1)"),"true");
 assert.equal(await child(file,"l.reserveRequest(process.argv[1],1)"),"false");
 assert.equal(l.getUsed(file),1);
 assert.throws(()=>l.initializeLedger(file));assert.equal(l.getUsed(file),1);
});
test("concurrent independent processes share one claim and one attempt cap",async t=>{
 const l=require(ledgerFile),file=temporary(t);l.initializeLedger(file);
 const claims=await Promise.all(Array.from({length:5},()=>child(file,'l.claimMessage(process.argv[1],"phone","same")')));
 assert.equal(claims.filter(x=>x==="true").length,1);
 const attempts=await Promise.all(Array.from({length:6},()=>child(file,"l.reserveRequest(process.argv[1],2)")));
 assert.equal(attempts.filter(x=>x==="true").length,2);
 assert.equal(l.getUsed(file),2);
});
test("corrupt storage blocks rather than resetting the counter",t=>{
 const l=require(ledgerFile),file=temporary(t);fs.writeFileSync(file,"not a database");
 assert.throws(()=>l.reserveRequest(file,1));
 assert.throws(()=>l.initializeLedger(file));
});

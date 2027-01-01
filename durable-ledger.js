// Local/single-host pilot storage. All processes must use the exact same
// provisioned persistent file. Not suitable for independent replicas.
const fs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const {DatabaseSync}=require("node:sqlite");
const MAX_CLAIMS=10000;
function validatePath(file){
 if(typeof file!=="string"||!path.isAbsolute(file)) throw Error("Absolute ledger path required");
}
function withLedger(file,fn){
 validatePath(file);
 if(!fs.existsSync(file)) throw Error("Ledger not provisioned");
 const db=new DatabaseSync(file);
 try{
  db.exec("PRAGMA busy_timeout=5000");
  return fn(db);
 }finally{db.close()}
}
function initializeLedger(file){
 validatePath(file);
 fs.closeSync(fs.openSync(file,"wx",0o600));
 return withLedger(file,db=>db.exec(`
   CREATE TABLE usage_counter (id INTEGER PRIMARY KEY CHECK(id=1), used INTEGER NOT NULL CHECK(used>=0));
   INSERT INTO usage_counter(id,used) VALUES(1,0);
   CREATE TABLE claimed_messages (digest TEXT PRIMARY KEY);
 `));
}
function getUsed(file){
 return withLedger(file,db=>{
   const row=db.prepare("SELECT used FROM usage_counter WHERE id=1").get();
   if(!row||!Number.isSafeInteger(row.used)||row.used<0)throw Error("Invalid ledger counter");
   return row.used;
 });
}
function reserveRequest(file,limit){
 if(!Number.isSafeInteger(limit)||limit<=0)return false;
 return withLedger(file,db=>db.prepare("UPDATE usage_counter SET used=used+1 WHERE id=1 AND used<?").run(limit).changes===1);
}
function claimMessage(file,phone,id){
 const digest=crypto.createHash("sha256").update(JSON.stringify([phone,id])).digest("hex");
 return withLedger(file,db=>db.prepare("INSERT OR IGNORE INTO claimed_messages(digest) SELECT ? WHERE (SELECT count(*) FROM claimed_messages)<?").run(digest,MAX_CLAIMS).changes===1);
}
if(require.main===module){
 initializeLedger(process.argv[2]);
 console.log("New ledger initialized. Outbound remains disabled unless separately authorized.");
}
module.exports={initializeLedger,getUsed,reserveRequest,claimMessage};

// Single-host durable inbox. Explicit migration; no automatic database creation.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const MAX_ROWS=10000, MAX_ATTEMPTS=3, LEASE_MS=90000, TTL_MS=86400000;
function withDb(file,fn){
 if(typeof file!=='string'||!path.isAbsolute(file)||!fs.existsSync(file))throw Error('Inbox storage unavailable');
 const db=new DatabaseSync(file);
 try{db.exec('PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON');return fn(db)}finally{db.close()}
}
function transaction(db,fn){
 db.exec('BEGIN IMMEDIATE');
 try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
}
function migrate(file){
 return withDb(file,db=>transaction(db,()=>{
  // Fail rather than turn a new empty database into a replacement ledger.
  if(!db.prepare('SELECT used FROM usage_counter WHERE id=1').get())throw Error('Ledger missing');
  db.prepare('SELECT digest FROM claimed_messages LIMIT 1').get();
  db.exec(`CREATE TABLE IF NOT EXISTS inbox (
   digest TEXT PRIMARY KEY, payload TEXT, state TEXT NOT NULL CHECK(state IN ('pending','leased','dispatching','done','review','expired')),
   attempts INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, available INTEGER NOT NULL, lease_until INTEGER, token TEXT
  );
  CREATE INDEX IF NOT EXISTS inbox_ready ON inbox(state,available);
  CREATE TABLE IF NOT EXISTS inbox_key (id INTEGER PRIMARY KEY CHECK(id=1), fingerprint TEXT NOT NULL);`);
 }))
}
function keyFor(db,hex){
 if(typeof hex!=='string'||!/^[a-f0-9]{64}$/i.test(hex))throw Error('Inbox key unavailable');
 const key=Buffer.from(hex,'hex'), fp=crypto.createHash('sha256').update(key).digest('hex');
 const stored=db.prepare('SELECT fingerprint FROM inbox_key WHERE id=1').get();
 if(stored&&stored.fingerprint!==fp)throw Error('Inbox key mismatch');
 if(!stored)db.prepare('INSERT INTO inbox_key VALUES(1,?)').run(fp);
 return key;
}
function digest(phone,id){return crypto.createHash('sha256').update(JSON.stringify([phone,id])).digest('hex')}
function encrypt(key,id,value){
 const iv=crypto.randomBytes(12), c=crypto.createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(id));
 const data=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]);
 return Buffer.concat([iv,c.getAuthTag(),data]).toString('base64');
}
function decrypt(key,id,payload){
 const raw=Buffer.from(payload,'base64'), d=crypto.createDecipheriv('aes-256-gcm',key,raw.subarray(0,12));
 d.setAAD(Buffer.from(id));d.setAuthTag(raw.subarray(12,28));return JSON.parse(Buffer.concat([d.update(raw.subarray(28)),d.final()]).toString('utf8'));
}
function reap(db,now){
 db.prepare("UPDATE inbox SET state='review',payload=NULL,token=NULL,lease_until=NULL WHERE state='dispatching' AND lease_until<=?").run(now);
 db.prepare("UPDATE inbox SET state='expired',payload=NULL,token=NULL,lease_until=NULL WHERE state IN ('pending','leased') AND created<=?").run(now-TTL_MS);
 db.prepare("UPDATE inbox SET state='review',payload=NULL,token=NULL,lease_until=NULL WHERE state='leased' AND lease_until<=? AND attempts>=?").run(now,MAX_ATTEMPTS);
 db.prepare("UPDATE inbox SET state='pending',available=?+5000*attempts,token=NULL,lease_until=NULL WHERE state='leased' AND lease_until<=?").run(now,now);
}
function enqueue(file,hex,phone,waba,messages,now=Date.now()){
 return withDb(file,db=>transaction(db,()=>{
  const key=keyFor(db,hex);reap(db,now);
  const seen=db.prepare('SELECT digest FROM inbox WHERE digest=? UNION SELECT digest FROM claimed_messages WHERE digest=?');
  const insert=db.prepare("INSERT INTO inbox(digest,payload,state,created,available) VALUES(?,?,'pending',?,?)");
  let rows=db.prepare('SELECT count(*) AS n FROM inbox').get().n, added=0;
  for(const message of messages){
   const id=digest(phone,message.id);if(seen.get(id,id))continue;
   if(rows>=MAX_ROWS)throw Error('Inbox capacity reached');
   insert.run(id,encrypt(key,id,{phone,waba,message}),now,now);rows++;added++;
  }
  return added;
 }))
}
function lease(file,hex,now=Date.now()){
 return withDb(file,db=>transaction(db,()=>{
  const key=keyFor(db,hex);reap(db,now);
  const row=db.prepare("SELECT digest,payload,attempts FROM inbox WHERE state='pending' AND available<=? ORDER BY created,digest LIMIT 1").get(now);
  if(!row)return null;
  const contents=decrypt(key,row.digest,row.payload), token=crypto.randomUUID();
  db.prepare("UPDATE inbox SET state='leased',attempts=attempts+1,lease_until=?,token=? WHERE digest=?").run(now+LEASE_MS,token,row.digest);
  return {...contents,digest:row.digest,token,attempts:row.attempts+1};
 }))
}
function beginDispatch(file,job,now=Date.now()){
 return withDb(file,db=>db.prepare("UPDATE inbox SET state='dispatching',lease_until=? WHERE digest=? AND token=? AND state='leased' AND lease_until>? AND created>?").run(now+LEASE_MS,job.digest,job.token,now,now-TTL_MS).changes===1)
}
function finish(file,job,state){
 if(!['done','review'].includes(state))throw Error('Invalid terminal state');
 return withDb(file,db=>db.prepare("UPDATE inbox SET state=?,payload=NULL,token=NULL,lease_until=NULL WHERE digest=? AND token=? AND state='dispatching'").run(state,job.digest,job.token).changes===1)
}
function counts(file){
 return withDb(file,db=>{
  const result={pending:0,leased:0,dispatching:0,done:0,review:0,expired:0};
  for(const row of db.prepare('SELECT state,count(*) AS n FROM inbox GROUP BY state').all())result[row.state]=row.n;
  return result;
 })
}
if(require.main===module){
 try{migrate(process.argv[2]);console.log('Inbox schema migrated; worker remains opt-in.')}catch(e){console.error('Inbox migration failed');process.exitCode=1}
}
module.exports={migrate,enqueue,lease,beginDispatch,finish,counts};

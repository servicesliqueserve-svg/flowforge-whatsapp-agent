// One bounded job per invocation; no timer or automatic replay of external calls.
if(require.main===module)require('dotenv').config();
const inbox=require('./durable-inbox'), {remainingRequests}=require('./outbound-budget');
const {getForgeReply}=require('./agent'), {sendWhatsAppMessage,markRead}=require('./whatsapp');
async function runOnce(){
 if(process.env.INBOX_WORKER_ENABLED!=='true'||remainingRequests()<3)return 'disabled';
 const file=process.env.OUTBOUND_LEDGER_PATH;
 const job=inbox.lease(file,process.env.INBOX_ENCRYPTION_KEY);
 if(!job)return 'idle';
 if(!inbox.beginDispatch(file,job))return 'lease-lost';
 // From this point onward a crash is ambiguous; never replay automatically.
 try{
  if(job.phone!==process.env.WHATSAPP_PHONE_NUMBER_ID||job.waba!==process.env.WHATSAPP_BUSINESS_ACCOUNT_ID)throw Error('Identity mismatch');
  const m=job.message;
  if(m.type==='text'){
   await markRead(m.id);
   const answer=await getForgeReply(m.from,m.text);
   await sendWhatsAppMessage(m.from,answer);
  }else await sendWhatsAppMessage(m.from,'Please send your question as a text message.');
  return inbox.finish(file,job,'done')?'done':'review';
 }catch{
  inbox.finish(file,job,'review');
  return 'review';
 }
}
if(require.main===module){
 runOnce().then(status=>console.log(JSON.stringify({status}))).catch(()=>{console.error('Inbox worker unavailable');process.exitCode=1});
}
module.exports={runOnce};

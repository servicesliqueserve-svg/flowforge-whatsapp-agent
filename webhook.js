const inbox = require("./durable-inbox");

// ── Meta webhook verification handshake ──────────────────
function verifyWebhook(req, res) {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  if (mode === "subscribe" && typeof expected === "string" && expected.trim() &&
      typeof token === "string" && token === expected &&
      typeof challenge === "string" && challenge.length > 0) {
    console.info("[Webhook] Meta verification succeeded.");
    return res.status(200).send(challenge);
  }

  console.warn("[Webhook] Meta verification rejected.");
  return res.sendStatus(403);
}


// Validate the entire batch, then durably commit before acknowledgement.
// Transport only: no provider call or automatic worker execution.
async function handleIncoming(req, res) {
  const body=req.body;
  if(body?.object!=="whatsapp_business_account")return res.sendStatus(200);
  const phone=process.env.WHATSAPP_PHONE_NUMBER_ID, waba=process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  if(!phone?.trim()||!waba?.trim())return res.sendStatus(503);
  const messages=[];
  for(const entry of Array.isArray(body.entry)?body.entry:[]){
    if(entry?.id!==waba)continue;
    for(const change of Array.isArray(entry?.changes)?entry.changes:[]){
      const value=change?.value;
      if(change?.field!=="messages"||value?.messaging_product!=="whatsapp"||value.metadata?.phone_number_id!==phone||!Array.isArray(value.messages))continue;
      for(const m of value.messages){
        if(typeof m?.id!=="string"||!m.id.trim()||m.id.length>512||typeof m.from!=="string"||!/^\d{5,20}$/.test(m.from)||typeof m.type!=="string"||m.type.length>64)continue;
        if(m.type==="text"&&(typeof m.text?.body!=="string"||!m.text.body.trim()||m.text.body.length>4096))continue;
        messages.push({id:m.id,from:m.from,type:m.type,text:m.type==="text"?m.text.body:null});
      }
    }
  }
  if(!messages.length)return res.sendStatus(200);
  try{
    inbox.enqueue(process.env.OUTBOUND_LEDGER_PATH,process.env.INBOX_ENCRYPTION_KEY,phone,waba,messages);
    return res.sendStatus(200);
  }catch{
    console.warn("[Webhook] Durable acceptance unavailable; retry requested.");
    return res.sendStatus(503);
  }
}
module.exports={verifyWebhook,handleIncoming};

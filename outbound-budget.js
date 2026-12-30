// Zero by default. The provisioned ledger enforces a shared lifetime
// request-attempt ceiling on one host, not a monetary budget.
const ledger = require("./durable-ledger");
function limit(){
 const raw=process.env.OUTBOUND_MAX_REQUESTS;
 if(process.env.OUTBOUND_ENABLED!=="true"||typeof raw!=="string"||!/^\d+$/.test(raw))return 0;
 const cap=Number(raw);
 return Number.isSafeInteger(cap)&&cap>0?cap:0;
}
function remainingRequests(){
 const cap=limit();
 if(!cap)return 0;
 try{return Math.max(0,cap-ledger.getUsed(process.env.OUTBOUND_LEDGER_PATH))}
 catch{return 0}
}
function reserveOutboundRequest(){
 const cap=limit();
 try{if(cap&&ledger.reserveRequest(process.env.OUTBOUND_LEDGER_PATH,cap))return}catch{}
 const error=new Error("Outbound execution blocked by safety policy");
 error.code="OUTBOUND_BLOCKED";throw error;
}
module.exports={remainingRequests,reserveOutboundRequest};

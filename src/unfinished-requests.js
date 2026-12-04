const {HttpError}=require('./domain');
const {pendingRequestCutoff}=require('./request-expiry');
function unfinishedWhere(user,config={}){
 const paid=['VERIFIED',...(config.ZARINPAL_MODE==='sandbox'?['SANDBOX_VERIFIED']:[])];
 return {[user.role==='DRIVER'?'driverId':'customerId']:user.id,OR:[{status:{in:['ACCEPTED','ARRIVED']}},...(user.role==='CUSTOMER'?[{status:'PENDING',operatorConfirmedAt:{not:null}},{status:{in:['PENDING','AWAITING_RESERVATION']},createdAt:{gt:pendingRequestCutoff()}}]:[]),{status:'COMPLETED',OR:[{payment:null},{payment:{status:{notIn:paid}}}]}]};
}
async function findUnfinished(db,user,config={}){return db.assistanceRequest.findFirst({where:unfinishedWhere(user,config),orderBy:{createdAt:'asc'}});}
async function assertNoUnfinished(db,user,config={}){const request=await findUnfinished(db,user,config);if(request)throw new HttpError(409,'یک بار شما نهایی نشده است. ابتدا وضعیت و پرداخت درخواست قبلی را تکمیل یا با پشتیبانی تعیین تکلیف کنید.');}
function registerUnfinished({app,prisma,auth,config}){
 app.get('/api/v1/requests/unresolved',auth,async(req,res)=>res.set('Cache-Control','no-store').json({request:await findUnfinished(prisma,req.user,config)}));
 app.post('/api/v1/requests/:id/resolve',auth,async(req,res)=>{const resolution=require('./request-resolution');res.json(await resolution.resolveRequest(prisma,req.params.id,req.user,resolution.inputSchema.parse(req.body)));});
}
module.exports={unfinishedWhere,findUnfinished,assertNoUnfinished,registerUnfinished};

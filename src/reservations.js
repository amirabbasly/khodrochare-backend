const {HttpError}=require('./domain');
const {lockRequest}=require('./payments');
const needsFinalQuote=request=>(request.reservationRequiredToman||0)>0||['REPAIR','PERIODIC_SERVICE'].includes(request.service);
const remainingAmount=payment=>payment.amountToman-(payment.reservationToman||0);
async function heldReservation(tx,request){
 if(!request.reservationRequiredToman)return null;
 const held=await tx.requestReservation.findUnique({where:{requestId:request.id}});
 if(!held||!['HELD','APPLIED'].includes(held.status)||held.mode!=='live')throw new HttpError(409,'پرداخت رزرو این درخواست هنوز تأیید نشده است.');
 return held;
}
async function applyReservation(tx,requestId){
 await tx.requestReservation.updateMany({where:{requestId,status:'HELD'},data:{status:'APPLIED',appliedAt:new Date()}});
}
async function refundReservation(tx,request,reason){
 if(!request.reservationRequiredToman)return;
 const reservation=await tx.requestReservation.findUnique({where:{requestId:request.id}});
 if(!reservation||reservation.status==='REFUNDED'||reservation.status==='AWAITING')return;
 if(reservation.status!=='HELD')throw new HttpError(409,'رزرو در تسویه نهایی مصرف شده است؛ با پشتیبانی تماس بگیرید.');
 await tx.walletEntry.create({data:{userId:request.customerId,reservationRefundId:reservation.id,mode:reservation.mode,amountToman:reservation.amountToman,kind:'RESERVATION_REFUND'}});
 await tx.requestReservation.update({where:{id:reservation.id},data:{status:'REFUNDED',refundedAt:new Date()}});
}
async function settleReservation(tx,checkout){
 const reservation=await tx.requestReservation.findUnique({where:{id:checkout.reservationId}}),request=await tx.assistanceRequest.findUnique({where:{id:reservation.requestId}});
 if(reservation.status!=='AWAITING'){
  await tx.walletEntry.create({data:{userId:request.customerId,checkoutId:checkout.id,amountToman:checkout.amountToman,mode:checkout.mode,kind:'RESERVATION_REFUND'}});return 'REFUNDED';
 }
 await tx.requestReservation.update({where:{id:reservation.id},data:{status:'HELD',mode:checkout.mode,verifiedAt:new Date()}});
 if(request.status!=='AWAITING_RESERVATION'||new Date(request.createdAt)<=require('./request-expiry').pendingRequestCutoff()||checkout.mode!=='live'){
  if(request.status==='AWAITING_RESERVATION'&&new Date(request.createdAt)<=require('./request-expiry').pendingRequestCutoff()){await tx.assistanceRequest.update({where:{id:request.id},data:{status:'EXPIRED'}});await tx.outbox.create({data:{requestId:request.id}});}
  await refundReservation(tx,request,'LATE_PAYMENT');return 'REFUNDED';
 }
 await tx.assistanceRequest.update({where:{id:request.id},data:{status:'PENDING'}});await tx.outbox.create({data:{requestId:request.id}});
 return 'HELD';
}
function registerReservations({app,prisma,auth,role,limit,gatewayService,config}){
 app.get('/api/v1/services/entry-fees',auth,async(req,res)=>res.set('Cache-Control','no-store').json({enabled:!!config?.RESERVATION_ENABLED,items:await prisma.serviceEntryFee.findMany()}));
 app.get('/api/v1/requests/:id/reservation',auth,async(req,res)=>{
  const request=await prisma.assistanceRequest.findUnique({where:{id:req.params.id}});if(!request||![request.customerId,request.driverId].includes(req.user.id))throw new HttpError(404,'درخواست پیدا نشد.');
  res.set('Cache-Control','no-store').json(await prisma.requestReservation.findUnique({where:{requestId:request.id}}));
 });
 app.post('/api/v1/requests/:id/reservation/checkout',auth,role('CUSTOMER'),limit('reservation-pay',20,3600),async(req,res)=>{
  const {idempotencyKey}=require('zod').z.object({idempotencyKey:require('zod').z.string().uuid()}).strict().parse(req.body);
  res.status(201).json(await gatewayService.start(req.user,{reservationRequestId:req.params.id,idempotencyKey}));
 });
 app.post('/api/v1/requests/:id/reservation/wallet',auth,role('CUSTOMER'),limit('reservation-wallet-pay',30,60),async(req,res)=>{
  require('zod').z.object({confirmed:require('zod').z.literal(true)}).strict().parse(req.body);
  const requestId=require('zod').z.string().uuid().parse(req.params.id);
  const result=await prisma.$transaction(async tx=>{
   const initial=await tx.assistanceRequest.findUnique({where:{id:requestId}});if(!initial||initial.customerId!==req.user.id)throw new HttpError(404,'درخواست پیدا نشد.');
   await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.user.id} FOR UPDATE`;
   await lockRequest(tx,requestId);
   const request=await tx.assistanceRequest.findUnique({where:{id:requestId}}),reservation=await tx.requestReservation.findUnique({where:{requestId}});
   if(!reservation)throw new HttpError(404,'رزرو این درخواست پیدا نشد.');
   const existing=await tx.walletDebit.findUnique({where:{reservationId:reservation.id}});if(existing)return {paid:true,requestStatus:request.status};
   if(reservation.status!=='AWAITING'||request.status!=='AWAITING_RESERVATION'||require('./request-expiry').isRequestExpired(request))throw new HttpError(409,'مهلت پرداخت رزرو پایان یافته یا درخواست قبلاً تعیین تکلیف شده است.');
   if(await tx.gatewayCheckout.findFirst({where:{reservationId:reservation.id,status:{in:['CREATING','PENDING','VERIFIED']}}}))throw new HttpError(409,'برای این رزرو پرداخت درگاه در حال انجام یا تأییدشده است.');
   await require('./wallet-spending').spendWallet(tx,req.user.id,{reservationId:reservation.id,amountToman:reservation.amountToman});
   await tx.requestReservation.update({where:{id:reservation.id},data:{status:'HELD',mode:'live',verifiedAt:new Date()}});
   const updated=await tx.assistanceRequest.update({where:{id:requestId},data:{status:'PENDING'}});
   await tx.outbox.create({data:{requestId}});
   return {paid:true,requestStatus:updated.status};
  });
  res.set('Cache-Control','no-store').json(result);
 });
 app.post('/api/v1/requests/:id/no-agreement',auth,async(req,res)=>{
  await cancelForNoAgreement(prisma,req.params.id,req.user);res.json({cancelled:true});
 });
}
async function cancelForNoAgreement(prisma,id,user){return prisma.$transaction(async tx=>{
 const initial=await tx.assistanceRequest.findUnique({where:{id}});if(!initial||![initial.customerId,initial.driverId].includes(user.id)&&!['admin','operator'].includes(user.role))throw new HttpError(404,'درخواست پیدا نشد.');
 await tx.$queryRaw`SELECT id FROM "User" WHERE id=${initial.customerId} FOR UPDATE`;await lockRequest(tx,id);
 const request=await tx.assistanceRequest.findUnique({where:{id}});if(request.status==='CANCELLED')return;
 if(!['AWAITING_RESERVATION','PENDING','ACCEPTED','ARRIVED'].includes(request.status)||request.operationsStartedAt)throw new HttpError(409,'بعد از شروع کار، لغو و بازپرداخت نیازمند بررسی پشتیبانی است.');
 const payment=await tx.payment.findUnique({where:{requestId:id}});if(payment&&['VERIFIED','GATEWAY_PENDING','SUBMITTED'].includes(payment.status))throw new HttpError(409,'ابتدا پرداخت نهایی در جریان را با پشتیبانی تعیین تکلیف کنید.');
 await refundReservation(tx,request,'NO_AGREEMENT');await tx.assistanceRequest.update({where:{id},data:{status:'CANCELLED'}});await tx.outbox.create({data:{requestId:id}});
 });}
async function expireReservations(prisma,now,limit){
 if(!prisma.assistanceRequest?.findMany)return 0;
 const cutoff=require('./request-expiry').pendingRequestCutoff(now);
 const rows=await prisma.assistanceRequest.findMany({where:{reservationRequiredToman:{gt:0},status:{in:['AWAITING_RESERVATION','PENDING']},driverId:null,operatorConfirmedAt:null,createdAt:{lte:cutoff}},take:limit});
 let count=0;for(const row of rows.filter(value=>value.reservationRequiredToman>0))await prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${row.customerId} FOR UPDATE`;await lockRequest(tx,row.id);
  const fresh=await tx.assistanceRequest.findUnique({where:{id:row.id}});if(!['AWAITING_RESERVATION','PENDING'].includes(fresh.status)||fresh.driverId||fresh.operatorConfirmedAt||fresh.createdAt>cutoff)return;
  await refundReservation(tx,fresh,'EXPIRED');await tx.assistanceRequest.update({where:{id:row.id},data:{status:'EXPIRED'}});await tx.outbox.create({data:{requestId:row.id}});count++;
 });return count;
}
module.exports={needsFinalQuote,remainingAmount,heldReservation,applyReservation,refundReservation,settleReservation,registerReservations,cancelForNoAgreement,expireReservations};

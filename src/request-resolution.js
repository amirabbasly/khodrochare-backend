const {z}=require('zod');
const {HttpError}=require('./domain');
const {lockRequest,splitAmount,settleEarning}=require('./payments');
const {heldReservation,refundReservation,needsFinalQuote}=require('./reservations');
const inputSchema=z.object({outcome:z.enum(['CASH_PAID','NO_AGREEMENT']),note:z.string().trim().max(2000).optional(),finalExtraToman:z.number().int().min(0).max(100000000).optional()}).strict();
async function resolveRequest(prisma,id,user,input){
 return prisma.$transaction(async tx=>{
  const initial=await tx.assistanceRequest.findUnique({where:{id}});
  if(!initial||![initial.customerId,initial.driverId].includes(user.id))throw new HttpError(404,'درخواست پیدا نشد.');
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${initial.customerId} FOR UPDATE`;
  if(initial.driverId)await tx.$queryRaw`SELECT id FROM "User" WHERE id=${initial.driverId} FOR UPDATE`;
  await lockRequest(tx,id);
  let request=await tx.assistanceRequest.findUnique({where:{id}});
  // The first committed decision is authoritative for both parties and retries.
  if(request.resolvedAt)return request;
  if(!['ACCEPTED','ARRIVED','COMPLETED','PENDING'].includes(request.status))throw new HttpError(409,'این بار قابل تعیین تکلیف نیست.');
  const payment=await tx.payment.findUnique({where:{requestId:id}});
  const alreadyCashPaid=payment?.status==='VERIFIED'&&['CASH','RESERVATION','FREE'].includes(payment.method)&&input.outcome==='CASH_PAID';
  if(payment&&!alreadyCashPaid&&(!['AWAITING_TRANSFER','AWAITING_PAYMENT','REJECTED'].includes(payment.status)||await tx.gatewayCheckout.findFirst({where:{paymentId:payment.id,status:{in:['CREATING','PENDING']}}})))throw new HttpError(409,'پرداخت قبلی باید ابتدا تعیین تکلیف شود.');
  if(input.outcome==='NO_AGREEMENT'){
   await refundReservation(tx,request,'NO_AGREEMENT');
   if(payment)await tx.payment.update({where:{id:payment.id},data:{status:'REJECTED'}});
  }else if(alreadyCashPaid){
   await settleEarning(tx,id);
  }else{
   if(!request.driverId)throw new HttpError(409,'هنوز امدادگری به این بار تخصیص نیافته است.');
   if(!payment){
    const missingPrice=request.priceToman==null,missingExtra=needsFinalQuote(request)&&request.partsApprovedToman==null;
    if((missingPrice||missingExtra)&&input.finalExtraToman==null)throw new HttpError(400,'مبلغ نهایی پرداخت‌شده را وارد کنید.');
    request=await tx.assistanceRequest.update({where:{id},data:{...(missingPrice?{priceToman:input.finalExtraToman}:{}),...(missingExtra?{partsApprovedToman:missingPrice?0:input.finalExtraToman,partsQuoteToman:missingPrice?0:input.finalExtraToman,partsApprovedAt:new Date()}:{}),operationsStartedAt:request.operationsStartedAt||new Date()}});
   }
   const reservation=await heldReservation(tx,request);
   const bill=payment||await tx.payment.create({data:{requestId:id,...splitAmount(request.service,request.priceToman,request.partsApprovedToman||0),reservationToman:reservation?.amountToman||0}});
   await tx.payment.update({where:{id:bill.id},data:{status:'VERIFIED',method:'CASH',cashReportedAt:new Date(),verifiedAt:new Date()}});
   await tx.walletEntry.create({data:{userId:request.driverId,paymentId:bill.id,amountToman:(bill.reservationToman||0)-bill.commissionToman,...(bill.reservationToman?{kind:'CASH_SETTLEMENT'}:{}),mode:'live'}});
   await settleEarning(tx,id);
  }
  const result=await tx.assistanceRequest.update({where:{id},data:{status:input.outcome==='NO_AGREEMENT'?'CANCELLED':'COMPLETED',...(input.outcome==='CASH_PAID'?{driverCommissionConfirmedAt:new Date()}:{}),resolutionOutcome:input.outcome,resolutionNote:input.note||null,resolvedBy:user.id,resolvedAt:new Date()}});
  await tx.outbox.create({data:{requestId:id}});return result;
 });
}
module.exports={inputSchema,resolveRequest};

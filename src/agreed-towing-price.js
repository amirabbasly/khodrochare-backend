const {z}=require('zod');const {HttpError}=require('./domain');const {lockRequest}=require('./payments');
function registerAgreedTowingPrice({app,prisma,auth,role,limit}){
 app.post('/api/v1/requests/:id/agreed-price',auth,role('DRIVER'),limit('agreed-price',20,3600),async(req,res)=>{
  const requestId=z.string().uuid().parse(req.params.id),{amountToman}=z.object({amountToman:z.number().int().min(1).max(100000000)}).strict().parse(req.body);
  const updated=await prisma.$transaction(async tx=>{
   await lockRequest(tx,requestId);const request=await tx.assistanceRequest.findUnique({where:{id:requestId}});
   if(!request||request.driverId!==req.user.id)throw new HttpError(404,'درخواست پیدا نشد.');
   if(request.service!=='TOWING'||request.status!=='ARRIVED')throw new HttpError(409,'مبلغ توافقی حمل، پس از رسیدن امدادگر به مبدأ ثبت می‌شود.');
   if(request.priceToman!=null){if(request.priceToman===amountToman&&request.pricingBreakdown?.agreedPriceToman===amountToman)return request;throw new HttpError(409,'مبلغ نهایی قبلاً تعیین شده است.');}
   if(await tx.payment.findUnique({where:{requestId}}))throw new HttpError(409,'برای این درخواست صورت‌حساب صادر شده است؛ با پشتیبانی تماس بگیرید.');
   const row=await tx.assistanceRequest.update({where:{id:requestId},data:{priceToman:amountToman,pricingBreakdown:{...(request.pricingBreakdown||{}),totalToman:amountToman,requiresAgreement:false,agreedPriceToman:amountToman,agreedAt:new Date().toISOString(),agreedBy:req.user.id}}});
   await tx.operatorAudit.create({data:{actorId:req.user.id,actorRole:'DRIVER',actorName:req.user.fullName,action:'TOWING_PRICE_AGREED',targetId:requestId,details:{amountToman}}});
   await tx.outbox.create({data:{requestId}});return row;
  });res.json(updated);
 });
}
module.exports={registerAgreedTowingPrice};

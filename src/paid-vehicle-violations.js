const {z}=require('zod');
const {HttpError}=require('./domain');
const {input,drivingScoreInput,createVehicleViolations}=require('./vehicle-violations');
const {spendWallet}=require('./wallet-spending');

const prices=Object.freeze({SUMMARY:39000,DETAIL:49000,DRIVING_SCORE:39000});
const purchase=z.discriminatedUnion('variant',[
 input.extend({variant:z.literal('SUMMARY'),idempotencyKey:z.string().uuid(),paymentMethod:z.enum(['GATEWAY','WALLET']).default('GATEWAY')}),
 input.extend({variant:z.literal('DETAIL'),idempotencyKey:z.string().uuid(),paymentMethod:z.enum(['GATEWAY','WALLET']).default('GATEWAY')}),
 drivingScoreInput.extend({variant:z.literal('DRIVING_SCORE'),idempotencyKey:z.string().uuid(),paymentMethod:z.enum(['GATEWAY','WALLET']).default('GATEWAY')}),
]);
function selectResult(result,variant){if(variant==='DRIVING_SCORE')return {...result,variant,data:{...result.data,negativeScore:String(result.data.negativeScore)}};return {...result,variant,data:{...result.data,...(variant==='SUMMARY'?{warnings:[],warningsCount:null}:{}),warningsCount:variant==='SUMMARY'?null:(result.data.warningsCount??result.data.warnings.length)}};}

function createPaidViolations({prisma,config,redis,gatewayService,fetchImpl}){
 const upstream=createVehicleViolations({config,redis,fetchImpl});
 async function owned(db,id,userId){const order=await db.vehicleViolationOrder.findUnique({where:{id}});if(!order||order.userId!==userId)throw new HttpError(404,'سفارش استعلام پیدا نشد.');return order;}
 async function paid(db,order){if(order.queryStatus==='REFUNDED')return null;const debit=await db.walletDebit.findUnique({where:{violationOrderId:order.id}});if(debit)return {method:'WALLET',debit};return db.gatewayCheckout.findFirst({where:{violationOrderId:order.id,userId:order.userId,status:'VERIFIED',mode:'live',amountToman:order.amountToman}});}
 async function creditPaidOrder(tx,order,errorCode){
  const checkout=await tx.gatewayCheckout.findFirst({where:{violationOrderId:order.id,userId:order.userId,status:'VERIFIED',mode:'live',amountToman:order.amountToman},orderBy:{createdAt:'desc'}});
  const debit=await tx.walletDebit.findUnique({where:{violationOrderId:order.id}});
  if(checkout&&!await tx.walletEntry.findUnique({where:{checkoutId:checkout.id}})){
   await tx.walletEntry.create({data:{userId:order.userId,checkoutId:checkout.id,amountToman:checkout.amountToman,mode:'live',kind:'SERVICE_REFUND'}});
   await tx.gatewayCheckout.update({where:{id:checkout.id},data:{status:'WALLET_REFUNDED',errorCode}});
  }else if(debit&&!await tx.walletEntry.findUnique({where:{debitRefundId:debit.id}})){
   await tx.walletEntry.create({data:{userId:order.userId,debitRefundId:debit.id,amountToman:debit.amountToman,mode:'live',kind:'SERVICE_REFUND'}});
  }
  await tx.vehicleViolationOrder.update({where:{id:order.id},data:{queryStatus:'REFUNDED',errorCode}});
 }
 async function checkout(user,body){
  const {variant,idempotencyKey,paymentMethod,...values}=purchase.parse(body);
  if(!config.VEHICLE_VIOLATION_TOKEN?.trim())throw new HttpError(503,'سرویس استعلام در حال حاضر آماده نیست.');
  if(config.ZARINPAL_MODE!=='live')throw new HttpError(503,'درگاه واقعی برای پرداخت استعلام فعال نشده است.');
  const order=await prisma.$transaction(async tx=>{
   await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${user.id}),hashtext(${idempotencyKey}))::text AS locked`;
   const found=await tx.vehicleViolationOrder.findUnique({where:{userId_idempotencyKey:{userId:user.id,idempotencyKey}}});
   if(found){if(found.variant!==variant||Object.keys(values).some(key=>found.input[key]!==values[key]))throw new HttpError(409,'اطلاعات سفارش پرداخت تغییر کرده است.');return found;}
   return tx.vehicleViolationOrder.create({data:{userId:user.id,idempotencyKey,variant,input:values,amountToman:prices[variant]}});
  });
  if(paymentMethod==='WALLET'){
   await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "VehicleViolationOrder" WHERE id=${order.id} FOR UPDATE`;
    const current=await tx.vehicleViolationOrder.findUnique({where:{id:order.id}});
    if(current.queryStatus==='REFUNDED')throw new HttpError(409,'این سفارش بازپرداخت شده است؛ لطفاً استعلام تازه‌ای ثبت کنید.');
    if(await tx.walletDebit.findUnique({where:{violationOrderId:order.id}}))return;
    if(await tx.gatewayCheckout.findFirst({where:{violationOrderId:order.id,status:{in:['CREATING','PENDING','VERIFIED']}}}))throw new HttpError(409,'برای این استعلام یک پرداخت در حال انجام یا تأییدشده وجود دارد.');
    await spendWallet(tx,user.id,{violationOrderId:order.id,amountToman:current.amountToman});
   });
   return {...await fulfill(user.id,order.id),paymentMethod:'WALLET'};
  }
  const checkout=await gatewayService.start(user,{violationOrderId:order.id,idempotencyKey});
  return {...checkout,orderId:order.id};
 }
 async function get(userId,id){
  let order=await owned(prisma,id,userId);
  if(order.queryStatus==='QUERYING'&&order.queryStartedAt&&Date.now()-order.queryStartedAt.getTime()>=90000){
   await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "VehicleViolationOrder" WHERE id=${id} FOR UPDATE`;
    const current=await tx.vehicleViolationOrder.findUnique({where:{id}});
    if(current?.queryStatus==='QUERYING'&&current.attempts===order.attempts&&current.queryStartedAt?.getTime()===order.queryStartedAt.getTime())await creditPaidOrder(tx,current,'INQUIRY_INTERRUPTED');
   });
   order=await owned(prisma,id,userId);
  }
  const payment=await paid(prisma,order),latest=await prisma.gatewayCheckout.findFirst({where:{violationOrderId:id},orderBy:{createdAt:'desc'}});
  return {id:order.id,variant:order.variant==='TOLLS'?'SUMMARY':order.variant,amountToman:order.amountToman,input:order.input,paid:!!payment,refundedToWallet:order.queryStatus==='REFUNDED',paymentMethod:payment?.method||(payment?'GATEWAY':null),idempotencyKey:order.idempotencyKey,checkoutStatus:latest?.status||null,queryStatus:order.queryStatus,attempts:order.attempts,canRetry:!!payment&&order.queryStatus!=='READY'&&order.attempts<5,result:payment&&order.queryStatus==='READY'?selectResult(order.result,order.variant==='TOLLS'?'SUMMARY':order.variant):null,error:order.queryStatus==='REFUNDED'?'به‌دلیل تکمیل‌نشدن استعلام، مبلغ به کیف پول شما برگشت داده شد.':payment&&order.queryStatus==='FAILED'?'دریافت نتیجه استعلام انجام نشد؛ می‌توانید بدون پرداخت دوباره تلاش کنید.':null};
 }
 async function history(userId){
  const [checkouts,debits]=await Promise.all([
   prisma.gatewayCheckout.findMany({where:{userId,purpose:'VIOLATION',status:{in:['VERIFIED','WALLET_REFUNDED']},mode:'live',violationOrderId:{not:null}},select:{violationOrderId:true,createdAt:true},orderBy:{createdAt:'desc'},take:100}),
   prisma.walletDebit.findMany({where:{userId,violationOrderId:{not:null}},select:{violationOrderId:true,createdAt:true},orderBy:{createdAt:'desc'},take:100}),
  ]);
  const ids=[...new Set([...checkouts,...debits].map(row=>row.violationOrderId).filter(Boolean))];
  const [orders,guestOrders]=await Promise.all([
   ids.length?prisma.vehicleViolationOrder.findMany({where:{id:{in:ids},userId,queryStatus:'READY'},orderBy:{createdAt:'desc'}}):Promise.resolve([]),
   prisma.guestVehicleViolationOrder.findMany({where:{claimedById:userId,paymentStatus:'VERIFIED',queryStatus:'READY'},orderBy:{createdAt:'desc'},take:100}),
  ]);
  return {items:[...orders.map(order=>({id:order.id,variant:order.variant==='TOLLS'?'SUMMARY':order.variant,amountToman:order.amountToman,input:order.input,createdAt:order.createdAt,result:selectResult(order.result,order.variant==='TOLLS'?'SUMMARY':order.variant)})),...guestOrders.map(order=>({id:order.id,variant:order.variant,amountToman:order.amountToman,input:order.input,createdAt:order.createdAt,result:order.result}))].sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).slice(0,100)};
 }
 async function fulfill(userId,id){
  const order=await prisma.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "VehicleViolationOrder" WHERE id=${id} FOR UPDATE`;
   const current=await owned(tx,id,userId);
   if(!await paid(tx,current))throw new HttpError(402,'ابتدا هزینه استعلام را پرداخت کنید.');
   if(current.queryStatus==='READY'||current.queryStatus==='REFUNDED')return null;
   if(current.queryStatus==='QUERYING'&&current.queryStartedAt&&Date.now()-current.queryStartedAt.getTime()<90000)return null;
   if(current.attempts>=5)throw new HttpError(409,'برای پیگیری استعلام پرداخت‌شده با پشتیبانی تماس بگیرید.');
   return tx.vehicleViolationOrder.update({where:{id},data:{queryStatus:'QUERYING',queryStartedAt:new Date(),attempts:{increment:1},errorCode:null}});
  });
  if(!order)return get(userId,id);
  try{
   const raw=order.variant==='DRIVING_SCORE'?{success:true,data:await upstream.inquireDrivingScore(userId,order.input)}:order.variant==='SUMMARY'||order.variant==='TOLLS'?await upstream.inquireSummary(userId,order.input):await upstream.inquire(userId,order.input);
   const result=selectResult(raw,order.variant);
   await prisma.vehicleViolationOrder.updateMany({where:{id,queryStatus:'QUERYING',attempts:order.attempts},data:{queryStatus:'READY',result,errorCode:null}});
  }catch{
   await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "VehicleViolationOrder" WHERE id=${id} FOR UPDATE`;
    const current=await tx.vehicleViolationOrder.findUnique({where:{id}});
    if(current?.queryStatus==='QUERYING'&&current.attempts===order.attempts)await creditPaidOrder(tx,current,'INQUIRY_FAILED');
   });
  }
  return get(userId,id);
 }
 return {checkout,get,fulfill,history};
}
function registerPaidVehicleViolations({app,auth,role,limit,config,redis,prisma,gatewayService,fetchImpl}){
 const service=createPaidViolations({prisma,config,redis,gatewayService,fetchImpl});
 app.post('/api/v1/vehicles/violations',auth,role('CUSTOMER'),async()=>{throw new HttpError(402,'ابتدا یکی از گزینه‌های استعلام را انتخاب و هزینه آن را پرداخت کنید.');});
 app.post('/api/v1/vehicles/violations/checkout',auth,role('CUSTOMER'),limit('violation-checkout',20,3600),async(req,res)=>res.set('Cache-Control','no-store').status(201).json(await service.checkout(req.user,req.body)));
 app.get('/api/v1/vehicles/violations/orders',auth,role('CUSTOMER'),async(req,res)=>res.set('Cache-Control','no-store').json(await service.history(req.user.id)));
 app.get('/api/v1/vehicles/violations/orders/:id',auth,role('CUSTOMER'),async(req,res)=>res.set('Cache-Control','no-store').json(await service.get(req.user.id,z.string().uuid().parse(req.params.id))));
 app.post('/api/v1/vehicles/violations/orders/:id/result',auth,role('CUSTOMER'),limit('violation-query',20,3600),async(req,res)=>{z.object({}).strict().parse(req.body);res.set('Cache-Control','no-store').json(await service.fulfill(req.user.id,z.string().uuid().parse(req.params.id)));});
}
module.exports={createPaidViolations,registerPaidVehicleViolations,purchase,prices,selectResult};

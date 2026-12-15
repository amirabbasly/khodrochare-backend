const {HttpError,hash}=require('./domain');
const {createPayments,lockRequest,settleEarning}=require('./payments');
const {createZarinpal}=require('./zarinpal');
const {isRequestExpired}=require('./request-expiry');
function safePayment(payment,gatewayMode='sandbox'){if(!payment)return null;const{cardNumber,accountName,attempts,...safe}=payment;return{...safe,gatewayMode};}
function createGatewayPayments(prisma,config,provider=createZarinpal(config)){
  async function releasePending(tx,paymentId,checkoutId){
    if(!await tx.gatewayCheckout.findFirst({where:{paymentId,id:{not:checkoutId},status:{in:['CREATING','PENDING']}}}))await tx.payment.updateMany({where:{id:paymentId,status:'GATEWAY_PENDING'},data:{status:'AWAITING_PAYMENT'}});
  }
  const payments=createPayments(prisma);
  const present=checkout=>({id:checkout.id,status:checkout.status,mode:checkout.mode,amountToman:checkout.amountToman,purpose:checkout.purpose,walletCredited:checkout.status==='WALLET_REFUNDED',...(checkout.purpose==='VIOLATION'?{violationOrderId:checkout.violationOrderId}:{}),...(checkout.purpose==='STORE'?{storeOrderId:checkout.storeOrderId}:{}),...(checkout.purpose==='RESERVATION'?{reservationRefundedToWallet:checkout.errorCode==='RESERVATION_REFUNDED'}:{}),refId:checkout.refId,verifiedAt:checkout.verifiedAt,url:checkout.status==='PENDING'&&provider.redirect(checkout.authority,checkout.mode)?require('./payment-entry-url').paymentEntryUrl(provider.redirect(checkout.authority,checkout.mode)):null});
  async function creditToWallet(tx,checkout,errorCode){
    if(checkout.mode!=='live')return tx.gatewayCheckout.update({where:{id:checkout.id},data:{status:'REFUND_REQUIRED',errorCode}});
    if(!await tx.walletEntry.findUnique({where:{checkoutId:checkout.id}}))await tx.walletEntry.create({data:{userId:checkout.userId,checkoutId:checkout.id,amountToman:checkout.amountToman,mode:'live',kind:'SERVICE_REFUND'}});
    if(checkout.violationOrderId)await tx.vehicleViolationOrder.updateMany({where:{id:checkout.violationOrderId,userId:checkout.userId},data:{queryStatus:'REFUNDED',errorCode}});
    if(checkout.storeOrderId){await tx.$queryRaw`SELECT id FROM "StoreOrder" WHERE id=${checkout.storeOrderId} FOR UPDATE`;const order=await tx.storeOrder.findUnique({where:{id:checkout.storeOrderId}});if(order?.status==='PENDING_PAYMENT'){await require('./store/routes').releaseOrderStock(tx,order);await tx.storeOrder.update({where:{id:order.id},data:{status:'CANCELLED'}});}}
    if(checkout.paymentId){const payment=await tx.payment.findUnique({where:{id:checkout.paymentId}});if(payment){await lockRequest(tx,payment.requestId);await tx.payment.updateMany({where:{id:payment.id,status:{in:['GATEWAY_PENDING','AWAITING_PAYMENT']}},data:{status:errorCode==='SETTLEMENT_FAILED_WALLET_CREDITED'?'AWAITING_PAYMENT':'REFUND_REQUIRED',method:'GATEWAY',verifiedAt:new Date()}});}}
    return tx.gatewayCheckout.update({where:{id:checkout.id},data:{status:'WALLET_REFUNDED',errorCode,verifiedAt:checkout.verifiedAt||new Date()}});
  }
  async function expireStoreReservations(){
    const stale=await prisma.storeOrder.findMany({where:{status:'PENDING_PAYMENT',reserveUntil:{lte:new Date()}},select:{id:true},take:100});
    for(const row of stale)await prisma.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM "StoreOrder" WHERE id=${row.id} FOR UPDATE`;const order=await tx.storeOrder.findUnique({where:{id:row.id}});if(!order||order.status!=='PENDING_PAYMENT'||order.reserveUntil>new Date())return;const checkout=await tx.gatewayCheckout.findFirst({where:{storeOrderId:order.id,status:{in:['CREATING','PENDING']}},orderBy:{createdAt:'desc'}});if(checkout&&checkout.createdAt>new Date(Date.now()-24*3600000))return;if(checkout)await tx.gatewayCheckout.updateMany({where:{id:checkout.id,status:{in:['CREATING','PENDING']}},data:{status:'FAILED',errorCode:'STORE_PAYMENT_TIMEOUT'}});await require('./store/routes').releaseOrderStock(tx,order);await tx.storeOrder.update({where:{id:order.id},data:{status:'CANCELLED'}});});
  }
  async function start(user,input){
    await expireStoreReservations();
    if([input.requestId,input.reservationRequestId,input.violationOrderId,input.storeOrderId].filter(Boolean).length>1)throw new HttpError(400,'Invalid payment target');
    const violation=input.violationOrderId?await prisma.vehicleViolationOrder.findUnique({where:{id:input.violationOrderId}}):null;
    if(input.violationOrderId&&(!violation||violation.userId!==user.id))throw new HttpError(404,'سفارش استعلام پیدا نشد.');
    if(violation&&(provider.mode!=='live'||user.role!=='CUSTOMER'))throw new HttpError(503,'پرداخت استعلام نیازمند درگاه واقعی فعال است.');
    const payment=input.requestId?await payments.getOrCreate(input.requestId,user.id):null;
    const reservation=input.reservationRequestId?await prisma.requestReservation.findUnique({where:{requestId:input.reservationRequestId},include:{request:true}}):null;
    if(input.reservationRequestId&&(!reservation||reservation.request.customerId!==user.id))throw new HttpError(404,'رزرو پیدا نشد.');
    const storeOrder=input.storeOrderId?await prisma.storeOrder.findUnique({where:{id:input.storeOrderId}}):null;
    if(input.storeOrderId&&(!storeOrder||storeOrder.userId!==user.id||user.role!=='CUSTOMER'))throw new HttpError(404,'سفارش فروشگاه پیدا نشد.');
    if(storeOrder&&storeOrder.status!=='PENDING_PAYMENT')throw new HttpError(409,'این سفارش دیگر در انتظار پرداخت نیست.');
    if(reservation&&provider.mode!=='live')throw new HttpError(503,'پرداخت رزرو نیازمند درگاه واقعی فعال است.');
    if(reservation&&(reservation.status!=='AWAITING'||reservation.request.status!=='AWAITING_RESERVATION'))throw new HttpError(409,'این رزرو قبلاً تعیین تکلیف شده است.');
    const amountToman=violation?.amountToman??reservation?.amountToman??storeOrder?.totalToman??(payment?require('./reservations').remainingAmount(payment):input.amountToman);
    require('./gateway-limits').assertGatewayAmount(amountToman,config);
    const checkout=await prisma.$transaction(async tx=>{
      if(violation){
        await tx.$queryRaw`SELECT id FROM "VehicleViolationOrder" WHERE id=${violation.id} FOR UPDATE`;
        if(await tx.gatewayCheckout.findFirst({where:{violationOrderId:violation.id,status:'VERIFIED',mode:'live'}}))throw new HttpError(409,'هزینه این استعلام قبلاً پرداخت شده است.');
      }
      if(reservation){await tx.$queryRaw`SELECT id FROM "User" WHERE id=${user.id} FOR UPDATE`;await lockRequest(tx,reservation.requestId);const fresh=await tx.assistanceRequest.findUnique({where:{id:reservation.requestId}});if(fresh.status!=='AWAITING_RESERVATION')throw new HttpError(409,'وضعیت رزرو تغییر کرده است.');}
      if(storeOrder){await tx.$queryRaw`SELECT id FROM "StoreOrder" WHERE id=${storeOrder.id} FOR UPDATE`;const fresh=await tx.storeOrder.findUnique({where:{id:storeOrder.id}});if(fresh.status!=='PENDING_PAYMENT'||fresh.reserveUntil<=new Date())throw new HttpError(409,'مهلت یا وضعیت سفارش تغییر کرده؛ سبد را دوباره ثبت کنید.');}
      if(payment){
        await lockRequest(tx,payment.requestId);
        const request=await tx.assistanceRequest.findUnique({where:{id:payment.requestId}});
        if(request?.status==='CANCELLED')throw new HttpError(409,'Cancelled request cannot be paid');
        if(request&&isRequestExpired(request))throw new HttpError(409,'Expired request cannot be paid');
        const current=await tx.payment.findUnique({where:{id:payment.id}});
        if(current.status==='VERIFIED'||provider.mode==='sandbox'&&current.status==='SANDBOX_VERIFIED')throw new HttpError(409,'Payment is already verified');
        if(current.status==='SUBMITTED')throw new HttpError(409,'Legacy payment requires review');
      }
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${user.id}),hashtext(${input.idempotencyKey}))::text AS locked`;
      const existing=await tx.gatewayCheckout.findUnique({where:{userId_idempotencyKey:{userId:user.id,idempotencyKey:input.idempotencyKey}}});
      if(existing){if(existing.amountToman!==amountToman||existing.paymentId!==(payment?.id||null)||(existing.reservationId||null)!==(reservation?.id||null)||existing.mode!==provider.mode||(existing.violationOrderId||null)!==(violation?.id||null)||(existing.storeOrderId||null)!==(storeOrder?.id||null))throw new HttpError(409,'Payment attempt changed');return existing;}
      if(violation){const pending=await tx.gatewayCheckout.findFirst({where:{violationOrderId:violation.id,status:{in:['CREATING','PENDING']}}});if(pending){if(pending.mode!==provider.mode)throw new HttpError(409,'ابتدا پرداخت قبلی را تعیین تکلیف کنید.');if(pending.status==='CREATING'&&Date.now()-pending.createdAt.getTime()>120000)await tx.gatewayCheckout.update({where:{id:pending.id},data:{status:'FAILED',errorCode:'REQUEST_EXPIRED'}});else return pending;}}
      if(reservation){const pending=await tx.gatewayCheckout.findFirst({where:{reservationId:reservation.id,status:{in:['CREATING','PENDING']}}});if(pending){if(pending.mode!==provider.mode)throw new HttpError(409,'ابتدا پرداخت قبلی را تعیین تکلیف کنید.');if(pending.status==='CREATING'&&Date.now()-pending.createdAt.getTime()>120000)await tx.gatewayCheckout.update({where:{id:pending.id},data:{status:'FAILED',errorCode:'REQUEST_EXPIRED'}});else return pending;}}
      if(storeOrder){const pending=await tx.gatewayCheckout.findFirst({where:{storeOrderId:storeOrder.id,status:{in:['CREATING','PENDING']}}});if(pending){if(pending.mode!==provider.mode)throw new HttpError(409,'ابتدا پرداخت قبلی را تعیین تکلیف کنید.');if(pending.status==='CREATING'&&Date.now()-pending.createdAt.getTime()>120000)await tx.gatewayCheckout.update({where:{id:pending.id},data:{status:'FAILED',errorCode:'REQUEST_EXPIRED'}});else return pending;}}
      if(payment){
        const pending=await tx.gatewayCheckout.findFirst({where:{paymentId:payment.id,status:{in:['CREATING','PENDING']}}});
        if(pending){
          if(pending.mode==='sandbox'&&provider.mode==='live')await tx.gatewayCheckout.update({where:{id:pending.id},data:{status:'CANCELLED',errorCode:'ENVIRONMENT_CHANGED'}});
          else if(pending.status==='CREATING'&&Date.now()-pending.createdAt.getTime()>120000)await tx.gatewayCheckout.update({where:{id:pending.id},data:{status:'FAILED',errorCode:'REQUEST_EXPIRED'}});
          else{if(pending.mode!==provider.mode)throw new HttpError(409,'Finish the existing payment attempt first');return pending;}
        }
        await tx.payment.update({where:{id:payment.id},data:{status:'GATEWAY_PENDING'}});
      }
      return tx.gatewayCheckout.create({data:{userId:user.id,paymentId:payment?.id||null,...(reservation?{reservationId:reservation.id}:{}),...(violation?{violationOrderId:violation.id}:{}),...(storeOrder?{storeOrderId:storeOrder.id}:{}),purpose:violation?'VIOLATION':reservation?'RESERVATION':storeOrder?'STORE':payment?'REQUEST':'WALLET',amountToman,mode:provider.mode,merchantHash:hash(provider.merchant()),idempotencyKey:input.idempotencyKey}});
    });
    if(checkout.status==='PENDING'||checkout.status==='VERIFIED')return present(checkout);
    if(checkout.status!=='CREATING')throw new HttpError(409,'Start a new payment attempt');
    // Only the creator may contact the gateway; concurrent duplicate submissions reuse it.
    const lease=await prisma.gatewayCheckout.updateMany({where:{id:checkout.id,status:'CREATING',errorCode:null},data:{errorCode:'REQUESTING'}});
    if(!lease.count)throw new HttpError(409,'Payment request is being created');
    try{
      const callback=new URL(config.PAYMENT_CALLBACK_URL||'https://api.khodrochare.ir/api/v1/payments/zarinpal/callback');callback.searchParams.set('checkout',checkout.id);
      const result=await provider.request({amountToman,callbackUrl:callback.href,description:violation?'پرداخت هزینه استعلام خلافی خودرو':reservation?'پرداخت رزرو امانی خودروچاره':storeOrder?'پرداخت سفارش فروشگاه لوازم یدکی خودرو چاره':payment?'پرداخت خدمات خودرو چاره':'شارژ کیف پول خودرو چاره',mobile:user.phone});
      return present(await prisma.gatewayCheckout.update({where:{id:checkout.id},data:{authority:result.authority,status:'PENDING',errorCode:null}}));
    }catch(error){
      await prisma.$transaction(async tx=>{if(payment)await lockRequest(tx,payment.requestId);await tx.gatewayCheckout.updateMany({where:{id:checkout.id,status:'CREATING'},data:{status:'FAILED',errorCode:'REQUEST_FAILED'}});if(payment)await tx.payment.updateMany({where:{id:payment.id,status:'GATEWAY_PENDING'},data:{status:'AWAITING_PAYMENT'}});});
      throw error;
    }
  }
  async function verify(id,authority,status){
    const checkout=await prisma.gatewayCheckout.findUnique({where:{id}});
    if(!checkout||!checkout.authority||checkout.authority!==authority)throw new HttpError(404,'Payment attempt not found');
    if(checkout.status==='VERIFIED'||checkout.status==='WALLET_REFUNDED')return checkout;
    if(status!=='OK'){
      return prisma.$transaction(async tx=>{
        if(checkout.paymentId){const payment=await tx.payment.findUnique({where:{id:checkout.paymentId}});await lockRequest(tx,payment.requestId);}
        if(checkout.storeOrderId)await tx.$queryRaw`SELECT id FROM "StoreOrder" WHERE id=${checkout.storeOrderId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "GatewayCheckout" WHERE id=${id} FOR UPDATE`;
        const current=await tx.gatewayCheckout.findUnique({where:{id}});if(current.status==='VERIFIED'||current.status==='WALLET_REFUNDED')return current;
        const cancelled=await tx.gatewayCheckout.update({where:{id},data:{status:'CANCELLED'}});
        if(checkout.storeOrderId){const order=await tx.storeOrder.findUnique({where:{id:checkout.storeOrderId}});if(order?.status==='PENDING_PAYMENT'){await require('./store/routes').releaseOrderStock(tx,order);await tx.storeOrder.update({where:{id:order.id},data:{status:'CANCELLED'}});}}
        if(checkout.paymentId)await releasePending(tx,checkout.paymentId,checkout.id);
        return cancelled;
      });
    }
    if(checkout.merchantHash!==hash(provider.merchant(checkout.mode)))throw new HttpError(409,'Payment credentials changed');
    const result=await provider.verify(checkout);
    try{return await prisma.$transaction(async tx=>{
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${checkout.userId} FOR UPDATE`;
      if(checkout.reservationId){const reservation=await tx.requestReservation.findUnique({where:{id:checkout.reservationId},include:{request:true}});await lockRequest(tx,reservation.requestId);}
      if(checkout.storeOrderId)await tx.$queryRaw`SELECT id FROM "StoreOrder" WHERE id=${checkout.storeOrderId} FOR UPDATE`;
      const payment=checkout.paymentId?await tx.payment.findUnique({where:{id:checkout.paymentId}}):null;
      if(payment)await lockRequest(tx,payment.requestId);
      await tx.$queryRaw`SELECT id FROM "GatewayCheckout" WHERE id=${id} FOR UPDATE`;
      const current=await tx.gatewayCheckout.findUnique({where:{id}});if(current.status==='VERIFIED')return current;
      const updated=await tx.gatewayCheckout.update({where:{id},data:{status:'VERIFIED',refId:result.refId,verifiedAt:new Date(),errorCode:null}});
      if(checkout.purpose==='OPERATOR_LINK'){
        const link=await tx.operatorPaymentLink.findUnique({where:{id:checkout.operatorPaymentLinkId}});
        if(!link||link.driverId!==checkout.userId||link.amountToman!==checkout.amountToman)return creditToWallet(tx,checkout,'OPERATOR_LINK_SETTLEMENT_FAILED');
        await tx.operatorPaymentLink.update({where:{id:link.id},data:{status:'PAID',paidAt:new Date()}});
        return updated;
      }
      if(checkout.purpose==='VIOLATION'){
        const order=await tx.vehicleViolationOrder.findUnique({where:{id:checkout.violationOrderId}});
        if(!order||order.userId!==checkout.userId||order.amountToman!==checkout.amountToman)return creditToWallet(tx,checkout,'VIOLATION_ORDER_SETTLEMENT_FAILED');
        return updated;
      }
      if(checkout.purpose==='STORE'){
        const order=await tx.storeOrder.findUnique({where:{id:checkout.storeOrderId}});
        if(!order||order.userId!==checkout.userId||order.totalToman!==checkout.amountToman||order.status!=='PENDING_PAYMENT')return creditToWallet(tx,checkout,'STORE_ORDER_SETTLEMENT_FAILED');
        await tx.storeOrder.update({where:{id:order.id},data:{status:checkout.mode==='live'?'PAID':'TEST_PAID',paymentMode:checkout.mode,paidAt:new Date()}});
        return updated;
      }
      if(checkout.purpose==='RESERVATION'){const result=await require('./reservations').settleReservation(tx,checkout);if(result==='REFUNDED')return tx.gatewayCheckout.update({where:{id},data:{errorCode:'RESERVATION_REFUNDED'}});}
      else if(checkout.purpose==='WALLET')await tx.walletEntry.create({data:{userId:checkout.userId,checkoutId:id,amountToman:checkout.amountToman,mode:checkout.mode}});
      else{
        const latest=await tx.payment.findUnique({where:{id:payment.id}});
        if(latest.status==='VERIFIED'&&checkout.mode==='live')return creditToWallet(tx,checkout,'DUPLICATE_PAYMENT_CREDITED');
        const request=await tx.assistanceRequest.findUnique({where:{id:payment.requestId}});
        const status=request.status==='CANCELLED'||isRequestExpired(request)?'REFUND_REQUIRED':checkout.mode==='sandbox'?'SANDBOX_VERIFIED':'VERIFIED';
        const livePending=checkout.mode==='sandbox'&&await tx.gatewayCheckout.findFirst({where:{paymentId:payment.id,mode:'live',status:{in:['CREATING','PENDING']}}});
        if(latest.status!=='VERIFIED'&&!livePending)await tx.payment.update({where:{id:payment.id},data:{status,method:'GATEWAY',verifiedAt:new Date()}});
        await settleEarning(tx,payment.requestId);
        if (status === 'VERIFIED' && require('./reservations').needsFinalQuote(request) && request.operationsStartedAt && !request.driverCommissionConfirmedAt) await tx.assistanceRequest.update({where:{id:request.id},data:{driverCommissionConfirmedAt:new Date()}});
        await tx.outbox.create({data:{requestId:payment.requestId}});
        if(status==='REFUND_REQUIRED')return creditToWallet(tx,checkout,'REQUEST_SETTLEMENT_FAILED');
      }
      return updated;
    });}catch(error){
      if(checkout.mode==='live'){
        try{return await prisma.$transaction(async tx=>{
          await tx.$queryRaw`SELECT id FROM "User" WHERE id=${checkout.userId} FOR UPDATE`;
          if(checkout.reservationId){const reservation=await tx.requestReservation.findUnique({where:{id:checkout.reservationId},include:{request:true}});if(reservation)await lockRequest(tx,reservation.requestId);}
          if(checkout.storeOrderId)await tx.$queryRaw`SELECT id FROM "StoreOrder" WHERE id=${checkout.storeOrderId} FOR UPDATE`;
          if(checkout.violationOrderId)await tx.$queryRaw`SELECT id FROM "VehicleViolationOrder" WHERE id=${checkout.violationOrderId} FOR UPDATE`;
          if(checkout.paymentId){const payment=await tx.payment.findUnique({where:{id:checkout.paymentId}});if(payment)await lockRequest(tx,payment.requestId);}
          await tx.$queryRaw`SELECT id FROM "GatewayCheckout" WHERE id=${id} FOR UPDATE`;
          const current=await tx.gatewayCheckout.findUnique({where:{id}});
          if(current.status==='VERIFIED'||current.status==='WALLET_REFUNDED')return current;
          if(current.status!=='PENDING')return current;
          return creditToWallet(tx,current,'SETTLEMENT_FAILED_WALLET_CREDITED');
        });}catch{}
      }
      throw error;
    }
  }
  async function wallet(userId){
    return prisma.$transaction(async tx=>{
      const [summary,groups,entries,debits,income]=await Promise.all([
        require('./wallet-summary').walletSummary(tx,userId),
        tx.walletEntry.groupBy({by:['mode'],where:{userId},_sum:{amountToman:true}}),
        tx.walletEntry.findMany({where:{userId},orderBy:{createdAt:'desc'},take:50,select:{id:true,mode:true,amountToman:true,createdAt:true,kind:true,payment:{select:{requestId:true,amountToman:true,commissionToman:true,commissionPercent:true}}}}),
        tx.walletDebit.findMany({where:{userId},orderBy:{createdAt:'desc'},take:50}),
        tx.driverEarning.findMany({where:{driverId:userId,payment:{method:{not:'CASH'}}},orderBy:{createdAt:'desc'},take:50,select:{id:true,amountToman:true,createdAt:true}}),
      ]);
      const history=[...entries.map(entry=>({...entry,kind:['CASH_SETTLEMENT','RESERVATION_REFUND','WITHDRAWAL','WITHDRAWAL_REFUND','SERVICE_REFUND'].includes(entry.kind)?entry.kind:entry.amountToman<0?'CASH_COMMISSION':'TOPUP'})),...debits.map(entry=>({...entry,mode:'live',amountToman:-entry.amountToman,kind:entry.goldFundingId?'GOLD_FUNDING':entry.hallOrderId?'HALL_PAYMENT':entry.storeOrderId?'STORE_PAYMENT':entry.violationOrderId?'VIOLATION_PAYMENT':entry.reservationId?'RESERVATION_PAYMENT':'REQUEST_PAYMENT'})),...income.map(entry=>({...entry,mode:'live',kind:'SERVICE_EARNING'}))].sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).slice(0,50);
      const analytics=await require('./wallet-analytics').walletAnalytics(tx,userId);
      return {minimumGatewayAmountToman:require('./gateway-limits').gatewayMinimum(config),analytics,balanceToman:summary.balanceToman,summary,sandboxBalanceToman:groups.find(g=>g.mode==='sandbox')?._sum.amountToman||0,mode:provider.mode,entries:history};
    },{isolationLevel:'RepeatableRead'});
  }

  return{start,verify,wallet,present};
}
module.exports={createGatewayPayments,safePayment};

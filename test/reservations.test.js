const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite'),{PGLiteSocketServer}=require('@electric-sql/pglite-socket'),{PrismaClient,Prisma}=require('@prisma/client');
const {createServices}=require('../src/services'),{createGatewayPayments}=require('../src/gateway-payments'),{createPayments}=require('../src/payments');
const {hash}=require('../src/domain');
const {cancelForNoAgreement}=require('../src/reservations'),{findUnfinished}=require('../src/unfinished-requests'),{walletBalance}=require('../src/wallet-spending');
test('real reservation lifecycle: hidden until verified, active locks, extra quote, escrow refund, cash/online/wallet settlement and retries',{timeout:120000},async()=>{
 const fsReadMigration=name=>require('node:fs/promises').readFile(require('node:path').join(__dirname,'../prisma/migrations',name,'migration.sql'),'utf8');
 const db=await PGlite.create(),tcp=new PGLiteSocketServer({db,host:'127.0.0.1',port:0});let prisma,server;
 try{
  for(const e of Prisma.dmmf.datamodel.enums)await db.exec(`CREATE TYPE "${e.name}" AS ENUM (${e.values.map(v=>`'${v.name}'`).join(',')})`);
  for(const model of Prisma.dmmf.datamodel.models){const columns=model.fields.filter(f=>f.kind!=='object').map(f=>{const type=f.kind==='enum'?`"${f.type}"`:({String:'TEXT',Int:'INTEGER',BigInt:'BIGINT',Float:'DOUBLE PRECISION',Boolean:'BOOLEAN',DateTime:'TIMESTAMP(3)',Json:'JSONB'}[f.type]);if(!type)return null;let def='';if(f.isList)def=" DEFAULT '{}'";else if(f.default?.name==='now'||f.isUpdatedAt)def=' DEFAULT CURRENT_TIMESTAMP';else if(f.hasDefaultValue&&typeof f.default!=='object')def=' DEFAULT '+(typeof f.default==='boolean'?(f.default?'TRUE':'FALSE'):typeof f.default==='number'?f.default:`'${f.default}'`);return `"${f.name}" ${type}${f.isList?'[]':''}${f.isId?' PRIMARY KEY':f.isUnique?' UNIQUE':f.isRequired?' NOT NULL':''}${def}`;}).filter(Boolean);await db.exec(`CREATE TABLE "${model.name}" (${columns.join(',')})`);}
  await db.exec('CREATE UNIQUE INDEX checkout_key ON "GatewayCheckout"("userId","idempotencyKey")');
  await db.exec(await require('node:fs/promises').readFile(require('node:path').join(__dirname,'../prisma/migrations/202612020001_request_reservations/migration.sql'),'utf8'));
  await tcp.start();prisma=new PrismaClient({datasources:{db:{url:`postgresql://postgres:postgres@${tcp.getServerConn()}/postgres?connection_limit=1`}},transactionOptions:{timeout:20000}});
  const config={RESERVATION_ENABLED:true,ZARINPAL_MODE:'live',SESSION_DAYS:90,TRUST_PROXY:0,origins:[],UPLOAD_DIR:'unused',LOCATION_MAX_AGE_SECONDS:120,OPERATOR_BRIDGE_SECRET:'reservation-operator-secret-01234567890123456789'},redis={eval:async()=>1,set:async()=>'OK'};
  // PostGIS point writes are outside the money/state behavior under test.
  const transaction=prisma.$transaction.bind(prisma);const servicesDb={...prisma,$transaction:fn=>transaction(tx=>fn({...tx,$executeRaw:async()=>1}))};
  const services=createServices({prisma:servicesDb,config,redis,io:{}}),customer=await prisma.user.create({data:{role:'CUSTOMER',fullName:'مشتری',phone:'09120000011',services:[]}}),driver=await prisma.user.create({data:{role:'DRIVER',fullName:'امدادگر',phone:'09120000022',services:['REPAIR','TOWING','INSPECTION','MOBILE_CARWASH','PERIODIC_SERVICE'],verificationStatus:'APPROVED'}});
  services.authenticateSession=undefined;services.authenticate=async token=>token==='driver'?driver:customer;
  server=require('../src/app').createApp({prisma,config,redis,io:{},services}).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  async function call(path,body,token='customer',method='POST',actorRole){const url='/api/v1'+path,headers={'Content-Type':'application/json',Authorization:'Bearer '+token};if(actorRole){const time=String(Date.now()),nonce=randomUUID(),actor=Buffer.from(JSON.stringify({id:'admin-test',role:actorRole,name:'operator'})).toString('base64url');Object.assign(headers,{'X-Operator-Time':time,'X-Operator-Nonce':nonce,'X-Operator-Actor':actor,'X-Operator-Signature':require('../src/operator/auth').bridgeSignature(config.OPERATOR_BRIDGE_SECRET,method,url,time,nonce,actor,body)});}const response=await fetch('http://127.0.0.1:'+server.address().port+url,{method,headers,...(method==='GET'?{}:{body:JSON.stringify(body)})});return {status:response.status,data:await response.json()};}
  let calls=0;const provider={mode:'live',merchant:()=> 'merchant',request:async()=>({authority:'A'+String(++calls).padStart(35,'0')}),verify:async()=>({refId:String(calls)}),redirect:authority=>'https://payment.zarinpal.com/pg/StartPay/'+authority};const gateway=createGatewayPayments(prisma,config,provider);
  const input={vehicleName:'تیبا',vehiclePlate:'12 ب 345',origin:{latitude:35.7,longitude:51.4},problem:'روشن نمی‌شود'};
  async function draft(service='REPAIR'){const c=require('../src/onsite-services').catalog(config);return services.createRequest(customer,{...input,...(c.services[service]?{tariffVersion:c.version,vehicleClass:'SEDAN',options:[c.services[service][0].code]}:{})},service);}
  async function reserve(request){const started=await gateway.start(customer,{reservationRequestId:request.id,idempotencyKey:randomUUID()}),checkout=await prisma.gatewayCheckout.findUnique({where:{id:started.id}});await gateway.verify(checkout.id,checkout.authority,'OK');await gateway.verify(checkout.id,checkout.authority,'OK');return checkout;}
  const request=await draft();assert.equal(request.status,'AWAITING_RESERVATION');assert.equal(await prisma.assistanceRequest.count({where:{status:'PENDING'}}),0);assert.equal(request.priceToman,800000);const unresolved=await call('/requests/unresolved',undefined,'customer','GET');assert.equal(unresolved.data.request.id,request.id);
  await assert.rejects(draft(),error=>error.status===409);assert.equal((await findUnfinished(prisma,customer,config)).id,request.id);
  await db.exec(`ALTER TABLE "GatewayCheckout" ADD CONSTRAINT gateway_purpose CHECK(purpose IN ('REQUEST','WALLET')); ALTER TABLE "GatewayCheckout" ADD CONSTRAINT gateway_target CHECK((purpose='REQUEST' AND "paymentId" IS NOT NULL) OR (purpose='WALLET' AND "paymentId" IS NULL));`);
  await assert.rejects(gateway.start(customer,{reservationRequestId:request.id,idempotencyKey:randomUUID()}),error=>error.message.includes('gateway_purpose'));assert.equal(calls,0);
  await db.exec(await fsReadMigration('202612040001_reservation_gateway_targets'));
  const orphan=await prisma.gatewayCheckout.create({data:{userId:customer.id,purpose:'RESERVATION',reservationId:(await prisma.requestReservation.findUnique({where:{requestId:request.id}})).id,mode:'live',amountToman:800000,merchantHash:hash('merchant'),idempotencyKey:randomUUID(),status:'CREATING',errorCode:'REQUESTING',createdAt:new Date(Date.now()-180000)}});
  const started=await gateway.start(customer,{reservationRequestId:request.id,idempotencyKey:randomUUID()});const second=await gateway.start(customer,{reservationRequestId:request.id,idempotencyKey:randomUUID()});assert.equal(started.id,second.id);assert.equal(calls,1);assert.equal((await prisma.gatewayCheckout.findUnique({where:{id:orphan.id}})).status,'FAILED');
  const checkout=await prisma.gatewayCheckout.findUnique({where:{id:started.id}});await gateway.verify(checkout.id,checkout.authority,'OK');assert.equal((await prisma.assistanceRequest.findUnique({where:{id:request.id}})).status,'PENDING');assert.equal(await walletBalance(prisma,customer.id),0);
  await cancelForNoAgreement(prisma,request.id,customer);await cancelForNoAgreement(prisma,request.id,customer);await gateway.verify(checkout.id,checkout.authority,'OK');assert.equal(await walletBalance(prisma,customer.id),800000);assert.equal(await prisma.walletEntry.count({where:{reservationRefundId:{not:null}}}),1);
  // Every service uses the same entry snapshot and mandatory final quote.
  for(const service of ['REPAIR','MOBILE_CARWASH','PERIODIC_SERVICE','INSPECTION','TOWING']){
   if(service!=='REPAIR')await prisma.serviceEntryFee.create({data:{service,amountToman:100000}});
   // Towing routing is tested separately: create its already validated draft here.
   const job=service==='TOWING'?await prisma.assistanceRequest.create({data:{...input,origin:undefined,originLat:35.7,originLng:51.4,customerId:customer.id,service,status:'AWAITING_RESERVATION',priceToman:100000,reservationRequiredToman:100000}}):await draft(service);
   if(service==='TOWING')await prisma.requestReservation.create({data:{requestId:job.id,amountToman:100000}});
   await reserve(job);await prisma.assistanceRequest.update({where:{id:job.id},data:{driverId:driver.id,status:'ARRIVED'}});assert.equal((await findUnfinished(prisma,driver,config)).id,job.id);
   await assert.rejects(createPayments(prisma).getOrCreate(job.id,customer.id),error=>error.status===409);
   const extra=200000;
   const blocked=await call('/requests/'+randomUUID()+'/accept',{},'driver');assert.equal(blocked.status,409);assert.match(blocked.data.error,/یک بار شما نهایی نشده/);
   assert.equal((await call('/requests/'+job.id+'/parts-quote',{},'driver')).status,400);
   assert.equal((await call('/requests/'+job.id+'/operations/start',{},'driver')).status,409);
   const proposed=await call('/requests/'+job.id+'/parts-quote',{amountToman:extra},'driver');assert.equal(proposed.status,200,JSON.stringify(proposed.data));
   assert.equal((await call('/requests/'+job.id+'/parts-quote/approve',{version:proposed.data.partsQuoteVersion})).status,200);
   assert.equal((await call('/requests/'+job.id+'/operations/start',{},'driver')).status,200);

   const invoice=await createPayments(prisma).getOrCreate(job.id,customer.id);assert.equal(invoice.amountToman,job.priceToman+extra);assert.equal(invoice.reservationToman,job.priceToman);
   if(service==='REPAIR'){
    const before=await walletBalance(prisma,driver.id);await require('../src/cash-payments').createCashPayments(prisma).confirm(job.id,driver.id,{allowUnreported:true});const after=await walletBalance(prisma,driver.id);assert.equal(after-before,800000-invoice.commissionToman);assert.equal(after-before+extra,invoice.driverShareToman);await require('../src/cash-payments').createCashPayments(prisma).confirm(job.id,driver.id,{allowUnreported:true});assert.equal(await walletBalance(prisma,driver.id),after);
   }else if(service==='PERIODIC_SERVICE'){
    const before=await walletBalance(prisma,customer.id);await require('../src/wallet-spending').payRequestWithWallet(prisma,job.id,customer.id);assert.equal(await walletBalance(prisma,customer.id),before-extra);
   }else{const payment=await gateway.start(customer,{requestId:job.id,idempotencyKey:randomUUID()});assert.equal(payment.amountToman,extra);const check=await prisma.gatewayCheckout.findUnique({where:{id:payment.id}});await gateway.verify(check.id,check.authority,'OK');await gateway.verify(check.id,check.authority,'OK');}
   assert.equal((await prisma.requestReservation.findUnique({where:{requestId:job.id}})).status,'APPLIED');await prisma.assistanceRequest.update({where:{id:job.id},data:{status:'COMPLETED'}});assert.equal(await findUnfinished(prisma,driver,config),null);
  }
  const late=await draft(),pending=await gateway.start(customer,{reservationRequestId:late.id,idempotencyKey:randomUUID()});await cancelForNoAgreement(prisma,late.id,customer);const before=await walletBalance(prisma,customer.id),lateCheckout=await prisma.gatewayCheckout.findUnique({where:{id:pending.id}});await gateway.verify(pending.id,lateCheckout.authority,'OK');await gateway.verify(pending.id,lateCheckout.authority,'OK');assert.equal(await walletBalance(prisma,customer.id),before+800000);assert.equal((await prisma.assistanceRequest.findUnique({where:{id:late.id}})).status,'CANCELLED');
  const expiring=await draft();await reserve(expiring);await prisma.assistanceRequest.update({where:{id:expiring.id},data:{createdAt:new Date(Date.now()-7*3600000)}});const beforeExpiry=await walletBalance(prisma,customer.id);assert.equal(await require('../src/request-expiry').expirePendingRequests(prisma),1);assert.equal(await walletBalance(prisma,customer.id),beforeExpiry+800000);assert.equal(await require('../src/request-expiry').expirePendingRequests(prisma),0);
  assert.equal((await call('/operator/entry-fees',undefined,'customer','GET','operator')).status,403);
  const rates=await call('/operator/entry-fees',undefined,'customer','GET','admin');assert.equal(rates.status,200);const old=rates.data.items.find(row=>row.service==='REPAIR');
  assert.equal((await call('/operator/entry-fees/REPAIR',{amountToman:900000,version:old.version},'customer','PUT','operator')).status,403);
  assert.equal((await call('/operator/entry-fees/REPAIR',{amountToman:9999,version:old.version},'customer','PUT','admin')).status,400);
  assert.equal((await call('/operator/entry-fees/REPAIR',{amountToman:900000,version:old.version},'customer','PUT','admin')).status,200);
  assert.equal((await call('/operator/entry-fees/REPAIR',{amountToman:900000,version:old.version},'customer','PUT','admin')).status,409);
  const newPrice=await draft();assert.equal(newPrice.priceToman,900000);assert.equal((await prisma.assistanceRequest.findUnique({where:{id:request.id}})).priceToman,800000);
  assert.equal(gateway.present(await prisma.gatewayCheckout.findUnique({where:{id:pending.id}})).reservationRefundedToWallet,true);
  // Exercise the public reservation route and the real Zarinpal adapter together.
  config.ZARINPAL_MERCHANT_ID='11111111-2222-4333-8444-555555555555';const originalFetch=global.fetch,sdkCalls=[];
  try{global.fetch=async(url,options)=>{if(String(url).startsWith('https://payment.zarinpal.com/')){sdkCalls.push(JSON.parse(options.body));return new Response(JSON.stringify({data:String(url).includes('/request.json')?{code:100,authority:'A'+'z'.repeat(35)}:{code:100,ref_id:987654}}),{status:200});}return originalFetch(url,options);};
   await new Promise(resolve=>server.close(resolve));server=require('../src/app').createApp({prisma,config,redis,io:{},services}).listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
   const http=await call('/requests/'+newPrice.id+'/reservation/checkout',{idempotencyKey:randomUUID()});assert.equal(http.status,201,JSON.stringify(http.data));assert.equal(http.data.amountToman,900000);assert.equal(new URL(http.data.url).origin,'https://khodrochare.ir');assert.match(new URL(http.data.url).searchParams.get('to'),/^https:\/\/payment\.zarinpal\.com\/pg\/StartPay\//);
   assert.equal((await call('/payments/checkouts/'+http.data.id+'/verify',{})).status,200);assert.equal((await call('/payments/checkouts/'+http.data.id+'/verify',{})).status,200);assert.equal(sdkCalls.length,2);assert.ok(sdkCalls.every(body=>body.amount===9000000));assert.equal((await prisma.assistanceRequest.findUnique({where:{id:newPrice.id}})).status,'PENDING');
  }finally{global.fetch=originalFetch;}

  // Apply the actual resolution migration, then exercise decisions through HTTP.
  await db.exec('ALTER TABLE "AssistanceRequest" DROP COLUMN "resolutionOutcome", DROP COLUMN "resolutionNote", DROP COLUMN "resolvedBy", DROP COLUMN "resolvedAt"');
  await db.exec(await fsReadMigration('202612040002_request_resolution'));
  await cancelForNoAgreement(prisma,newPrice.id,customer);
  const resolved=await draft();await reserve(resolved);
  await prisma.assistanceRequest.update({where:{id:resolved.id},data:{driverId:driver.id,status:'ACCEPTED'}});
  assert.equal((await call('/requests/'+resolved.id+'/resolve',{outcome:'CASH_PAID'})).status,400);
  const badActor=await prisma.user.create({data:{role:'CUSTOMER',fullName:'Unrelated customer',phone:'09120000033',services:[]}});
  await assert.rejects(require('../src/request-resolution').resolveRequest(prisma,resolved.id,badActor,{outcome:'NO_AGREEMENT'}),error=>error.status===404);
  const cash=await call('/requests/'+resolved.id+'/resolve',{outcome:'CASH_PAID',finalExtraToman:200000,note:'Paid directly to the driver'});
  assert.equal(cash.status,200,JSON.stringify(cash.data));assert.equal(cash.data.status,'COMPLETED');assert.equal(cash.data.resolvedBy,customer.id);
  const cashBill=await prisma.payment.findUnique({where:{requestId:resolved.id}});assert.equal(cashBill.amountToman,1100000);assert.equal(cashBill.status,'VERIFIED');assert.equal(cashBill.method,'CASH');
  assert.equal((await prisma.walletEntry.findUnique({where:{paymentId:cashBill.id}})).amountToman,570000);
  const repeated=await call('/requests/'+resolved.id+'/resolve',{outcome:'NO_AGREEMENT'},'driver');assert.equal(repeated.data.resolutionOutcome,'CASH_PAID');
  assert.equal(await prisma.walletEntry.count({where:{paymentId:cashBill.id}}),1);
  assert.equal(await findUnfinished(prisma,driver,config),null);assert.equal(await findUnfinished(prisma,customer,config),null);
  const noDeal=await draft();await reserve(noDeal);await prisma.assistanceRequest.update({where:{id:noDeal.id},data:{driverId:driver.id,status:'ARRIVED',operationsStartedAt:new Date()}});
  const refundBefore=await walletBalance(prisma,customer.id);
  const decisions=await Promise.all([call('/requests/'+noDeal.id+'/resolve',{outcome:'NO_AGREEMENT',note:'No agreement'},'driver'),call('/requests/'+noDeal.id+'/resolve',{outcome:'CASH_PAID',finalExtraToman:200000})]);
  assert.ok(decisions.every(result=>result.status===200));assert.equal(decisions[0].data.resolutionOutcome,decisions[1].data.resolutionOutcome);
  const final=await prisma.assistanceRequest.findUnique({where:{id:noDeal.id}});
  if(final.resolutionOutcome==='NO_AGREEMENT'){assert.equal(await walletBalance(prisma,customer.id),refundBefore+900000);assert.equal(await prisma.walletEntry.count({where:{reservationRefundId:(await prisma.requestReservation.findUnique({where:{requestId:noDeal.id}})).id}}),1);}else assert.equal(await prisma.walletEntry.count({where:{paymentId:(await prisma.payment.findUnique({where:{requestId:noDeal.id}})).id}}),1);
  const failedDeal=await draft();await reserve(failedDeal);await prisma.assistanceRequest.update({where:{id:failedDeal.id},data:{driverId:driver.id,status:'ARRIVED',operationsStartedAt:new Date(),partsApprovedToman:100000}});
  const openBill=await createPayments(prisma).getOrCreate(failedDeal.id,customer.id),beforeRefund=await walletBalance(prisma,customer.id);
  const cancelled=await call('/requests/'+failedDeal.id+'/resolve',{outcome:'NO_AGREEMENT'},'driver');assert.equal(cancelled.status,200);assert.equal(cancelled.data.status,'CANCELLED');assert.equal(await walletBalance(prisma,customer.id),beforeRefund+900000);assert.equal((await prisma.payment.findUnique({where:{id:openBill.id}})).status,'REJECTED');
  // Old cash confirmations may have charged commission before the job was closed.
  await prisma.assistanceRequest.update({where:{id:resolved.id},data:{status:'ARRIVED',resolvedAt:null,resolvedBy:null,resolutionOutcome:null,resolutionNote:null}});
  const beforeLegacyClose=await walletBalance(prisma,driver.id);const legacyClosed=await call('/requests/'+resolved.id+'/resolve',{outcome:'CASH_PAID'},'driver');assert.equal(legacyClosed.status,200);assert.equal(legacyClosed.data.status,'COMPLETED');assert.equal(await walletBalance(prisma,driver.id),beforeLegacyClose);assert.equal(await prisma.walletEntry.count({where:{paymentId:cashBill.id}}),1);


 }finally{if(server)await new Promise(r=>server.close(r));if(prisma)await prisma.$disconnect();await tcp.stop();await db.close();}
});

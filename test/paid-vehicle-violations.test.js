const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID,randomBytes}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite'),{PGLiteSocketServer}=require('@electric-sql/pglite-socket'),{PrismaClient,Prisma}=require('@prisma/client');
const {createGatewayPayments}=require('../src/gateway-payments'),{registerGateway}=require('../src/gateway-routes');
const {registerPaidVehicleViolations}=require('../src/paid-vehicle-violations');
const {registerGuestVehicleViolations}=require('../src/guest-vehicle-violations');
const values={mobile:'09120001111',nationalCode:'1234567891',plateNumber:'ایران 67 – 345 ب 12'};
test('real paid violation migration and HTTP: fixed prices, payment gate, summary privacy, details, callbacks, idempotence and paid retries',{timeout:120000},async()=>{
 const db=await PGlite.create(),tcp=new PGLiteSocketServer({db,host:'127.0.0.1',port:0});let prisma,server;
 try{
  for(const e of Prisma.dmmf.datamodel.enums)await db.exec(`CREATE TYPE "${e.name}" AS ENUM (${e.values.map(v=>`'${v.name}'`).join(',')})`);
  for(const model of Prisma.dmmf.datamodel.models){if(['VehicleViolationOrder','GuestVehicleViolationOrder'].includes(model.name))continue;const columns=model.fields.filter(f=>f.kind!=='object'&&!(model.name==='GatewayCheckout'&&f.name==='violationOrderId')).map(f=>{const type=f.kind==='enum'?`"${f.type}"`:({String:'TEXT',Int:'INTEGER',BigInt:'BIGINT',Float:'DOUBLE PRECISION',Boolean:'BOOLEAN',DateTime:'TIMESTAMP(3)',Json:'JSONB'}[f.type]);if(!type)return null;let def='';if(f.isList)def=" DEFAULT '{}'";else if(f.default?.name==='now'||f.isUpdatedAt)def=' DEFAULT CURRENT_TIMESTAMP';else if(f.hasDefaultValue&&typeof f.default!=='object')def=' DEFAULT '+(typeof f.default==='boolean'?(f.default?'TRUE':'FALSE'):typeof f.default==='number'?f.default:`'${f.default}'`);return `"${f.name}" ${type}${f.isList?'[]':''}${f.isId?' PRIMARY KEY':f.isUnique?' UNIQUE':f.isRequired?' NOT NULL':''}${def}`;}).filter(Boolean);await db.exec(`CREATE TABLE "${model.name}" (${columns.join(',')})`);}
  await db.exec('CREATE UNIQUE INDEX checkout_key ON "GatewayCheckout"("userId","idempotencyKey")');
  const migration=name=>require('node:fs/promises').readFile(require('node:path').join(__dirname,'../prisma/migrations',name,'migration.sql'),'utf8');
  await db.exec(await migration('202612040001_reservation_gateway_targets'));await db.exec(await migration('202612050001_paid_vehicle_violations'));await db.exec('ALTER TABLE "VehicleViolationOrder" DROP CONSTRAINT "VehicleViolationOrder_check"; ALTER TABLE "VehicleViolationOrder" ADD CONSTRAINT "VehicleViolationOrder_check" CHECK (("variant" IN (\'SUMMARY\',\'TOLLS\') AND "amountToman" IN (39000,40000)) OR ("variant"=\'DETAIL\' AND "amountToman" IN (49000,50000)));');await db.exec(await migration('202612050002_violation_prices'));await db.exec(await migration('202612210001_guest_vehicle_violations'));await db.exec('ALTER TABLE "VehicleViolationOrder" DROP CONSTRAINT "VehicleViolationOrder_queryStatus_check"; ALTER TABLE "VehicleViolationOrder" ADD CONSTRAINT "VehicleViolationOrder_queryStatus_check" CHECK ("queryStatus" IN (\'PENDING\',\'QUERYING\',\'READY\',\'FAILED\',\'REFUNDED\'));');
  await tcp.start();prisma=new PrismaClient({datasources:{db:{url:`postgresql://postgres:postgres@${tcp.getServerConn()}/postgres?connection_limit=1`}},transactionOptions:{timeout:20000}});
  const owner=await prisma.user.create({data:{role:'CUSTOMER',fullName:'مالک',phone:'09120001111',services:[]}}),other=await prisma.user.create({data:{role:'CUSTOMER',fullName:'دیگر',phone:'09120002222',services:[]}});
  const redisRows=new Map(),redis={get:async key=>redisRows.get(key)||null,set:async(key,value,...flags)=>{if(flags.includes('NX')&&redisRows.has(key))return null;redisRows.set(key,value);return 'OK';},eval:async(_s,_n,key,value)=>{if(redisRows.get(key)===value)redisRows.delete(key);return 1;}};
  const config={ZARINPAL_MODE:'live',VEHICLE_VIOLATION_TOKEN:'secret',CUSTOMER_APP_URL:'https://app.khodrochare.ir',STORE_WEB_URL:'https://khodrochare.ir',PAYMENT_CALLBACK_URL:'https://api.khodrochare.ir/api/v1/payments/zarinpal/callback'};
  let bankCalls=0,verifyCalls=0,providerCalls=0,fail=false,release,started;
  let delayed=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>started=resolve);
  const bank={mode:'live',merchant:()=> 'merchant',request:async input=>{bankCalls++;assert.ok([39000,49000].includes(input.amountToman));return {authority:'A'+String(bankCalls).padStart(35,'0')};},verify:async()=>{verifyCalls++;return {refId:String(1000+verifyCalls)};},redirect:authority=>'https://payment.zarinpal.com/pg/StartPay/'+authority};
  const gateway=createGatewayPayments(prisma,config,bank),app=require('express')();app.use(require('express').json());let guestCalls=0;
  const auth=(req,res,next)=>{const token=req.get('Authorization');if(!['owner','other','driver'].includes(token))return res.sendStatus(401);req.user=token==='other'?other:token==='driver'?{...owner,role:'DRIVER'}:owner;next();};
  const role=value=>(req,res,next)=>req.user.role===value?next():res.sendStatus(403),limit=()=> (_req,_res,next)=>next();
  const guest=registerGuestVehicleViolations({app,prisma,redis,config,auth,role,limit,provider:bank,fetchImpl:async()=>{guestCalls++;return Response.json({success:true,data:{warningPrice:'5000000',inquiryPrice:'5000000',warnings:[{warningID:'guest',finalPrice:'5000000'}]}});}});
  registerGateway({app,prisma,config,auth,role,limit,gatewayService:gateway,guestVehicleViolations:guest});
  registerPaidVehicleViolations({app,prisma,redis,config,auth,role,limit,gatewayService:gateway,fetchImpl:async()=>{providerCalls++;if(providerCalls===1){started();await delayed;}return Response.json(fail?{success:false,data:{secret:'not exposed'}}:{success:true,data:{warningPrice:'5000000',inquiryPrice:'5000000',warnings:[{warningID:'one',finalPrice:'1000000',violationType:{description:'سبقت غیرمجاز'},violationAddress:'تهران'}]}});}});
  app.use((error,req,res,next)=>res.status(error.status||(error.name==='ZodError'?400:500)).json({error:error.status?error.message:'request failed'}));
  server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const root='http://127.0.0.1:'+server.address().port+'/api/v1';
  async function call(path,body,token='owner',method='POST'){const response=await fetch(root+path,{method,headers:{Authorization:token,'Content-Type':'application/json'},...(method==='GET'?{}:{body:JSON.stringify(body||{})})});return {status:response.status,data:await response.json().catch(()=>null)};}
  async function buy(variant='SUMMARY',extra={}){const result=await call('/vehicles/violations/checkout',{...values,variant,idempotencyKey:randomUUID(),...extra});assert.equal(result.status,201,JSON.stringify(result.data));return result.data;}
  async function verify(checkout){const result=await call('/payments/checkouts/'+checkout.id+'/verify');assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.purpose,'VIOLATION');assert.equal(result.data.violationOrderId,checkout.violationOrderId);}
  assert.equal((await call('/vehicles/violations',values)).status,402);
  assert.equal((await call('/vehicles/violations/checkout',{...values,variant:'SUMMARY',idempotencyKey:randomUUID()},'none')).status,401);
  assert.equal((await call('/vehicles/violations/checkout',{...values,variant:'SUMMARY',idempotencyKey:randomUUID()},'driver')).status,403);
  assert.equal((await call('/vehicles/violations/checkout',{...values,variant:'SUMMARY',idempotencyKey:randomUUID(),amountToman:1})).status,400);
  const key=randomUUID(),summary=await buy('SUMMARY',{idempotencyKey:key}),summaryId=summary.violationOrderId;assert.equal(summary.amountToman,39000);assert.equal(summary.purpose,'VIOLATION');
  const duplicate=await buy('SUMMARY',{idempotencyKey:key});assert.equal(duplicate.id,summary.id);assert.equal(bankCalls,1);
  assert.equal((await call('/vehicles/violations/checkout',{...values,variant:'DETAIL',idempotencyKey:key})).status,409);
  let status=await call('/vehicles/violations/orders/'+summaryId,undefined,'owner','GET');assert.equal(status.data.paid,false);assert.equal(status.data.result,null);
  assert.equal((await call('/vehicles/violations/orders/'+summaryId+'/result')).status,402);assert.equal(providerCalls,0);
  assert.equal((await call('/vehicles/violations/orders/'+summaryId,undefined,'other','GET')).status,404);assert.equal((await call('/payments/checkouts/'+summary.id+'/verify',{},'other')).status,404);
  await verify(summary);await verify(summary);assert.equal(verifyCalls,1);assert.equal(providerCalls,0);
  const first=call('/vehicles/violations/orders/'+summaryId+'/result');await ready;
  const concurrent=await call('/vehicles/violations/orders/'+summaryId+'/result');assert.equal(concurrent.data.queryStatus,'QUERYING');assert.equal(providerCalls,1);release();
  const result=await first;assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.paid,true);assert.equal(result.data.queryStatus,'READY');assert.deepEqual(result.data.result.data.warnings,[]);assert.equal(result.data.result.data.warningsCount,null);assert.equal(result.data.result.variant,'SUMMARY');assert.ok(!JSON.stringify(result.data).includes('سبقت'));
  await call('/vehicles/violations/orders/'+summaryId+'/result');assert.equal(providerCalls,1);assert.equal((await prisma.vehicleViolationOrder.findUnique({where:{id:summaryId}})).attempts,1);
  const detail=await buy('DETAIL');assert.equal(detail.amountToman,49000);await verify(detail);const full=await call('/vehicles/violations/orders/'+detail.violationOrderId+'/result');assert.equal(full.data.result.variant,'DETAIL');assert.equal(full.data.result.data.warnings[0].violationType.description,'سبقت غیرمجاز');assert.equal(providerCalls,2);
  const summaryAgain=await call('/vehicles/violations/orders/'+summaryId,undefined,'owner','GET');assert.deepEqual(summaryAgain.data.result.data.warnings,[]);assert.equal(summaryAgain.data.result.data.warningsCount,null);
  assert.equal((await call('/vehicles/violations/orders/'+summaryId+'/result',{variant:'DETAIL'})).status,400);
  fail=true;const failed=await buy('DETAIL',{plateNumber:'ایران 67 – 456 ب 12'});await verify(failed);const failedResult=await call('/vehicles/violations/orders/'+failed.violationOrderId+'/result');assert.equal(failedResult.data.queryStatus,'REFUNDED');assert.equal(failedResult.data.paid,false);assert.equal(failedResult.data.refundedToWallet,true);assert.equal(failedResult.data.result,null);const beforeRetry=bankCalls;
  fail=false;const retried=await call('/vehicles/violations/orders/'+failed.violationOrderId+'/result');assert.equal(retried.status,402);assert.equal(bankCalls,beforeRetry);assert.equal(providerCalls,3);
  const cancelled=await buy();const stored=await prisma.gatewayCheckout.findUnique({where:{id:cancelled.id}});const callback=await fetch(root+'/payments/zarinpal/callback?checkout='+stored.id+'&Authority='+stored.authority+'&Status=NOK',{redirect:'manual'});assert.equal(callback.status,303);assert.equal((await call('/vehicles/violations/orders/'+cancelled.violationOrderId+'/result')).status,402);
  config.ZARINPAL_MODE='sandbox';assert.equal((await call('/vehicles/violations/checkout',{...values,variant:'SUMMARY',idempotencyKey:randomUUID()})).status,503);config.ZARINPAL_MODE='live';
  const sandboxOrder=await prisma.vehicleViolationOrder.create({data:{userId:owner.id,idempotencyKey:randomUUID(),variant:'SUMMARY',amountToman:39000,input:values}});await prisma.gatewayCheckout.create({data:{userId:owner.id,violationOrderId:sandboxOrder.id,purpose:'VIOLATION',amountToman:39000,mode:'sandbox',status:'VERIFIED',idempotencyKey:randomUUID(),merchantHash:'test'}});assert.equal((await call('/vehicles/violations/orders/'+sandboxOrder.id+'/result')).status,402);
  await assert.rejects(prisma.vehicleViolationOrder.create({data:{userId:owner.id,idempotencyKey:randomUUID(),variant:'SUMMARY',amountToman:1,input:values}}));
  await assert.rejects(prisma.gatewayCheckout.create({data:{userId:owner.id,violationOrderId:sandboxOrder.id,purpose:'WALLET',amountToman:39000,mode:'live',idempotencyKey:randomUUID(),merchantHash:'test'}}));
  for(const [variant,amountToman] of [['SUMMARY',40000],['DETAIL',50000]]){const historical=await prisma.vehicleViolationOrder.create({data:{userId:owner.id,idempotencyKey:randomUUID(),variant,amountToman,input:values}});const restored=await call('/vehicles/violations/orders/'+historical.id,undefined,'owner','GET');assert.equal(restored.status,200);assert.equal(restored.data.amountToman,amountToman);}
  const guestToken=randomBytes(32).toString('base64url'),guestOrder=await call('/guest/vehicles/violations/checkout',{...values,variant:'SUMMARY',idempotencyKey:randomUUID(),accessToken:guestToken},'none');
  assert.equal(guestOrder.status,201,JSON.stringify(guestOrder.data));assert.equal(guestOrder.data.amountToman,39000);assert.equal(guestOrder.data.paymentStatus,'PENDING');
  const guestFetch=(path,body,method='POST',access=guestToken)=>fetch(root+path,{method,headers:{'Content-Type':'application/json','X-Guest-Access-Token':access},...(method==='GET'?{}:{body:JSON.stringify(body||{})})});
  assert.equal((await guestFetch('/guest/vehicles/violations/orders/'+guestOrder.data.orderId,undefined,'GET')).status,200);
  const beforeGuestQuery=providerCalls;assert.equal((await guestFetch('/guest/vehicles/violations/orders/'+guestOrder.data.orderId+'/result')).status,402);assert.equal(providerCalls,beforeGuestQuery);assert.equal(guestCalls,0);
  const guestDb=await prisma.guestVehicleViolationOrder.findUnique({where:{id:guestOrder.data.orderId}});
  assert.equal((await guestFetch('/guest/vehicles/violations/orders/'+guestOrder.data.orderId,'', 'GET',randomBytes(32).toString('base64url'))).status,404);
  const guestCallback=await fetch(root+'/payments/zarinpal/callback?checkout='+guestDb.id+'&Authority='+guestDb.authority+'&Status=OK',{redirect:'manual'});assert.equal(guestCallback.status,303);assert.match(guestCallback.headers.get('location'),/khodrochare\.ir\/vehicle-inquiries\/traffic-fines\?guest_checkout=/);
  const guestResponse=await guestFetch('/guest/vehicles/violations/orders/'+guestOrder.data.orderId+'/result');assert.equal(guestResponse.status,200);const guestResult=await guestResponse.json();assert.equal(guestResult.paymentStatus,'VERIFIED');assert.equal(guestResult.queryStatus,'READY');assert.equal(guestResult.result.data.warningsCount,null);
  assert.equal((await guestFetch('/guest/vehicles/violations/orders/'+guestOrder.data.orderId+'/result')).status,200);assert.equal(providerCalls,beforeGuestQuery);assert.equal(guestCalls,1);
  assert.equal((await guestFetch('/guest/vehicles/violations/orders/'+guestOrder.data.orderId+'/claim',{},'POST')).status,401);
  const claimed=await fetch(root+'/guest/vehicles/violations/orders/'+guestOrder.data.orderId+'/claim',{method:'POST',headers:{Authorization:'owner','Content-Type':'application/json','X-Guest-Access-Token':guestToken},body:'{}'});assert.equal(claimed.status,200);
  const guestHistory=await call('/vehicles/violations/orders',undefined,'owner','GET');assert.ok(guestHistory.data.items.some(item=>item.id===guestOrder.data.orderId));
  assert.equal(await prisma.walletEntry.count(),1);assert.equal(await prisma.driverEarning.count(),0);
 }finally{if(server)await new Promise(resolve=>server.close(resolve));if(prisma)await prisma.$disconnect();await tcp.stop();await db.close();}
});








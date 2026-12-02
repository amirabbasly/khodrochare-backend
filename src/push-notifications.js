const {z}=require('zod');
const {createECDH}=require('node:crypto');
const {hash,HttpError}=require('./domain');
const {isRequestExpired,pendingRequestCutoff}=require('./request-expiry');
const {findUnfinished}=require('./unfinished-requests');
const {walletBalance}=require('./wallet-spending');
const {cityKey,normalize,createAreaMatcher}=require('./operator/coverage-matching');
function pushConfigured(config){try{if(!config.WEB_PUSH_ENABLED)return false;const key=createECDH('prime256v1');key.setPrivateKey(Buffer.from(config.WEB_PUSH_PRIVATE_KEY||'','base64url'));return key.getPublicKey().toString('base64url')===config.WEB_PUSH_PUBLIC_KEY;}catch{return false;}}
function safeEndpoint(value){try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.hash&&(/^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|updates-autopush\.wp\.mozgcp\.net|web\.push\.apple\.com)$/.test(url.hostname)||/^[a-z0-9.-]+\.notify\.windows\.com$/.test(url.hostname));}catch{return false;}}
const keyBytes=size=>z.string().max(120).regex(/^[\w-]+={0,2}$/).refine(value=>Buffer.from(value,'base64url').length===size);
const subscriptionSchema=z.object({endpoint:z.string().max(3000).refine(safeEndpoint,'نشانی سرویس اعلان معتبر نیست.'),keys:z.object({p256dh:keyBytes(65),auth:keyBytes(16)}).strict()}).strict();
function registerPush({app,prisma,config,auth,limit}){
 app.get('/api/v1/notifications/config',auth,(_req,res)=>res.set('Cache-Control','no-store').json({enabled:pushConfigured(config),publicKey:pushConfigured(config)?config.WEB_PUSH_PUBLIC_KEY:null}));
 app.post('/api/v1/notifications/subscriptions',auth,limit('push-subscribe',40,3600),async(req,res)=>{
  if(!pushConfigured(config))throw new HttpError(503,'سامانه ارسال اعلان هنوز روی سرور تنظیم نشده است.');
  const input=z.object({subscription:subscriptionSchema,appOrigin:z.string().url(),available:z.boolean().default(false)}).strict().parse(req.body),expected=new URL(req.user.role==='DRIVER'?config.DRIVER_APP_URL:config.CUSTOMER_APP_URL).origin;
  if(input.appOrigin!==expected)throw new HttpError(400,'دامنه اپلیکیشن اعلان معتبر نیست.');
  const subscription=input.subscription,endpointHash=hash(subscription.endpoint),existing=await prisma.pushSubscription.findUnique({where:{endpointHash}});
  // Do not let queued notifications from a previous account follow a shared device.
  if(existing&&existing.userId!==req.user.id)await prisma.pushSubscription.delete({where:{id:existing.id}});
  const data={userId:req.user.id,sessionHash:hash(req.token),endpoint:subscription.endpoint,p256dh:subscription.keys.p256dh,auth:subscription.keys.auth,appOrigin:input.appOrigin,available:req.user.role==='DRIVER'&&input.available};
  const row=await prisma.pushSubscription.upsert({where:{endpointHash},create:{endpointHash,...data},update:{...data,...(!data.available?{hasOffers:null}:{})}});res.status(201).json({id:row.id,enabled:true});
 });
 app.delete('/api/v1/notifications/subscriptions',auth,async(req,res)=>{const input=z.object({endpoint:z.string().max(3000)}).strict().parse(req.body);await prisma.pushSubscription.deleteMany({where:{userId:req.user.id,endpointHash:hash(input.endpoint)}});res.status(204).end();});
 app.get('/api/v1/notifications',auth,async(req,res)=>{const page=z.coerce.number().int().min(1).max(10000).default(1).parse(req.query.page);res.set('Cache-Control','no-store').json({items:await prisma.pushNotice.findMany({where:{userId:req.user.id},orderBy:{createdAt:'desc'},take:30,skip:(page-1)*30})});});
 app.patch('/api/v1/notifications/:id/read',auth,async(req,res)=>{const id=z.string().uuid().parse(req.params.id),result=await prisma.pushNotice.updateMany({where:{id,userId:req.user.id,readAt:null},data:{readAt:new Date()}});res.json({read:!!result.count});});
}
function createPushNotifications(prisma,config,sender){
 const catalogs=new Map();
 let transport;
 const send=sender||((subscription,payload)=>{transport??=require('web-push');return transport.sendNotification(subscription,JSON.stringify(payload),{TTL:300,urgency:'high',timeout:10000,vapidDetails:{subject:config.WEB_PUSH_SUBJECT,publicKey:config.WEB_PUSH_PUBLIC_KEY,privateKey:config.WEB_PUSH_PRIVATE_KEY}});});
 async function notice(userId,eventKey,kind,request,title,body){
  const user=await prisma.user.findUnique({where:{id:userId},select:{isActive:true,deletedAt:true,role:true}});if(!user||!user.isActive||user.deletedAt)return;
  const url=user.role==='DRIVER'?'/home?view=loads'+(kind==='NEW_JOB'?'':'&request='+request.id):'/home?request='+request.id;
  const saved=await prisma.pushNotice.upsert({where:{userId_eventKey:{userId,eventKey}},create:{userId,eventKey,kind,requestId:request.id,title,body,url},update:{}});
  const subscriptions=await prisma.pushSubscription.findMany({where:{userId,...(['NEW_JOB','NO_JOBS'].includes(kind)?{available:true}:{})}});
  for(const subscription of subscriptions)await prisma.pushDelivery.upsert({where:{noticeId_subscriptionId:{noticeId:saved.id,subscriptionId:subscription.id}},create:{noticeId:saved.id,subscriptionId:subscription.id},update:{}});
 }
 async function eligible(driver,request){
  if(!driver.isActive||driver.deletedAt||driver.verificationStatus!=='APPROVED'||!driver.services.includes(request.service)||await findUnfinished(prisma,{id:driver.id,role:'DRIVER'},config)||await walletBalance(prisma,driver.id)<0)return false;
  const gps=await prisma.driverLocation.findUnique({where:{driverId:driver.id}});
  if(gps&&Date.now()-gps.recordedAt.getTime()<=(config.LOCATION_MAX_AGE_SECONDS||120)*1000){const rad=value=>value*Math.PI/180,a=rad(request.originLat-gps.latitude),b=rad(request.originLng-gps.longitude),h=Math.sin(a/2)**2+Math.cos(rad(gps.latitude))*Math.cos(rad(request.originLat))*Math.sin(b/2)**2;if(12742000*Math.asin(Math.min(1,Math.sqrt(h)))<=15000)return true;}
  const city=cityKey(driver.activityCity||'');if(!city||!normalize(request.originAddress||request.originProvince).includes(normalize(city)))return false;
  let cached=catalogs.get(city);if(!cached||cached.until<Date.now()){if(catalogs.size>100)catalogs.clear();cached={data:await prisma.dispatchAreaCatalog.findUnique({where:{city}}),until:Date.now()+60000};catalogs.set(city,cached);}const stored=cached.data;if(!stored?.data)return false;
  return createAreaMatcher(stored.data).match({cityName:driver.activityCity,zoneName:'',address:request.originAddress||request.originProvince||''},driver).priority>0;
 }
 const available=request=>request.status==='PENDING'&&!request.driverId&&!request.operatorConfirmedAt&&!isRequestExpired(request);
 async function offersRemain(user){
  let cursor;while(true){const rows=await prisma.assistanceRequest.findMany({where:{status:'PENDING',driverId:null,operatorConfirmedAt:null,service:{in:user.services},createdAt:{gt:pendingRequestCutoff()}},orderBy:{id:'asc'},take:100,...(cursor?{cursor:{id:cursor},skip:1}:{})});for(const row of rows)if(await eligible(user,row))return true;if(rows.length<100)return false;cursor=rows.at(-1).id;}
 }
 async function processRequest(request){
  if(!config.WEB_PUSH_ENABLED)return;
  const state={PENDING:['درخواست شما ثبت شد','درخواست برای بررسی و اعزام امدادگر آماده است.'],ACCEPTED:['امدادگر در مسیر شماست','امدادگر درخواست شما را پذیرفته است. جزئیات را در اپلیکیشن ببینید.'],ARRIVED:['امدادگر به مبدأ رسیده است','برای ادامه خدمت و تأیید مبلغ، درخواست را باز کنید.'],COMPLETED:['خدمت شما تکمیل شد','نتیجه خدمت و پرداخت نهایی در اپلیکیشن قابل مشاهده است.'],CANCELLED:['درخواست لغو شد','وضعیت درخواست و مبالغ بازگشتی را در اپلیکیشن بررسی کنید.'],EXPIRED:['درخواست منقضی شد','وضعیت درخواست و رزرو را در اپلیکیشن بررسی کنید.']}[request.status];
  if(state)await notice(request.customerId,`state:${request.id}:${request.status}:${request.driverId||''}`,'STATUS',request,...state);
  if(request.partsQuoteToman!=null&&request.partsApprovedToman==null)await notice(request.customerId,`quote:${request.id}:${request.partsQuoteVersion}`,'QUOTE',request,'مبلغ نهایی آماده تأیید است','قیمت قطعه یا خدمت به‌جز ورودی ثبت شده است؛ درخواست را بررسی کنید.');
  if(request.operationsStartedAt)await notice(request.customerId,`started:${request.id}`,'STATUS',request,'انجام خدمت شروع شد','مراحل خدمت را در اپلیکیشن دنبال کنید.');
  if(request.driverId){
   if(request.status==='ACCEPTED')await notice(request.driverId,`assigned:${request.id}`,'ASSIGNED',request,'بار به شما تخصیص یافت','برای مشاهده بار و ادامه مراحل، اپلیکیشن سفیران را باز کنید.');
   if(request.partsApprovedToman!=null)await notice(request.driverId,`approved:${request.id}:${request.partsQuoteVersion}`,'QUOTE',request,'مبلغ نهایی تأیید شد','مشتری مبلغ ثبت‌شده را تأیید کرد؛ مراحل کار را ادامه دهید.');
   const payment=await prisma.payment.findUnique({where:{requestId:request.id}});if(payment?.status==='VERIFIED')for(const userId of [request.customerId,request.driverId])await notice(userId,`paid:${request.id}`,'PAYMENT',request,'پرداخت نهایی ثبت شد','جزئیات پرداخت و تسویه در درخواست قابل مشاهده است.');
  }
  if(available(request)){
   let cursor;while(true){const users=await prisma.user.findMany({where:{role:'DRIVER',isActive:true,deletedAt:null,verificationStatus:'APPROVED',services:{has:request.service},pushSubscriptions:{some:{available:true}}},orderBy:{id:'asc'},take:200,...(cursor?{cursor:{id:cursor},skip:1}:{})});for(const user of users)if(await eligible(user,request)){await notice(user.id,`offer:${request.id}`,'NEW_JOB',request,'بار جدید برای شما','بار جدید در محدوده فعالیت شما ثبت شد؛ برای بررسی باز کنید.');await prisma.pushSubscription.updateMany({where:{userId:user.id,available:true},data:{hasOffers:true}});}if(users.length<200)break;cursor=users.at(-1).id;}
  }else{
   const audience=await prisma.pushNotice.findMany({where:{requestId:request.id,kind:'NEW_JOB'},select:{userId:true}});
   for(const {userId} of audience){const user=await prisma.user.findUnique({where:{id:userId}});if(!user||await findUnfinished(prisma,{id:userId,role:'DRIVER'},config)||await offersRemain(user))continue;const changed=await prisma.pushSubscription.updateMany({where:{userId,available:true,hasOffers:true},data:{hasOffers:false}});if(changed.count)await notice(userId,`empty:${request.id}`,'NO_JOBS',request,'فعلاً بار آزادی وجود ندارد','بار قبلی دیگر آزاد نیست؛ برای بار جدید به شما اطلاع می‌دهیم.');}
  }
 }
 async function flush(){
  if(!pushConfigured(config))return;
  const rows=await prisma.pushDelivery.findMany({where:{OR:[{status:'PENDING',nextAttemptAt:{lte:new Date()}},{status:'SENDING',nextAttemptAt:{lt:new Date(Date.now()-60000)}}]},orderBy:{nextAttemptAt:'asc'},take:50,include:{notice:true,subscription:{include:{user:true}}}});
  for(let offset=0;offset<rows.length;offset+=5){await Promise.all(rows.slice(offset,offset+5).map(async row=>{const claimed=await prisma.pushDelivery.updateMany({where:{id:row.id,status:row.status,attempts:row.attempts},data:{status:'SENDING',attempts:{increment:1},nextAttemptAt:new Date()}});if(!claimed.count)return;
   const sub=row.subscription,user=sub.user;
   try{
    const session=await prisma.session.findUnique({where:{tokenHash:sub.sessionHash}});
    if(sub.userId!==row.notice.userId||!user.isActive||user.deletedAt||!session||session.userId!==user.id||session.expiresAt<=new Date()){await prisma.pushSubscription.deleteMany({where:{id:sub.id}});return;}
    if(['NEW_JOB','NO_JOBS'].includes(row.notice.kind)){
     const request=await prisma.assistanceRequest.findUnique({where:{id:row.notice.requestId}});
     const valid=sub.available&&(row.notice.kind==='NEW_JOB'?request&&available(request)&&await eligible(user,request):!sub.hasOffers&&user.verificationStatus==='APPROVED'&&await walletBalance(prisma,user.id)>=0&&!await findUnfinished(prisma,{id:user.id,role:'DRIVER'},config));
     if(!valid){await prisma.pushDelivery.update({where:{id:row.id},data:{status:'FAILED'}});return;}
    }
    await send({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},{title:row.notice.title,body:row.notice.body,url:row.notice.url,tag:row.notice.kind==='NEW_JOB'||row.notice.kind==='NO_JOBS'?'driver-availability':row.notice.eventKey});
    await prisma.pushDelivery.update({where:{id:row.id},data:{status:'SENT',deliveredAt:new Date()}});
   }catch(error){if([404,410].includes(error.statusCode)){await prisma.pushSubscription.deleteMany({where:{id:sub.id}});}else await prisma.pushDelivery.updateMany({where:{id:row.id},data:{status:row.attempts>=4?'FAILED':'PENDING',nextAttemptAt:new Date(Date.now()+Math.min(300000,5000*2**row.attempts))}});}
  }));}
 }
 return{processRequest,flush,eligible};
}
module.exports={registerPush,createPushNotifications,pushConfigured,safeEndpoint,subscriptionSchema};

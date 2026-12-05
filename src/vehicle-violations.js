const {z}=require('zod');
const {randomUUID,createHash}=require('node:crypto');
const {HttpError,digits,validNationalId}=require('./domain');
const ENDPOINT='https://s.api.ir/api/sw1/VehicleViolation';
const SUMMARY_ENDPOINT='https://s.api.ir/api/sw1/VehicleViolationSummary';
const DRIVING_SCORE_ENDPOINT='https://s.api.ir/api/sw1/DrivingScore';
const text=max=>z.string().max(max).nullable().optional();
const amount=z.union([z.string(),z.number().int().nonnegative().safe()]).transform(value=>String(value).replace(/[۰-۹٠-٩]/g,c=>digits(c)).replace(/[,٬\s]/g,'')).pipe(z.string().regex(/^\d{1,15}$/)).nullable().optional();
function normalizePlate(value){
 const match=digits(value).replace(/ي/g,'ی').replace(/ك/g,'ک').trim().match(/^ایران\s*(\d{2})\s*[-–—ـ]\s*(\d{3,4})\s*(الف|[بجدسصطقلمنوهیتعفک])\s*(\d{2})$/);
 if(!match)return null;return `ایران ${match[1]} – ${match[2]} ${match[3]} ${match[4]}`;
}
const input=z.object({mobile:z.string().transform(value=>digits(value).trim().replace(/^\+98/,'0')).pipe(z.string().regex(/^09\d{9}$/)),nationalCode:z.string().transform(value=>digits(value).trim()).refine(validNationalId,'Invalid national ID'),plateNumber:z.string().max(60).transform(normalizePlate).refine(Boolean,'Invalid plate number')}).strict();
const drivingScoreInput=z.object({mobile:z.string().transform(value=>digits(value).trim().replace(/^\+98/,'0')).pipe(z.string().regex(/^09\d{9}$/)),nationalCode:z.string().transform(value=>digits(value).trim()).refine(validNationalId,'Invalid national ID'),licenseNumber:z.string().transform(value=>digits(value).trim()).pipe(z.string().regex(/^\d{8,20}$/))}).strict();
const summaryDataSchema=z.object({plateChar:text(300),priceStatus:z.union([z.string().max(100),z.number()]).nullable().optional(),pageCount:z.number().int().min(0).max(10000).nullable().optional(),billID:text(50),payID:text(50),warningPrice:amount,inquirePrice:amount,enforcementInquiryNumber:text(100)});
const drivingScoreSchema=z.object({licenseNumber:z.string().max(30),negativeScore:z.union([z.string().regex(/^\d{1,6}$/),z.number().int().min(0).max(100000)]),drivePermission:z.boolean()});
const warning=z.object({serialNumber:text(50),violationOccureDate:text(100),violationOccureTime:text(50),violationDeliveryType:z.object({description:text(300)}).nullable().optional(),violationAddress:text(2000),violationType:z.object({code:z.union([z.string().max(50),z.number()]).nullable().optional(),description:text(500)}).nullable().optional(),finalPrice:amount,billID:text(50),payID:text(50),hasImage:z.union([z.string().max(10),z.number()]).nullable().optional(),warningID:text(50),investigationAbility:z.union([z.string().max(10),z.number()]).nullable().optional(),warningDetailID:text(50)});
const dataSchema=z.object({warnings:z.array(warning).max(1000).nullable().optional(),plateDictation:text(300),plateChar:text(300),complaintStatus:z.union([z.string().max(100),z.number()]).nullable().optional(),complaintDescription:text(1000),updateDate:text(100),inquiryDate:text(100),inquiryTime:text(100),priceStatus:z.union([z.string().max(100),z.number()]).nullable().optional(),pageCount:z.number().int().min(0).max(10000).nullable().optional(),trackingCode:text(100),billID:text(50),payID:text(50),warningPrice:amount,inquiryPrice:amount,enforcementInquiryNumber:text(100),warningId:text(100),inquiryPriceDictation:text(500)});
async function readJson(response){
 if(!response.body)throw new Error('EMPTY');const reader=response.body.getReader(),chunks=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1048576)throw new Error('TOO_LARGE');chunks.push(Buffer.from(value));}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}finally{await reader.cancel().catch(()=>{});}
}
function createVehicleViolations({config,redis,fetchImpl=fetch}){
 async function request(userId,body,{summary=false}={}){
  const values=input.parse(body),token=(config.VEHICLE_VIOLATION_TOKEN||'').trim().replace(/^Bearer\s+/i,'');
  if(!token||/[\r\n]/.test(token))throw new HttpError(503,'سرویس استعلام خلافی موقتاً در دسترس نیست.');
  const fingerprint=createHash('sha256').update(JSON.stringify([userId,summary?'SUMMARY':'DETAIL',values])).digest('hex'),key='vehicle-violations:'+fingerprint,lockKey=key+':lock',owner=randomUUID();
  let locked=false;
  try{
   const cached=await redis.get(key);if(cached)return JSON.parse(cached);
   const ttl=Math.ceil((config.VEHICLE_VIOLATION_TIMEOUT_MS||30000)/1000)+15;
   locked=await redis.set(lockKey,owner,'EX',ttl,'NX')==='OK';
   if(!locked)throw new HttpError(409,'استعلام این خودرو در حال انجام است؛ کمی صبر کنید.');
  }catch(error){if(error instanceof HttpError)throw error;throw new HttpError(503,'امکان انجام استعلام در حال حاضر وجود ندارد.');}
  try{
   try{const cached=await redis.get(key);if(cached)return JSON.parse(cached);}catch{throw new HttpError(503,'امکان انجام استعلام در حال حاضر وجود ندارد.');}
   let response,envelope;
   try{response=await fetchImpl(summary?SUMMARY_ENDPOINT:ENDPOINT,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Accept:'application/json, text/plain',Authorization:'Bearer '+token},body:JSON.stringify(values),signal:AbortSignal.timeout(config.VEHICLE_VIOLATION_TIMEOUT_MS||30000)});if(!response.ok)throw new Error('UPSTREAM_HTTP');envelope=await readJson(response);}catch{throw new HttpError(502,'دریافت پاسخ استعلام انجام نشد. کمی بعد دوباره تلاش کنید.');}
   if(!envelope||typeof envelope.success!=='boolean')throw new HttpError(502,'پاسخ معتبر از سرویس استعلام دریافت نشد.');
   if(envelope.success!==true)throw new HttpError(422,'استعلام موفق نبود. شماره همراه، کد ملی و پلاک مالک خودرو را بررسی کنید.');
   const parsed=(summary?summaryDataSchema:dataSchema).safeParse(envelope.data);if(!parsed.success)throw new HttpError(502,'اطلاعات استعلام کامل یا معتبر نیست.');
   const result=summary?{success:true,amountUnit:'IRR',data:{...parsed.data,warningPrice:parsed.data.warningPrice??parsed.data.inquirePrice??null,warnings:[],warningsCount:null}}:{success:true,amountUnit:'IRR',data:{...parsed.data,warnings:parsed.data.warnings||[]}};
   // Short, user-specific cache prevents duplicate paid upstream calls. No DB history.
   await redis.set(key,JSON.stringify(result),'EX',120).catch(()=>{});return result;
  }finally{if(locked)await redis.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",1,lockKey,owner).catch(()=>{});}
 }
 async function inquireDrivingScore(userId,body){
  const values=drivingScoreInput.parse(body),token=(config.VEHICLE_VIOLATION_TOKEN||'').trim().replace(/^Bearer\s+/i,'');
  if(!token||/[\r\n]/.test(token))throw new HttpError(503,'سرویس استعلام گواهینامه موقتاً در دسترس نیست.');
  const fingerprint=createHash('sha256').update(JSON.stringify([userId,'DRIVING_SCORE',values])).digest('hex'),key='driving-score:'+fingerprint,lockKey=key+':lock',owner=randomUUID();let locked=false;
  try{const cached=await redis.get(key);if(cached)return JSON.parse(cached);locked=await redis.set(lockKey,owner,'EX',45,'NX')==='OK';if(!locked)throw new HttpError(409,'استعلام این گواهینامه در حال انجام است.');}
  catch(error){if(error instanceof HttpError)throw error;throw new HttpError(503,'امکان انجام استعلام در حال حاضر وجود ندارد.');}
  try{
   const cached=await redis.get(key);if(cached)return JSON.parse(cached);
   let envelope;try{const response=await fetchImpl(DRIVING_SCORE_ENDPOINT,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Accept:'application/json, text/plain',Authorization:'Bearer '+token},body:JSON.stringify(values),signal:AbortSignal.timeout(config.VEHICLE_VIOLATION_TIMEOUT_MS||30000)});if(!response.ok)throw new Error('UPSTREAM_HTTP');envelope=await readJson(response);}catch{throw new HttpError(502,'پاسخ سرویس گواهینامه دریافت نشد. بعداً دوباره تلاش کنید.');}
   if(!envelope||typeof envelope.success!=='boolean')throw new HttpError(502,'پاسخ سرویس گواهینامه معتبر نیست.');
   if(envelope.success!==true)throw new HttpError(422,'استعلام موفق نبود؛ اطلاعات واردشده را بررسی کنید.');
   const parsed=drivingScoreSchema.safeParse(envelope.data);if(!parsed.success||parsed.data.licenseNumber!==values.licenseNumber)throw new HttpError(502,'اطلاعات نتیجه گواهینامه کامل یا معتبر نیست.');
   const result={success:true,data:parsed.data};await redis.set(key,JSON.stringify(result),'EX',120).catch(()=>{});return result;
  }finally{if(locked)await redis.eval("if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",1,lockKey,owner).catch(()=>{});}
 }
 return {inquire:(userId,body)=>request(userId,body),inquireSummary:(userId,body)=>request(userId,body,{summary:true}),inquireDrivingScore};
}
module.exports={input,drivingScoreInput,normalizePlate,createVehicleViolations,ENDPOINT,SUMMARY_ENDPOINT,DRIVING_SCORE_ENDPOINT};

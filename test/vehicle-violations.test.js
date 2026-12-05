const test=require('node:test'),assert=require('node:assert/strict'),express=require('express');
const {input,normalizePlate,createVehicleViolations,ENDPOINT,SUMMARY_ENDPOINT}=require('../src/vehicle-violations');
const values={mobile:'09120001111',nationalCode:'1234567891',plateNumber:'ایران 11 – 1111 ب 11'};
const fixture={success:true,code:0,message:null,data:{warnings:[{serialNumber:'012345678901',violationOccureDate:'1403/10/05 - 10:20',violationOccureTime:'10:20',violationDeliveryType:{description:'دوربین'},violationAddress:'تهران خیابان آزادی',violationType:{code:'2000',description:'سبقت غیرمجاز'},finalPrice:'1000000',billID:'1234567890123',payID:'100012345',hasImage:'0',warningID:'1234567890',investigationAbility:'0',warningDetailID:'1234567890'}],plateChar:'شخصی ایران 10 ــ 345الف12',complaintStatus:'0',complaintDescription:'شکایت ندارد',inquiryDate:'1404/01/15',inquiryTime:'10:30',updateDate:'1404/01/15',warningPrice:'5000000',inquiryPrice:'5000000',trackingCode:'123456789',pageCount:1}};
function memoryRedis(){const rows=new Map();return{rows,get:async key=>rows.get(key)||null,set:async(key,value,...flags)=>{if(flags.includes('NX')&&rows.has(key))return null;rows.set(key,value);return 'OK';},eval:async(_script,_count,key,owner)=>{if(rows.get(key)===owner){rows.delete(key);return 1;}return 0;}};}
test('violation input normalizes Iranian numbers and 3/4-digit plates and rejects malformed identity and extra fields',()=>{
 assert.equal(normalizePlate('ایران ۱۱ - ۳۴۵ ب ۱۲'),'ایران 11 – 345 ب 12');assert.equal(normalizePlate(values.plateNumber),values.plateNumber);
 assert.equal(input.parse({...values,mobile:'+989120001111',nationalCode:'۱۲۳۴۵۶۷۸۹۱'}).mobile,'09120001111');
 for(const changes of [{nationalCode:'1111111111'},{mobile:'02182801043'},{plateNumber:'bad'},{plateNumber:'ایران 11 – 345   12'},{token:'client-controlled'}])assert.equal(input.safeParse({...values,...changes}).success,false);
});
test('provider integration sends exactly three fields with the server token, parses text/plain and caches only per user',async()=>{
 const redis=memoryRedis();let calls=0,captured;
 const service=createVehicleViolations({config:{VEHICLE_VIOLATION_TOKEN:' Bearer secret-token '},redis,fetchImpl:async(url,options)=>{calls++;captured={url,options};return new Response(JSON.stringify({...fixture,data:{...fixture.data,privateExtra:'strip me'}}),{headers:{'Content-Type':'text/plain'}});}});
 const result=await service.inquire('customer-one',values);assert.equal(captured.url,ENDPOINT);assert.equal(captured.options.headers.Authorization,'Bearer secret-token');assert.equal(captured.options.redirect,'error');assert.deepEqual(JSON.parse(captured.options.body),values);assert.ok(captured.options.signal);assert.equal(result.amountUnit,'IRR');assert.equal(result.data.warningPrice,'5000000');assert.equal(result.data.warnings[0].finalPrice,'1000000');assert.equal(result.data.privateExtra,undefined);assert.ok(!JSON.stringify(result).includes('secret-token'));
 assert.deepEqual(await service.inquire('customer-one',values),result);assert.equal(calls,1);await service.inquire('customer-two',values);assert.equal(calls,2);assert.ok([...redis.rows.keys()].every(key=>!key.includes(values.mobile)&&!key.includes(values.nationalCode)));
});
test('summary inquiries use the dedicated summary endpoint and never request detailed records',async()=>{
 const redis=memoryRedis();let captured;const service=createVehicleViolations({config:{VEHICLE_VIOLATION_TOKEN:'secret-token'},redis,fetchImpl:async(url,options)=>{captured={url,options};return new Response('{"data":{"plateChar":"ایران 10 ــ 345الف12","priceStatus":"0","pageCount":1,"billID":"123","payID":"456","warningPrice":"5000000","inquirePrice":"5000000","enforcementInquiryNumber":"789"},"success":true,"code":0}',{headers:{'Content-Type':'text/plain'}});}});
 const result=await service.inquireSummary('summary-owner',values);assert.equal(captured.url,SUMMARY_ENDPOINT);assert.equal(captured.options.headers.Authorization,'Bearer secret-token');assert.deepEqual(JSON.parse(captured.options.body),values);assert.equal(result.data.warningPrice,'5000000');assert.deepEqual(result.data.warnings,[]);assert.equal(result.data.billID,'123');
});
test('summary success=false example is rejected even when its response includes a data object',async()=>{
 const service=createVehicleViolations({config:{VEHICLE_VIOLATION_TOKEN:'secret'},redis:memoryRedis(),fetchImpl:async()=>Response.json({data:{plateChar:'نمونه',priceStatus:'0',pageCount:1,billID:'123',payID:'456',warningPrice:'5000000',inquirePrice:'5000000',enforcementInquiryNumber:'789'},success:false,code:0,message:null})});
 await assert.rejects(service.inquireSummary('owner',values),{status:422});
});
test('the supplied success:false example never becomes a successful inquiry, and upstream errors expose no credentials or raw data',async()=>{
 const attempts=[async()=>Response.json({...fixture,success:false}),async()=>new Response('private-token',{status:401}),async()=>new Response('not json'),async()=>Response.json({success:true,data:null}),async()=>Response.json({success:true,data:{warnings:'wrong'}}),async()=>Response.json({success:true,data:{warningPrice:'not an amount'}}),async()=>{throw new Error('private-token');},async()=>new Response('x'.repeat(1048577))];
 for(let i=0;i<attempts.length;i++){const service=createVehicleViolations({config:{VEHICLE_VIOLATION_TOKEN:'private-token'},redis:memoryRedis(),fetchImpl:attempts[i]});await assert.rejects(service.inquire('owner',values),error=>error.status===(i===0?422:502)&&!error.message.includes('private-token')&&!error.message.includes('آزادی'));}
 let calls=0;await assert.rejects(createVehicleViolations({config:{},redis:memoryRedis(),fetchImpl:async()=>{calls++;}}).inquire('owner',values),{status:503});assert.equal(calls,0);
});
test('concurrent duplicate inquiries make only one provider request and release the owned lock after success or failure',async()=>{
 const redis=memoryRedis();let release,started,calls=0;const ready=new Promise(resolve=>started=resolve),wait=new Promise(resolve=>release=resolve);
 const service=createVehicleViolations({config:{VEHICLE_VIOLATION_TOKEN:'private-token'},redis,fetchImpl:async()=>{calls++;started();await wait;return Response.json(fixture);}});
 const first=service.inquire('owner',values);await ready;await assert.rejects(service.inquire('owner',values),{status:409});assert.equal(calls,1);release();await first;await service.inquire('owner',values);assert.equal(calls,1);assert.ok(![...redis.rows.keys()].some(key=>key.endsWith(':lock')));
 const failingRedis=memoryRedis();await assert.rejects(createVehicleViolations({config:{VEHICLE_VIOLATION_TOKEN:'private'},redis:failingRedis,fetchImpl:async()=>{throw new Error('timeout');}}).inquire('owner',values),{status:502});assert.equal(failingRedis.rows.size,0);
});

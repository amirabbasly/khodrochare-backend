const {z}=require('zod');
const {HttpError}=require('../domain');
const services=['REPAIR','TOWING','MOBILE_CARWASH','PERIODIC_SERVICE','INSPECTION'];
function registerEntryFees({app,root,prisma,config,audit}){
 app.post(root+'/requests/:id/no-agreement',async(req,res)=>{const note=z.string().trim().min(3).max(2000).parse(req.body.note);await require('../reservations').cancelForNoAgreement(prisma,req.params.id,req.operatorActor);await audit(prisma,req.operatorActor,'REQUEST_NO_AGREEMENT',req.params.id,{note});res.json(await prisma.assistanceRequest.findUnique({where:{id:req.params.id},include:{reservation:true}}));});
 app.get(root+'/entry-fees',async(req,res)=>{
  if(req.operatorActor.role!=='admin')throw new HttpError(403,'تنظیم مبالغ ورودی فقط برای مدیر مجاز است.');
  const rows=await prisma.serviceEntryFee.findMany({orderBy:{service:'asc'}});res.json({items:services.map(service=>rows.find(row=>row.service===service)||{service,amountToman:null,version:0}),minimumGatewayAmountToman:require('../gateway-limits').gatewayMinimum(config)});
 });
 app.put(root+'/entry-fees/:service',async(req,res)=>{
  if(req.operatorActor.role!=='admin')throw new HttpError(403,'تنظیم مبالغ ورودی فقط برای مدیر مجاز است.');
  const service=z.enum(services).parse(req.params.service),input=z.object({amountToman:z.number().int().min(require('../gateway-limits').gatewayMinimum(config)).max(100000000),version:z.number().int().nonnegative()}).strict().parse(req.body);
  const result=await prisma.$transaction(async tx=>{
   await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${'entry-fee:'+service}))::text AS locked`;
   const old=await tx.serviceEntryFee.findUnique({where:{service}});if((old?.version||0)!==input.version)throw new HttpError(409,'مبلغ ورودی تغییر کرده؛ صفحه را تازه کنید.');
   const data={amountToman:input.amountToman,version:(old?.version||0)+1,updatedBy:req.operatorActor.id};
   const row=await tx.serviceEntryFee.upsert({where:{service},create:{service,...data},update:data});await audit(tx,req.operatorActor,'ENTRY_FEE_UPDATE',service,{oldAmountToman:old?.amountToman??null,amountToman:input.amountToman});return row;
  });res.json(result);
 });
}
module.exports={registerEntryFees,services};

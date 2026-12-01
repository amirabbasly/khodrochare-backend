const {z}=require('zod');
const {HttpError,digits}=require('./domain');
const {walletBalance}=require('./wallet-spending');
const card=z.string().transform(v=>digits(v).replace(/[\s-]/g,'')).refine(v=>/^\d{16}$/.test(v)&&! /^(\d)\1{15}$/.test(v)&&[...v].reduce((s,c,i)=>{const n=Number(c)*(i%2?1:2);return s+(n>9?n-9:n);},0)%10===0,'شماره کارت معتبر نیست.');
function registerWalletWithdrawals({app,prisma,auth,role,limit}){
 const root='/api/v1/wallet';
 app.get(root+'/withdrawals',auth,role('DRIVER'),async(req,res)=>{const [bankCard,items]=await Promise.all([prisma.walletBankCard.findUnique({where:{userId:req.user.id}}),prisma.walletWithdrawal.findMany({where:{userId:req.user.id},orderBy:{createdAt:'desc'},take:50})]);res.set('Cache-Control','no-store').json({bankCard,items});});
 app.put(root+'/bank-card',auth,role('DRIVER'),limit('wallet-card',10,3600),async(req,res)=>{
  const data=z.object({cardNumber:card,accountName:z.string().trim().min(3).max(120)}).strict().parse(req.body);
  const result=await prisma.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.user.id} FOR UPDATE`;return tx.walletBankCard.upsert({where:{userId:req.user.id},create:{userId:req.user.id,...data},update:data});});res.json(result);
 });
 app.post(root+'/withdrawals',auth,role('DRIVER'),limit('wallet-withdrawal',10,3600),async(req,res)=>{
  const input=z.object({amountToman:z.number().int().min(10000).max(100000000),idempotencyKey:z.string().uuid()}).strict().parse(req.body);
  const row=await prisma.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.user.id} FOR UPDATE`;
   const previous=await tx.walletWithdrawal.findUnique({where:{userId_idempotencyKey:{userId:req.user.id,idempotencyKey:input.idempotencyKey}}});
   if(previous){if(previous.amountToman!==input.amountToman)throw new HttpError(409,'مبلغ درخواست تغییر کرده است.');return previous;}
   const user=await tx.user.findUnique({where:{id:req.user.id}});
   if(!user.isActive||user.verificationStatus!=='APPROVED')throw new HttpError(409,'برداشت پس از تأیید احراز هویت و فعال بودن حساب امکان‌پذیر است.');
   const bankCard=await tx.walletBankCard.findUnique({where:{userId:req.user.id}});if(!bankCard)throw new HttpError(409,'ابتدا شماره کارت خود را ثبت کنید.');
   if(await walletBalance(tx,req.user.id)<input.amountToman)throw new HttpError(409,'موجودی قابل برداشت کافی نیست.');
   const created=await tx.walletWithdrawal.create({data:{userId:req.user.id,...input,cardNumber:bankCard.cardNumber,accountName:bankCard.accountName}});
   await tx.walletEntry.create({data:{id:created.id,withdrawalId:created.id,userId:req.user.id,amountToman:-input.amountToman,mode:'live',kind:'WITHDRAWAL'}});return created;
  });res.status(201).json(row);
 });
}
function registerWithdrawalReview({app,root,prisma,audit}){
 app.get(root+'/withdrawals',async(req,res)=>{const query=z.object({page:z.coerce.number().int().min(1).max(10000).default(1)}).parse(req.query);const [total,items]=await Promise.all([prisma.walletWithdrawal.count(),prisma.walletWithdrawal.findMany({orderBy:{createdAt:'desc'},take:20,skip:(query.page-1)*20})]);const users=await prisma.user.findMany({where:{id:{in:items.map(row=>row.userId)}},select:{id:true,fullName:true,phone:true}});res.json({items:items.map(row=>({...row,user:users.find(u=>u.id===row.userId)})),pagination:{page:query.page,limit:20,total,totalPages:Math.max(1,Math.ceil(total/20))}});});
 app.post(root+'/withdrawals/:id/review',async(req,res)=>{
  const id=z.string().uuid().parse(req.params.id),input=z.object({decision:z.enum(['PAID','REJECTED']),bankReference:z.string().transform(digits).pipe(z.string().regex(/^\d{6,30}$/)).optional(),note:z.string().trim().max(2000).default('')}).strict().parse(req.body);
  if(input.decision==='PAID'&&!input.bankReference||input.decision==='REJECTED'&&input.note.length<3)throw new HttpError(400,'شماره پیگیری پرداخت یا علت رد را وارد کنید.');
  const row=await prisma.$transaction(async tx=>{
   const first=await tx.walletWithdrawal.findUnique({where:{id}});if(!first)throw new HttpError(404,'درخواست برداشت پیدا نشد.');
   await tx.$queryRaw`SELECT id FROM "User" WHERE id=${first.userId} FOR UPDATE`;
   await tx.$queryRaw`SELECT id FROM "WalletWithdrawal" WHERE id=${id} FOR UPDATE`;
   const old=await tx.walletWithdrawal.findUnique({where:{id}});if(old.status!=='PENDING')throw new HttpError(409,'درخواست قبلاً تعیین تکلیف شده است.');
   const updated=await tx.walletWithdrawal.update({where:{id},data:{status:input.decision,bankReference:input.bankReference||null,reviewNote:input.note,reviewedBy:req.operatorActor.name,reviewedAt:new Date()}});
   if(input.decision==='REJECTED')await tx.walletEntry.create({data:{withdrawalId:old.id,userId:old.userId,amountToman:old.amountToman,mode:'live',kind:'WITHDRAWAL_REFUND'}});
   await audit(tx,req.operatorActor,'WITHDRAWAL_'+input.decision,id,{amountToman:old.amountToman,bankReference:input.bankReference,note:input.note});return updated;
  });res.json(row);
 });
}
module.exports={registerWalletWithdrawals,registerWithdrawalReview};

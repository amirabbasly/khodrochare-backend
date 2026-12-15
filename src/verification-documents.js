const {z}=require('zod');
const d=require('./domain');
const kinds=['NATIONAL_ID','BIRTH_CERTIFICATE','DRIVING_LICENSE','VEHICLE_OWNERSHIP'];
const vehicleEvidenceTypes=['VEHICLE_CARD','INSURANCE','TECHNICAL_INSPECTION'];
const documentSelect={id:true,mimeType:true,verificationKind:true,vehicleEvidenceType:true,createdAt:true};
const labels={NATIONAL_ID:'شناسنامه یا کارت ملی',BIRTH_CERTIFICATE:'شناسنامه',DRIVING_LICENSE:'گواهینامه',VEHICLE_OWNERSHIP:'مدرک خودرو'};
async function assertCompleteDocuments(db,userId){
 const docs=await db.document.findMany({where:{ownerId:userId,verificationKind:{in:kinds}},select:documentSelect});
 const user=await db.user.findUnique({where:{id:userId}});
 const missing=[];
 if(!docs.some(doc=>['NATIONAL_ID','BIRTH_CERTIFICATE'].includes(doc.verificationKind)))missing.push('NATIONAL_ID');
 if(!user?.noDrivingLicense&&!docs.some(doc=>doc.verificationKind==='DRIVING_LICENSE'))missing.push('DRIVING_LICENSE');
 if(missing.length)throw new d.HttpError(409,'مدارک الزامی ناقص است: '+missing.map(kind=>labels[kind]).join('، '));
 return docs;
}
async function attachVerificationDocument(tx,services,userId,kind,ref,vehicleEvidenceType){
 await services.claimDocument(tx,ref,userId);
 await tx.document.updateMany({where:{ownerId:userId,verificationKind:kind},data:{verificationKind:null,vehicleEvidenceType:null}});
 return tx.document.update({where:{id:ref.id},data:{verificationKind:kind,vehicleEvidenceType:kind==='VEHICLE_OWNERSHIP'?vehicleEvidenceType:null}});
}
function registerVerificationDocuments({app,prisma,services,auth,role}){
 app.patch('/api/v1/me/driving-license',auth,role('DRIVER'),async(req,res)=>{
  const {noDrivingLicense}=z.object({noDrivingLicense:z.boolean()}).strict().parse(req.body);
  const user=await prisma.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.user.id} FOR UPDATE`;const old=await tx.user.findUnique({where:{id:req.user.id}});return tx.user.update({where:{id:req.user.id},data:{noDrivingLicense,verificationVersion:{increment:1},verificationStatus:old.verificationStatus==='NEEDS_CORRECTION'?'NEEDS_CORRECTION':'PENDING',verificationNoticeSeenAt:null},include:{documents:{select:documentSelect}}});});
  res.json(services.safeUser(user));
 });
 app.post('/api/v1/me/verification-documents',auth,role('DRIVER'),async(req,res)=>{
  const input=z.object({kind:z.enum(kinds),document:d.documentRef,vehicleEvidenceType:z.enum(vehicleEvidenceTypes).optional()}).strict().refine(value=>value.kind==='VEHICLE_OWNERSHIP'?!!value.vehicleEvidenceType:value.vehicleEvidenceType===undefined,'نوع مدرک خودرو را مشخص کنید.').parse(req.body);
  const updated=await prisma.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.user.id} FOR UPDATE`;
   const user=await tx.user.findUnique({where:{id:req.user.id}});
   await attachVerificationDocument(tx,services,user.id,input.kind,input.document,input.vehicleEvidenceType);
   return tx.user.update({where:{id:user.id},data:{...(['NATIONAL_ID','BIRTH_CERTIFICATE'].includes(input.kind)?{identityDocumentId:input.document.id}:{}),...(input.kind==='DRIVING_LICENSE'?{noDrivingLicense:false}:{}),verificationStatus:user.verificationStatus==='NEEDS_CORRECTION'?'NEEDS_CORRECTION':'PENDING',verificationVersion:{increment:1},verificationNoticeSeenAt:null},include:{documents:{select:documentSelect}}});
  });res.json(services.safeUser(updated));
 });
 app.post('/api/v1/me/verification-documents/submit',auth,role('DRIVER'),async(req,res)=>{
  z.object({}).strict().parse(req.body);
  const user=await prisma.$transaction(async tx=>{
   await tx.$queryRaw`SELECT id FROM "User" WHERE id=${req.user.id} FOR UPDATE`;
   const old=await tx.user.findUnique({where:{id:req.user.id}});
   if(old.verificationStatus==='APPROVED')return tx.user.findUnique({where:{id:req.user.id},include:{documents:{select:documentSelect}}});
   await assertCompleteDocuments(tx,req.user.id);
   return tx.user.update({where:{id:req.user.id},data:{verificationStatus:'PENDING',verificationVersion:{increment:1},verificationNoticeSeenAt:null,...(!old.registrationNoticeSeenAt?{registrationNoticeSeenAt:new Date()}: {})},include:{documents:{select:documentSelect}}});
  });res.json(services.safeUser(user));
 });
}
module.exports={kinds,vehicleEvidenceTypes,documentSelect,assertCompleteDocuments,attachVerificationDocument,registerVerificationDocuments};

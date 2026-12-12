'use strict';
const { z } = require('zod');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const multer = require('multer');
const { HttpError } = require('../domain');
const store = require('../store/routes');

function registerOperatorStore({ app, root, prisma, config }) {
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1,fields:0}});
  const dataDir=path.resolve(config.UPLOAD_DIR,'store-products');
  const productWhere = q => ({ ...(q.category ? { category: q.category } : {}), ...(q.active ? { active: q.active === 'true' } : {}), ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }] } : {}) });
  app.get(root+'/store/products',async(req,res)=>{
    const q=store.page.extend({category:z.enum(store.categories).optional(),q:z.string().trim().max(120).default(''),active:z.enum(['true','false']).optional()}).parse(req.query),where=productWhere(q);
    const [items,total]=await Promise.all([prisma.storeProduct.findMany({where,orderBy:{updatedAt:'desc'},skip:(q.page-1)*q.limit,take:q.limit}),prisma.storeProduct.count({where})]);
    res.json({items:items.map(store.productDto),total,page:q.page,limit:q.limit});
  });
  app.post(root+'/store/products',async(req,res)=>{
    const input=store.productInput.parse(req.body),row=await prisma.storeProduct.create({data:input});
    await prisma.marketAuditLog.create({data:{actor:req.operatorActor.name,action:'STORE_PRODUCT_CREATE',entityId:row.id,note:JSON.stringify({sku:row.sku,category:row.category})}});
    res.status(201).json(store.productDto(row));
  });
  app.patch(root+'/store/products/:id',async(req,res)=>{
    const input=store.productInput.partial().strict().parse(req.body),id=store.uuid.parse(req.params.id),row=await prisma.storeProduct.update({where:{id},data:input});
    await prisma.marketAuditLog.create({data:{actor:req.operatorActor.name,action:'STORE_PRODUCT_EDIT',entityId:row.id,note:JSON.stringify({sku:row.sku,active:row.active})}});
    res.json(store.productDto(row));
  });
  app.post(root+'/store/images',(req,res,next)=>upload.single('file')(req,res,error=>next(error?new HttpError(400,error.code==='LIMIT_FILE_SIZE'?'تصویر باید کمتر از ۵ مگابایت باشد.':'تصویر معتبر نیست.'):undefined)),async(req,res)=>{
    if(!req.file?.buffer)throw new HttpError(400,'یک تصویر کالا انتخاب کنید.');
    let buffer;try{buffer=await require('sharp')(req.file.buffer,{limitInputPixels:24000000}).rotate().resize({width:1400,height:1400,fit:'inside',withoutEnlargement:true}).webp({quality:84,effort:5}).toBuffer();}catch{throw new HttpError(400,'فایل تصویری قابل پردازش نیست.');}
    const key=`${randomUUID()}.webp`;await fs.mkdir(dataDir,{recursive:true});await fs.writeFile(path.resolve(dataDir,key),buffer,{flag:'wx',mode:0o600});
    res.status(201).json({imageKey:key,imageUrl:`/api/v1/store/images/${encodeURIComponent(key)}`});
  });
  app.get(root+'/store/orders',async(req,res)=>{
    const q=store.page.extend({status:z.string().max(30).optional()}).parse(req.query),where=q.status?{status:q.status}:{},[items,total]=await Promise.all([prisma.storeOrder.findMany({where,include:{user:{select:{fullName:true,phone:true}}},orderBy:{createdAt:'desc'},skip:(q.page-1)*q.limit,take:q.limit}),prisma.storeOrder.count({where})]);
    res.json({items:items.map(o=>({...store.orderDto(o,true),customer:o.user})),total,page:q.page,limit:q.limit});
  });
  app.patch(root+'/store/orders/:id',async(req,res)=>{
    const input=z.object({status:z.enum(['PROCESSING','SHIPPED','DELIVERED'])}).strict().parse(req.body),id=store.uuid.parse(req.params.id);
    const result=await prisma.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM "StoreOrder" WHERE id=${id} FOR UPDATE`;const old=await tx.storeOrder.findUnique({where:{id}});if(!old)throw new HttpError(404,'سفارش پیدا نشد.');const next={PAID:['PROCESSING'],PROCESSING:['SHIPPED'],SHIPPED:['DELIVERED']};if(!next[old.status]?.includes(input.status))throw new HttpError(409,'تغییر وضعیت سفارش مجاز نیست.');return tx.storeOrder.update({where:{id},data:{status:input.status,...(input.status==='SHIPPED'?{shippedAt:new Date()}:{}),...(input.status==='DELIVERED'?{deliveredAt:new Date()}:{})}});});
    await prisma.marketAuditLog.create({data:{actor:req.operatorActor.name,action:'STORE_ORDER_STATUS',entityId:id,note:input.status}});res.json(store.orderDto(result,true));
  });
}
module.exports={registerOperatorStore};

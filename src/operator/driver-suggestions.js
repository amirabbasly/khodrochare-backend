'use strict';
const {z}=require('zod');
const {cityKey,createAreaMatcher}=require('./coverage-matching');
function registerDriverSuggestions({app,root,prisma}){
 app.get(root+'/driver-suggestions',async(req,res)=>{
  const query=z.object({cityName:z.string().trim().min(1).max(100),zoneName:z.string().trim().max(100).default(''),address:z.string().trim().max(500).default(''),q:z.string().trim().max(100).default(''),loadType:z.enum(['transport','onsite_repair','garage_dispatch']).default('transport'),page:z.coerce.number().int().min(1).max(10000).default(1)}).parse(req.query);
  const key=cityKey(query.cityName);let stored;
  try{stored=await prisma.dispatchAreaCatalog.findUnique({where:{city:key}});}catch(error){if(error.code==='P2021')throw new (require('../domain').HttpError)(503,'مهاجرت پایگاه داده پوشش مناطق اپلیکیشن اجرا نشده است.');throw error;}
  if(!stored&&key===cityKey('تهران'))throw new (require('../domain').HttpError)(503,'داده پوشش مناطق اپلیکیشن به‌روز نشده است؛ مهاجرت پایگاه داده را اجرا کنید.');
  const fallback=require('./dispatch-area-data').buildCatalog(),catalog=stored?.data||{...fallback,areas:fallback.areas.filter(v=>v.kind==='sector'),contains:fallback.contains.filter(([a,b])=>fallback.areas.some(v=>v.id===a&&v.kind==='sector')&&fallback.areas.some(v=>v.id===b&&v.kind==='sector')),neighbors:fallback.neighbors.filter(([a,b])=>fallback.areas.some(v=>v.id===a&&v.kind==='sector')&&fallback.areas.some(v=>v.id===b&&v.kind==='sector'))};
  const matcher=createAreaMatcher(catalog);
  const service=query.loadType==='transport'?'TOWING':'REPAIR',candidates=[];let cursor;
  const search=require('./coverage-matching').normalize(query.q);
  const cityTerms=[...new Set([key,key.slice(0,3),query.cityName.trim().replace(/^(استان|شهرستان|شهر)\s+/, '')].flatMap(value=>[value,value.replace(/ی/g,'ي').replace(/ک/g,'ك')]))];
  while(true){const rows=await prisma.user.findMany({where:{role:'DRIVER',deletedAt:null,isActive:true,verificationStatus:'APPROVED',services:{has:service},OR:cityTerms.map(value=>({activityCity:{contains:value,mode:'insensitive'}})),assignments:{none:{status:{in:['ACCEPTED','ARRIVED']}}}},select:{id:true,fullName:true,phone:true,vehicleType:true,vehiclePlate:true,activityCity:true,activityDistrict:true,services:true},orderBy:{id:'asc'},take:1000,...(cursor?{cursor:{id:cursor},skip:1}:{})});
   for(const row of rows){if(cityKey(row.activityCity)!==key||search&&!require('./coverage-matching').normalize(row.fullName+' '+row.phone).includes(search))continue;const match=query.zoneName||query.address?matcher.match(query,row):{priority:1,proximityRank:99,reason:'هم‌شهر؛ محدوده دقیق درخواست وارد نشده است',declaredCoverage:row.activityDistrict||'',activityNeighborhoods:[],coveredNeighborhoods:[],needsLocationConfirmation:true};if(match.priority)candidates.push({...row,...match});}
   if(rows.length<1000)break;cursor=rows.at(-1).id;
  }
  candidates.sort((a,b)=>b.priority-a.priority||a.proximityRank-b.proximityRank||a.id.localeCompare(b.id));
  const batch=candidates.slice((query.page-1)*100,query.page*100),ids=batch.map(v=>v.id);
  const counts=ids.length?await prisma.assistanceRequest.groupBy({by:['driverId','status'],where:{driverId:{in:ids},status:{in:['ACCEPTED','ARRIVED','COMPLETED','CANCELLED']}},_count:{_all:true}}):[],stats=new Map();
  for(const value of counts){const row=stats.get(value.driverId)||{confirmed:0,cancelled:0};row[value.status==='CANCELLED'?'cancelled':'confirmed']+=value._count._all;stats.set(value.driverId,row);}
  const eligible=await Promise.all(batch.map(async row=>{if(await require('../wallet-spending').walletBalance(prisma,row.id)<0)return null;const history=stats.get(row.id)||{confirmed:0,cancelled:0},samples=history.confirmed+history.cancelled;return {id:row.id,appUserId:row.id,fullName:row.fullName,phone:row.phone,vehicle:row.vehicleType,plate:row.vehiclePlate,appCity:row.activityCity,appDistrict:row.activityDistrict,services:row.services,priority:row.priority,proximityRank:row.proximityRank,matchType:row.matchType,coverageLabels:row.coverageLabels,coveredNeighborhoods:row.coveredNeighborhoods,matchedNeighborhoods:row.matchedNeighborhoods,activityNeighborhoods:row.activityNeighborhoods,locationKnown:row.locationKnown,declaredCoverage:row.declaredCoverage,needsLocationConfirmation:row.needsLocationConfirmation,reason:row.reason,rating:samples?Math.round(50*history.confirmed/samples)/10:null,ratingSamples:samples,stats:history};}));
  res.json({catalog:query.page===1?catalog:undefined,origin:matcher.resolve(query),catalogVersion:stored?.version||0,rankingBasis:'coverage_and_neighborhood_adjacency',items:eligible.filter(Boolean),pagination:{page:query.page,totalPages:Math.max(1,Math.ceil(candidates.length/100))},source:'application'});
 });
}
module.exports={registerDriverSuggestions};

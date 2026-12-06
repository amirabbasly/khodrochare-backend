'use strict';
const normalize=value=>String(value||'').normalize('NFKC').replace(/[آأإٱ]/g,'ا').replace(/[\u064b-\u065f\u0670]/g,'').replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[۰-۹]/g,c=>String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/[\s\u200c\-،,؛;/()ـ]+/g,'').toLocaleLowerCase('fa');
function cityKey(value){const text=normalize(value).replace(/^(?:استان|شهرستان|شهر)/,'');if(text.includes('تهران'))return 'تهران';return text;}
function createAreaMatcher(catalog){
 const areas=new Map(catalog.areas.map(v=>[v.id,v])),children=new Map(),parents=new Map(),neighbors=new Map();
 function add(map,key,value){const items=map.get(key)||new Set();items.add(value);map.set(key,items);}
 for(const [a,b] of catalog.contains){add(children,a,b);add(parents,b,a);}
 for(const [a,b] of catalog.neighbors){add(neighbors,a,b);add(neighbors,b,a);}
 const aliases=catalog.areas.flatMap(area=>[area.name,...area.aliases].map(name=>({id:area.id,key:normalize(name),specificity:area.kind==='neighborhood'?3:['NORTHEAST','NORTHWEST','SOUTHEAST','SOUTHWEST'].includes(area.id)?2:1}))).filter(v=>v.key).sort((a,b)=>b.specificity-a.specificity||b.key.length-a.key.length);
 function expand(ids,map){const result=new Set(ids),queue=[...ids];for(let i=0;i<queue.length;i++)for(const id of map.get(queue[i])||[])if(!result.has(id)){result.add(id);queue.push(id);}return result;}
 function parse(text){let remaining=normalize(text);const found=new Set();for(const value of aliases){if(!remaining.includes(value.key))continue;found.add(value.id);remaining=remaining.split(value.key).join('#'.repeat(value.key.length));}return [...found];}
 function describe(ids){return ids.map(id=>areas.get(id)?.name).filter(Boolean);}
 function neighborhoodDistance(from,to){const target=new Set(to),visited=new Set(from),queue=from.map(id=>[id,0]);for(let i=0;i<queue.length;i++){const [id,steps]=queue[i];if(target.has(id))return steps;if(steps>=2)continue;for(const next of neighbors.get(id)||[])if(areas.get(next)?.kind==='neighborhood'&&!visited.has(next)){visited.add(next);queue.push([next,steps+1]);}}return null;}
 function resolve(query){const zone=parse(query.zoneName),address=parse(query.address),leaf=ids=>ids.filter(id=>areas.get(id)?.kind==='neighborhood');const ids=leaf(zone).length?leaf(zone):leaf(address).length?leaf(address):zone.length?zone:address;
  return {ids,name:describe(ids).join('، ')||query.zoneName||query.address||'',city:query.cityName,recognized:ids.length>0};
 }
 function match(query,driver){
  const origin=resolve(query),raw=driver.activityDistrict||String(driver.activityCity||'').replace(/تهران/g,''),ids=parse(raw),coverage=expand(ids,children),target=expand(origin.ids,children);
  const anchors=ids.filter(id=>areas.get(id)?.kind==='neighborhood'),leaves=[...coverage].filter(id=>areas.get(id)?.kind==='neighborhood'),targetLeaves=[...target].filter(id=>areas.get(id)?.kind==='neighborhood');
  let priority=0,proximityRank=99,reason='',matchType='unmatched',matched=[];
  const exact=anchors.filter(id=>target.has(id));
  const near=anchors.filter(id=>neighborhoodDistance([id],targetLeaves)!==null);
  const nearSteps=near.length?Math.min(...near.map(id=>neighborhoodDistance([id],targetLeaves))):null;
  const covered=targetLeaves.filter(id=>coverage.has(id));
  if(exact.length){priority=4;proximityRank=0;matchType='same_neighborhood';matched=exact;reason=`محله فعالیت منطبق: ${describe(exact).join('، ')}`;}
  else if(near.length){priority=3;proximityRank=nearSteps;matchType='neighbor_neighborhood';matched=near;reason=`محله فعالیت ${nearSteps===1?'همجوار':'نزدیک'}: ${describe(near).join('، ')}`;}
  else if(covered.length||origin.ids.some(id=>coverage.has(id))){priority=2;proximityRank=2;matchType='declared_coverage';matched=covered;reason=`پوشش اعلام‌شده ${describe(ids).join('، ')} شامل ${origin.name} است`;
  }else{
   const nearby=leaves.filter(id=>targetLeaves.some(t=>neighbors.get(t)?.has(id)));
   const targetSectors=expand(origin.ids,parents),driverSectors=expand(ids,parents);
   const sameSector=[...targetSectors].some(id=>areas.get(id)?.kind==='sector'&&driverSectors.has(id));
   const adjacentSector=[...targetSectors].some(id=>[...(neighbors.get(id)||[])].some(n=>areas.get(n)?.kind==='sector'&&driverSectors.has(n)));
   if(nearby.length||sameSector||adjacentSector){priority=1;proximityRank=nearby.length?3:sameSector?4:5;matchType='nearby_coverage';matched=nearby;reason=nearby.length?`پوشش محدوده همجوار ${describe(nearby.slice(0,3)).join('، ')}`:sameSector?'محله فعالیت در همان بخش شهر؛ همجواری دقیق مشخص نیست':'پوشش بخش همجوار شهر';}
  }
  // Unknown neighborhoods can still match exactly; unknown coverage never becomes city-wide.
  const requested=normalize(query.zoneName||query.address),registered=normalize(raw);
  if(!priority&&registered.length>3&&requested.includes(registered)){priority=4;proximityRank=0;matchType='exact_text';reason='نام محدوده فعالیت با درخواست منطبق است';}
  return {priority,proximityRank,matchType,reason,origin,coverageLabels:describe(ids),coveredNeighborhoods:describe(leaves),matchedNeighborhoods:describe(matched),activityNeighborhoods:describe(anchors),locationKnown:anchors.length>0,declaredCoverage:raw,needsLocationConfirmation:anchors.length===0};
 }
 return {parse,resolve,match};
}
module.exports={normalize,cityKey,createAreaMatcher};

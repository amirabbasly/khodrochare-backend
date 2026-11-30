const {test}=require('node:test'),assert=require('node:assert/strict');
const {buildCatalog}=require('../src/operator/dispatch-area-data');
const {createAreaMatcher,cityKey}=require('../src/operator/coverage-matching');
const matcher=createAreaMatcher(buildCatalog());
const query=zoneName=>({cityName:'تهران',zoneName}),driver=activityDistrict=>({activityCity:'تهران',activityDistrict});
test('catalog references are valid and combined coverage keeps every declared area',()=>{
 const catalog=buildCatalog(),ids=new Set(catalog.areas.map(v=>v.id));assert.equal(ids.size,catalog.areas.length);
 for(const edge of [...catalog.contains,...catalog.neighbors])for(const id of edge)assert.ok(ids.has(id),id);
 assert.deepEqual(new Set(matcher.parse('شرق و شمال شرق')),new Set(['EAST','NORTHEAST']));
 assert.deepEqual(matcher.parse('شمال‌شرقی تهران'),['NORTHEAST']);
 assert.deepEqual(matcher.parse('شمال شرق تهران'),['NORTHEAST']);
 assert.deepEqual(new Set(matcher.parse('شرق، غرب، شمال غرب')),new Set(['EAST','WEST','NORTHWEST']));
 assert.equal(cityKey('تهران - غرب'),'تهران');assert.equal(cityKey('شهر تهران'),'تهران');
});
test('Pasdaran matches east and northeast including compound declarations, never west',()=>{
 for(const area of ['شرق','شمال شرق','شرق و شمال شرق','شمال‌شرقی','شرق تهران']){const match=matcher.match(query('پاسداران'),driver(area));assert.equal(match.priority,2,area);assert.ok(match.coveredNeighborhoods.includes('پاسداران'));assert.equal(match.locationKnown,false);}
 assert.equal(matcher.match(query('پاسداران'),driver('غرب')).priority,0);
 const northeast=matcher.match(query('پاسداران'),driver('شمال شرق'));assert.ok(northeast.coveredNeighborhoods.includes('تهرانپارس'));assert.ok(!northeast.coveredNeighborhoods.includes('پیروزی'));assert.ok(!northeast.coveredNeighborhoods.includes('زعفرانیه'));
});
test('west includes northwest neighborhoods and spelling variants; a narrow declaration stays narrow',()=>{
 for(const name of ['مرزداران','مرزاداران','سعادت آباد','سعادت اباد','سعادت‌آباد'])assert.equal(matcher.match(query(name),driver('غرب')).priority,2,name);
 const narrow=matcher.match(query('پاسداران'),driver('هروی'));assert.equal(narrow.priority,3);assert.equal(narrow.proximityRank,1);assert.deepEqual(narrow.activityNeighborhoods,['هروی']);
 assert.deepEqual(narrow.coveredNeighborhoods,['هروی']);
 assert.equal(matcher.match(query('پاسداران'),driver('لویزان')).proximityRank,2);
 assert.equal(matcher.match(query('پاسداران'),driver('پاسداران')).priority,4);
});
test('specific address wins over a broad area and unknown declarations are not fabricated coverage',()=>{
 const match=matcher.match({cityName:'تهران',zoneName:'شرق',address:'خیابان پاسداران'},driver('شرق و شمال شرق'));
 assert.equal(match.origin.name,'پاسداران');assert.ok(match.coveredNeighborhoods.includes('پاسداران'));
 assert.equal(matcher.match(query('پاسداران'),driver('محدوده نامشخص')).priority,0);
});

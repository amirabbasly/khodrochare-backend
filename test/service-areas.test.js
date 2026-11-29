const {test}=require('node:test'),assert=require('node:assert/strict');
const {detectArea,matchArea}=require('../src/operator/service-areas');
test('Persian neighborhood and direction recognition uses application activity districts',()=>{
 for(const name of ['مرزداران','مرزاداران','سعادت آباد','سعادت‌آباد','سعادت اباد','غرب تهران'])assert.equal(detectArea(name,'تهران').area,'WEST');
 for(const name of ['پاسداران','شرق','تهران پارس'])assert.equal(detectArea(name,'تهران').area,'EAST');
 assert.equal(detectArea('سعادت آباد','مشهد').area,null);
 const query={cityName:'تهران',zoneName:'مرزاداران',address:''};
 assert.equal(matchArea(query,{activityCity:'تهران',activityDistrict:'غرب'}).priority,2);
 assert.equal(matchArea(query,{activityCity:'تهران',activityDistrict:'شرق'}).priority,0);
 assert.equal(matchArea(query,{activityCity:'تهران',activityDistrict:'شمال'}).priority,1);
 assert.equal(matchArea({cityName:'تهران',address:'بلوار سعادت آباد'},{activityCity:'تهران',activityDistrict:'سعادت آباد'}).priority,3);
 assert.equal(matchArea({cityName:'رشت',zoneName:'گلسار'},{activityCity:'رشت',activityDistrict:'گلسار'}).priority,3);
});

const {test}=require('node:test'),assert=require('node:assert/strict');
test('quote needs selected locations and model but not a plate; final request still requires the plate',async()=>{
 let quoted;const app=require('../src/app').createApp({prisma:{},redis:{eval:async()=>1},config:{origins:[],TRUST_PROXY:0},io:{},services:{authenticate:async()=>({id:'customer',role:'CUSTOMER'}),estimateTowing:async input=>{quoted=input;return{priceToman:1000000,distanceMeters:10000};}}});const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{const base=`http://127.0.0.1:${server.address().port}/api/v1/requests/towing`,input={vehicleName:'پژو 206',vehicleModelId:'model',origin:{latitude:35.7,longitude:51.4},destination:{latitude:35.8,longitude:51.5},originPlaceId:'a'.repeat(64),destinationPlaceId:'b'.repeat(64)};const post=path=>fetch(base+path,{method:'POST',headers:{Authorization:'Bearer test','Content-Type':'application/json'},body:JSON.stringify(input)});assert.equal((await post('/estimate')).status,200);assert.equal(quoted.vehiclePlate,undefined);assert.equal((await post('')).status,400);
 }finally{await new Promise(r=>server.close(r));}
});

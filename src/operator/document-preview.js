'use strict';
const sharp=require('sharp');
const {readFile}=require('node:fs/promises');
const path=require('node:path');
const cache=new Map(),pending=new Map();let bytes=0;
async function documentPreview(dir,doc,original=false){
 const key=path.join(dir,doc.storageKey);
 if(original)return {mimeType:doc.mimeType,buffer:await readFile(key)};
 if(cache.has(key)){const value=cache.get(key);cache.delete(key);cache.set(key,value);return value;}
 if(pending.has(key))return pending.get(key);
 const task=(async()=>{const input=await readFile(key);const value=input.length<160000?{mimeType:doc.mimeType,buffer:input}:{mimeType:'image/jpeg',buffer:await sharp(input,{limitInputPixels:40000000}).rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).jpeg({quality:84,mozjpeg:true}).toBuffer()};
  if(value.buffer.length<=4000000){while(cache.size&&(bytes+value.buffer.length>24000000||cache.size>=24)){const oldest=cache.keys().next().value;bytes-=cache.get(oldest).buffer.length;cache.delete(oldest);}cache.set(key,value);bytes+=value.buffer.length;}return value;})();
 pending.set(key,task);try{return await task;}finally{pending.delete(key);}
}
module.exports={documentPreview};

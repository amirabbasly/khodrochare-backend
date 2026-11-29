const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtemp,writeFile,unlink,rmdir}=require('node:fs/promises');
const {tmpdir}=require('node:os'),path=require('node:path'),{randomBytes}=require('node:crypto');
const sharp=require('sharp');
const {documentPreview}=require('../src/operator/document-preview');
test('document preview reduces transferred bytes, retains original, coalesces requests and caches only a bounded preview',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'khodrochare-preview-')),storageKey='test-document';
 try{const original=await sharp(randomBytes(1000*1000*3),{raw:{width:1000,height:1000,channels:3}}).png().toBuffer();await writeFile(path.join(dir,storageKey),original);const doc={storageKey,mimeType:'image/png'};
  const [a,b]=await Promise.all([documentPreview(dir,doc),documentPreview(dir,doc)]);assert.equal(a,b);assert.equal(a.mimeType,'image/jpeg');assert.ok(a.buffer.length<original.length/2);assert.equal(await documentPreview(dir,doc),a);
  const full=await documentPreview(dir,doc,true);assert.deepEqual(full.buffer,original);assert.equal(full.mimeType,'image/png');const meta=await sharp(a.buffer).metadata();assert.ok(meta.width<=1600&&meta.height<=1600);
 }finally{await unlink(path.join(dir,storageKey)).catch(()=>{});await rmdir(dir);}
});

const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
function setup(file=path.resolve(__dirname,'../.env')){
 const target=path.resolve(file),original=fs.readFileSync(target,'utf8'),env=require('dotenv').parse(original);
 if(!!env.WEB_PUSH_PUBLIC_KEY!==!!env.WEB_PUSH_PRIVATE_KEY)throw new Error('Both Web Push keys must be present together. Existing keys were preserved.');
 const keys=env.WEB_PUSH_PUBLIC_KEY?{publicKey:env.WEB_PUSH_PUBLIC_KEY,privateKey:env.WEB_PUSH_PRIVATE_KEY}:require('web-push').generateVAPIDKeys();
 const config={WEB_PUSH_ENABLED:true,WEB_PUSH_PUBLIC_KEY:keys.publicKey,WEB_PUSH_PRIVATE_KEY:keys.privateKey};
 if(!require('../src/push-notifications').pushConfigured(config))throw new Error('Existing Web Push keys are invalid. Existing values were preserved.');
 let contents=original;for(const [key,value] of Object.entries({WEB_PUSH_ENABLED:'true',WEB_PUSH_PUBLIC_KEY:keys.publicKey,WEB_PUSH_PRIVATE_KEY:keys.privateKey,WEB_PUSH_SUBJECT:env.WEB_PUSH_SUBJECT||'https://khodrochare.ir'})){
  let found=false;contents=contents.replace(new RegExp('^(?:export\\s+)?'+key+'\\s*=.*$','gm'),()=>{if(found)return '';found=true;return key+'='+value;});if(!found)contents=contents.replace(/\s*$/,'')+'\n'+key+'='+value+'\n';
 }
 const temp=target+'.push-'+randomUUID()+'.tmp';try{fs.writeFileSync(temp,contents,{mode:0o600,flag:'wx'});fs.renameSync(temp,target);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}return {configured:true,keysPreserved:!!env.WEB_PUSH_PUBLIC_KEY};
}
if(require.main===module){try{const args=process.argv.slice(2);if(args.length&&! (args.length===2&&args[0]==='--env-file'))throw new Error('Usage: node scripts/setup-web-push.js [--env-file .env]');console.log(JSON.stringify(setup(args[1]),null,2));}catch(error){console.error(error.message);process.exitCode=1;}}
module.exports={setup};

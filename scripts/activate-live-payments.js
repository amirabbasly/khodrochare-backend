'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {SANDBOX_MERCHANT}=require('../src/zarinpal');
function activateLivePayments(file,merchantId){
 const merchant=String(merchantId||'').trim();if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(merchant)||merchant===SANDBOX_MERCHANT)throw new Error('A valid live merchant ID is required.');
 const target=path.resolve(file);if(!fs.existsSync(target))throw new Error('Environment file not found. Run npm run setup first.');
 let contents=fs.readFileSync(target,'utf8');const existing=require('dotenv').parse(contents);
 const preserveUrl=(value,fallback)=>{try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password?value:fallback;}catch{return fallback;}};
 const keys={ZARINPAL_MODE:'live',ZARINPAL_MERCHANT_ID:merchant,PAYMENT_CALLBACK_URL:preserveUrl(existing.PAYMENT_CALLBACK_URL,'https://api.khodrochare.ir/api/v1/payments/zarinpal/callback'),CUSTOMER_APP_URL:preserveUrl(existing.CUSTOMER_APP_URL,'https://app.khodrochare.ir'),DRIVER_APP_URL:preserveUrl(existing.DRIVER_APP_URL==='https://driver.khodrochare.ir'?null:existing.DRIVER_APP_URL,'https://safir.khodrochare.ir')};
 for(const [name,value] of Object.entries(keys)){const pattern=new RegExp('^(?:export\\s+)?'+name+'\\s*=.*$','gm');let replaced=false;contents=contents.replace(pattern,()=>{if(replaced)return '';replaced=true;return name+'='+value;});if(!replaced)contents=contents.replace(/\s*$/,'')+'\n'+name+'='+value+'\n';}
 const temporary=target+'.payment-'+randomUUID()+'.tmp';try{fs.writeFileSync(temporary,contents,{flag:'wx',mode:0o600});fs.renameSync(temporary,target);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
 return {mode:'live',merchantConfigured:true,callbackUrl:keys.PAYMENT_CALLBACK_URL,customerAppUrl:keys.CUSTOMER_APP_URL,driverAppUrl:keys.DRIVER_APP_URL};
}
if(require.main===module){try{const args=process.argv.slice(2);let file=path.resolve(__dirname,'../.env'),merchant=process.env.ZARINPAL_MERCHANT_ID;for(let i=0;i<args.length;i++){if(args[i]==='--env-file')file=args[++i];else if(args[i]==='--merchant-id')merchant=args[++i];else throw new Error('Usage: node scripts/activate-live-payments.js --merchant-id <id> [--env-file .env]');}console.log(JSON.stringify(activateLivePayments(file,merchant),null,2));}catch(error){console.error(error.message);process.exitCode=1;}}
module.exports={activateLivePayments};

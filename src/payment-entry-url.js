'use strict';

const GATEWAY_HOSTS=new Set(['payment.zarinpal.com','sandbox.zarinpal.com']);

function paymentEntryUrl(gatewayUrl){
 const target=new URL(gatewayUrl);
 if(target.protocol!=='https:'||target.username||target.password||target.port||!GATEWAY_HOSTS.has(target.hostname)||!/^\/pg\/StartPay\/[AS][A-Za-z0-9]{35}$/.test(target.pathname)||target.search||target.hash)throw new Error('Invalid payment gateway URL');
 const entry=new URL('https://khodrochare.ir/payment/redirect');
 entry.searchParams.set('to',target.href);
 return entry.href;
}

module.exports={paymentEntryUrl,GATEWAY_HOSTS};

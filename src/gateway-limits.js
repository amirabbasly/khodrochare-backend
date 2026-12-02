const {HttpError}=require('./domain');
const DEFAULT_GATEWAY_MIN_TOMAN=10000;
function gatewayMinimum(config={}){return config.PAYMENT_MIN_TOMAN??DEFAULT_GATEWAY_MIN_TOMAN;}
function assertGatewayAmount(amountToman,config={}){
 const minimum=gatewayMinimum(config);
 if(!Number.isSafeInteger(amountToman)||amountToman<minimum||amountToman>100000000)throw new HttpError(400,`مبلغ پرداخت آنلاین باید بین ${minimum.toLocaleString('fa-IR')} و ۱۰۰٬۰۰۰٬۰۰۰ تومان باشد. برای مبالغ کمتر از کیف پول استفاده کنید.`);
 return amountToman;
}
module.exports={DEFAULT_GATEWAY_MIN_TOMAN,gatewayMinimum,assertGatewayAmount};

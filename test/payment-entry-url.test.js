const {test}=require('node:test');
const assert=require('node:assert/strict');
const {paymentEntryUrl}=require('../src/payment-entry-url');

test('gateway links start from the canonical company domain and only accept ZarinPal StartPay URLs',()=>{
 const direct='https://payment.zarinpal.com/pg/StartPay/A'+'1'.repeat(35),entry=new URL(paymentEntryUrl(direct));
 assert.equal(entry.origin,'https://khodrochare.ir');
 assert.equal(entry.pathname,'/payment/redirect');
 assert.equal(entry.searchParams.get('to'),direct);
 for(const value of ['https://evil.example/pg/StartPay/A'+'1'.repeat(35),'http://payment.zarinpal.com/pg/StartPay/A'+'1'.repeat(35),'https://payment.zarinpal.com/other'])assert.throws(()=>paymentEntryUrl(value));
});

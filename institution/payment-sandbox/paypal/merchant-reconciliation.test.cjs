'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {MerchantOrderJournal}=require('./merchant-order.cjs');
const {reconcileSandboxPurchases}=require('./merchant-reconciliation.cjs');
const {ORIGIN,secretRef}=require('./sandbox.cjs');
const clientId='synthetic-client-'.padEnd(80,'x');
const config={provider:'paypal',environment:'sandbox',apiOrigin:ORIGIN,appName:'tujimi-b42b',clientId,
  clientSecretRef:secretRef(clientId),merchantId:'TESTMERCHANT1',merchantEmail:'sb-test@business.example.com',buyerEmail:'sb-test@personal.example.com'};
const key='c'.repeat(64),orderId='ORDER123456789',captureId='CAPTURE123456789',refundId='REFUND123456789';
test('transaction query reconciliation locates mismatched capture amount without claiming settlement',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-reconcile-'));
  try{
    const journal=new MerchantOrderJournal(dir);
    await journal.writeOnce(key,'created',{paypalOrderId:orderId});
    await journal.writeOnce(key,'result',{captureId});
    await journal.writeOnce(key,'refund-result',{captureId,refundId,amountMinor:100,currency:'USD'});
    let captureValue='1.00',netValue='0.48';
    const dispatch=async req=>{
      const p=new URL(req.url).pathname;
      if(p==='/v1/oauth2/token')return {status:200,headers:{},data:JSON.stringify({access_token:'test-token',token_type:'Bearer',expires_in:300})};
      if(p.endsWith('/'+captureId))return {status:200,headers:{},data:JSON.stringify({id:captureId,status:'REFUNDED',amount:{currency_code:'USD',value:captureValue},payee:{merchant_id:config.merchantId},supplementary_data:{related_ids:{order_id:orderId}},seller_receivable_breakdown:{gross_amount:{currency_code:'USD',value:'1.00'},paypal_fee:{currency_code:'USD',value:'0.52'},net_amount:{currency_code:'USD',value:netValue}}})};
      if(p.endsWith('/'+refundId))return {status:200,headers:{},data:JSON.stringify({id:refundId,status:'COMPLETED',amount:{currency_code:'USD',value:'1.00'},payee:{merchant_id:config.merchantId}})};
      throw Error('unexpected');
    };
    const valid=await reconcileSandboxPurchases({config,secret:'s'.repeat(80),journal,dispatch});
    assert.equal(valid.anomalies,0);assert.equal(valid.refundedOrders,1);
    assert.equal(valid.settlementStatementVerified,false);
    netValue='0.47';
    const wrongNet=await reconcileSandboxPurchases({config,secret:'s'.repeat(80),journal,dispatch});
    assert.deepEqual(wrongNet.rows[0].anomalies,['capture_breakdown_mismatch']);
    netValue='0.48';
    captureValue='2.00';
    const invalid=await reconcileSandboxPurchases({config,secret:'s'.repeat(80),journal,dispatch});
    assert.equal(invalid.anomalies,1);assert.deepEqual(invalid.rows[0].anomalies,['capture_mismatch']);
    assert.equal(invalid.rows[0].orderKeySuffix,key.slice(-8));
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});

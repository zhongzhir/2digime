'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MerchantOrderJournal } = require('./merchant-order.cjs');
const { createSandboxRefundService, refundAdapter, verifyRefund } = require('./merchant-refund.cjs');
const { ORIGIN, secretRef } = require('./sandbox.cjs');
const clientId = 'synthetic-client-'.padEnd(80, 'x');
const config = { provider:'paypal', environment:'sandbox', apiOrigin:ORIGIN, appName:'tujimi-b42b',
  clientId, clientSecretRef:secretRef(clientId), merchantId:'TESTMERCHANT1',
  merchantEmail:'sb-test@business.example.com', buyerEmail:'sb-test@personal.example.com' };
const key='b'.repeat(64),orderId='ORDER123456789',captureId='CAPTURE123456789',refundId='REFUND123456789';
test('full Sandbox refund is one persistent request and one verified result',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-refund-'));
  try{
    const journal=new MerchantOrderJournal(dir),calls=[];
    await journal.writeOnce(key,'intent',{buyerSubjectId:'subject',amountMinor:100,merchantId:config.merchantId});
    await journal.writeOnce(key,'created',{paypalOrderId:orderId});
    await journal.writeOnce(key,'result',{captureId});
    const dispatch=async req=>{
      const p=new URL(req.url).pathname,m=req.method.toUpperCase();calls.push([m,p]);
      if(p==='/v1/oauth2/token')return {status:200,headers:{},data:JSON.stringify({access_token:'test-token',token_type:'Bearer',expires_in:300})};
      if(p===`/v2/checkout/orders/${orderId}`)return {status:200,headers:{},data:JSON.stringify({id:orderId,status:'COMPLETED',purchase_units:[{amount:{currency_code:'USD',value:'1.00'},payee:{merchant_id:config.merchantId},custom_id:key,payments:{captures:[{id:captureId,status:'COMPLETED',amount:{currency_code:'USD',value:'1.00'}}]}}]})};
      if(m==='POST'&&p===`/v2/payments/captures/${captureId}/refund`)return {status:201,headers:{},data:JSON.stringify({id:refundId,status:'COMPLETED',amount:{currency_code:'USD',value:'1.00'}})};
      if(p===`/v2/payments/refunds/${refundId}`)return {status:200,headers:{},data:JSON.stringify({id:refundId,status:'COMPLETED',amount:{currency_code:'USD',value:'1.00'},payee:{merchant_id:config.merchantId}})};
      throw Error('unexpected_request');
    };
    const service=createSandboxRefundService({config,secret:'s'.repeat(80),journal,authorize:async()=>true,dispatch});
    assert.equal((await service.request({orderKey:key,buyerSubjectId:'subject',confirmed:true})).status,'refunded');
    assert.equal((await service.request({orderKey:key,buyerSubjectId:'subject',confirmed:true})).status,'refunded');
    assert.equal(calls.filter(([m,p])=>m==='POST'&&p.endsWith('/refund')).length,1);
    assert.equal((await journal.read(key,'refund-result')).amountMinor,100);
    await assert.rejects(service.request({orderKey:key,buyerSubjectId:'other',confirmed:true}),/unknown_purchase|intent_mismatch/);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('uncertain refund is never blindly reissued and mismatches fail closed',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-refund-'));
  try{
    const journal=new MerchantOrderJournal(dir);
    await journal.writeOnce(key,'intent',{buyerSubjectId:'subject'});
    await journal.writeOnce(key,'result',{captureId});
    await journal.writeOnce(key,'refund-intent',{buyerSubjectId:'subject',captureId,amountMinor:100,currency:'USD'});
    let calls=0;
    const service=createSandboxRefundService({config,secret:'s'.repeat(80),journal,authorize:async()=>true,dispatch:async()=>{calls++;throw Error('should_not_dispatch');}});
    assert.deepEqual(await service.request({orderKey:key,buyerSubjectId:'subject',confirmed:true}),{status:'unknown',retryAllowed:false});
    assert.equal(calls,0);
    assert.throws(()=>verifyRefund({id:refundId,status:'COMPLETED',amount:{currencyCode:'USD',value:'2.00'}},{refundId,merchantId:config.merchantId,orderKey:key}),/refund_mismatch/);
    await assert.rejects(service.request({orderKey:key,buyerSubjectId:'subject',confirmed:false}),/consent_required/);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('refund transport refuses Live, unrelated APIs and redirects',async()=>{
  let calls=0;const adapter=refundAdapter(async()=>{calls++;return {status:302}});
  for(const url of ['https://api-m.paypal.com/v2/payments/captures/CAPTURE123456789/refund',
    `${ORIGIN}/v2/checkout/orders`,`${ORIGIN}/v2/payments/captures/CAPTURE123456789/refund?x=1`])
    await assert.rejects(adapter({url,method:'POST'}),/endpoint_rejected/);
  assert.equal(calls,0);
  await assert.rejects(adapter({url:`${ORIGIN}/v2/payments/captures/CAPTURE123456789/refund`,method:'POST'}),/redirect_rejected/);
});

test('merchant endpoint verifies original paid proof before one refund and signs completion',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-refund-http-'));
  const jose=await import('jose');
  const quoteModule=require('./merchant-quote.cjs');
  const {startMerchantServer}=require('./merchant-server.cjs');
  const contract=require(path.resolve(__dirname,'../../../dist/authorization/payment-contract.js'));
  const refundContract=require(path.resolve(__dirname,'../../../dist/authorization/sandbox-refund.js'));
  const pair=await jose.generateKeyPair('ES256',{extractable:true});
  const privateJwk=await jose.exportJWK(pair.privateKey);
  const signed=await quoteModule.createSignedSandboxQuote({config,privateJwk,buyerSubjectId:'subject'});
  const now=new Date().toISOString();
  const quote=await contract.verifySandboxPaymentQuote({compactJws:signed.compactJws,trust:signed.trust,subjectId:'subject',now});
  const proofThread={schemaVersion:1,threadId:'thread',updatedAt:now,
    turns:[{id:'turn-offer',at:now,role:'user',origin:'owner',text:'取得报价'},
      {id:'turn-confirm',at:now,role:'user',origin:'owner',text:'确认购买'}],
    executions:[{id:'run-offer',at:now,turnId:'turn-offer',capabilityId:'paypal-sandbox-sample-file',
      instruction:'quote',ok:true,summary:'报价',payment:{quoteEvidence:quote.evidence}}]};
  const grant=contract.createTalkPaymentGrant({quote,thread:proofThread,offerExecutionId:'run-offer',
    confirmationTurnId:'turn-confirm',subjectId:'subject',now,expiresAt:quote.claims.expiresAt});
  const prepared=contract.prepareTalkPaymentAttempt({thread:proofThread,grant,quote,subjectId:'subject',now});
  const k=prepared.attempt.orderKey;
  const paidJws=await quoteModule.createSignedSandboxPaymentResult({config,privateJwk,quote:quote.claims,
    orderKey:k,captureId,occurredAt:now});
  const journal=new MerchantOrderJournal(path.join(dir,'merchant-orders'));
  await journal.writeOnce(k,'intent',{buyerSubjectId:'subject',amountMinor:100,merchantId:config.merchantId});
  await journal.writeOnce(k,'created',{paypalOrderId:orderId});
  await journal.writeOnce(k,'result',{captureId,compactJws:paidJws});
  let refundCalls=0;
  const dispatch=async req=>{
    const p=new URL(req.url).pathname,m=req.method.toUpperCase();
    if(p==='/v1/oauth2/token')return {status:200,headers:{},data:JSON.stringify({access_token:'test-token',token_type:'Bearer',expires_in:300})};
    if(p===`/v2/checkout/orders/${orderId}`)return {status:200,headers:{},data:JSON.stringify({id:orderId,status:'COMPLETED',purchase_units:[{amount:{currency_code:'USD',value:'1.00'},payee:{merchant_id:config.merchantId},custom_id:k,payments:{captures:[{id:captureId,status:'COMPLETED',amount:{currency_code:'USD',value:'1.00'}}]}}]})};
    if(m==='POST'&&p===`/v2/payments/captures/${captureId}/refund`){refundCalls++;return {status:201,headers:{},data:JSON.stringify({id:refundId,status:'COMPLETED',amount:{currency_code:'USD',value:'1.00'}})};}
    if(p===`/v2/payments/refunds/${refundId}`)return {status:200,headers:{},data:JSON.stringify({id:refundId,status:'COMPLETED',amount:{currency_code:'USD',value:'1.00'},payee:{merchant_id:config.merchantId}})};
    throw Error('unexpected_request');
  };
  let server;
  try{
    server=await startMerchantServer({config,secret:'s'.repeat(80),privateJwk,trust:signed.trust,
      local:dir,atomicWriteFile:(file,data)=>fs.writeFile(file,data),report:()=>{},app:{quit:()=>{}},dispatch});
    const refundRequest={orderKey:k,captureId,amountMinor:100,currency:'USD',requestedAt:now};
    const payload={compactJws:signed.compactJws,grant,attempt:prepared.attempt,
      proofThread:prepared.thread,buyerSubjectId:'subject',resultEvidence:paidJws,refundRequest};
    const post=(body)=>fetch(server.refundUrl,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal((await post({...payload,refundRequest:{...refundRequest,captureId:'WRONG123456789'}})).status,400);
    assert.equal(refundCalls,0);
    const response=await post(payload);
    assert.equal(response.status,200);
    const result=await response.json();
    assert.equal(result.status,'refunded');
    assert.equal((await refundContract.verifySandboxRefundResult({compactJws:result.refundEvidence,
      trust:signed.trust,subjectId:'subject',request:refundRequest,
      now:new Date(Date.now()+2000).toISOString()})).claims.refundId,refundId);
    assert.equal((await (await post(payload)).json()).refundEvidence,result.refundEvidence);
    assert.equal(refundCalls,1);
  }finally{if(server)await server.close();await fs.rm(dir,{recursive:true,force:true});}
});

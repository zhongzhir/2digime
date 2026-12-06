'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MerchantOrderJournal, createMerchantOrderService, merchantAdapter, verifySandboxOrder } = require('./merchant-order.cjs');
const { ORIGIN, secretRef } = require('./sandbox.cjs');
const clientId = 'synthetic-client-'.padEnd(80, 'x');
const config = { provider:'paypal',environment:'sandbox',apiOrigin:ORIGIN,appName:'tujimi-b42b',clientId,clientSecretRef:secretRef(clientId),merchantId:'TESTMERCHANT1',merchantEmail:'sb-test@business.example.com',buyerEmail:'sb-test@personal.example.com' };
const key = 'a'.repeat(64), paypalOrderId = '5O190127TN364715T', amount = '1.00';
const request = { orderKey:key,buyerSubjectId:'subject-1',amountMinor:100,confirmed:true,returnUrl:'http://127.0.0.1:8080/paypal/return',cancelUrl:'http://127.0.0.1:8080/paypal/cancel' };
function order(status, captures) { return { id:paypalOrderId,status,purchase_units:[{amount:{currency_code:'USD',value:amount},payee:{merchant_id:config.merchantId},custom_id:key,...(captures?{payments:{captures}}:{})}] }; }
function responder(calls, stage = { status:'CREATED' }) {
  return async req => {
    calls.push({method:req.method,url:req.url,requestId:req.headers?.get?.('PayPal-Request-Id')});
    const pathname=new URL(req.url).pathname;
    if(pathname.endsWith('/token'))return {status:200,headers:{},data:JSON.stringify({access_token:'test-token',token_type:'Bearer',expires_in:300})};
    if(req.method.toUpperCase()==='POST'&&pathname.endsWith('/orders'))return {status:201,headers:{},data:JSON.stringify({...order('CREATED'),links:[{href:`https://www.sandbox.paypal.com/checkoutnow?token=${paypalOrderId}`,rel:'approve',method:'GET'}]})};
    if(req.method.toUpperCase()==='POST'&&pathname.endsWith('/capture')){stage.status='COMPLETED';return {status:201,headers:{},data:JSON.stringify(order('COMPLETED',[{id:'2GG279541U471931P',status:'COMPLETED',amount:{currency_code:'USD',value:amount}}]))};}
    if(req.method.toUpperCase()==='GET')return {status:200,headers:{},data:JSON.stringify(order(stage.status,stage.status==='COMPLETED'?[{id:'2GG279541U471931P',status:'COMPLETED',amount:{currency_code:'USD',value:amount}}]:undefined))};
    throw Error('unexpected');
  };
}
test('durable merchant intent yields one PayPal order and one capture across repeated calls and restart',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-paypal-'));
  try {
    const calls=[],stage={status:'CREATED'},dispatch=responder(calls,stage),journal=new MerchantOrderJournal(dir);
    const authorize=async()=>true;
    const first=createMerchantOrderService({config,secret:'s'.repeat(80),journal,dispatch,authorize});
    const created=await first.start(request);
    assert.equal(created.status,'created',JSON.stringify(calls));
    const second=createMerchantOrderService({config,secret:'s'.repeat(80),journal:new MerchantOrderJournal(dir),dispatch,authorize});
    assert.equal((await second.start(request)).resumed,true);
    assert.equal(calls.filter(c=>c.method.toUpperCase()==='POST'&&new URL(c.url).pathname.endsWith('/orders')).length,1);
    assert.deepEqual(await second.capture({orderKey:key,buyerSubjectId:'subject-1',confirmed:true}),{status:'awaiting_buyer',financialFactAccepted:false});
    stage.status='APPROVED';
    assert.equal((await second.capture({orderKey:key,buyerSubjectId:'subject-1',confirmed:true})).status,'paid');
    assert.equal((await first.capture({orderKey:key,buyerSubjectId:'subject-1',confirmed:true})).status,'paid');
    assert.equal(calls.filter(c=>c.method.toUpperCase()==='POST'&&new URL(c.url).pathname.endsWith('/capture')).length,1);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
test('uncertain provider creation is never retried; cross-subject and corrupt records fail closed',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-paypal-'));
  try {
    const calls=[],dispatch=async req=>{calls.push(req.url);if(req.url.endsWith('/token'))return {status:200,headers:{},data:JSON.stringify({access_token:'test-token',token_type:'Bearer',expires_in:300})};throw Error('timeout');};
    const journal=new MerchantOrderJournal(dir),merchant=createMerchantOrderService({config,secret:'s'.repeat(80),journal,dispatch,authorize:async()=>true});
    assert.equal((await merchant.start(request)).status,'unknown');
    assert.equal((await merchant.start(request)).retryAllowed,false);
    assert.equal(calls.filter(url=>url.endsWith('/orders')).length,1);
    await assert.rejects(merchant.inspect({orderKey:key,buyerSubjectId:'other'}),/unknown_order/);
    await fs.writeFile(journal.filename(key,'intent'),'{broken');
    await assert.rejects(merchant.start(request),/journal_corrupt/);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
test('minimal create response is journaled before GET and recovered without another POST',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-paypal-recover-'));
  try{
    const calls=[],base=responder(calls),journal=new MerchantOrderJournal(dir);
    let failGet=true;
    const dispatch=async req=>{
      const route=new URL(req.url).pathname;
      if(req.method.toUpperCase()==='GET'&&failGet){failGet=false;throw Error('transient_get_failure');}
      const response=await base(req);
      if(req.method.toUpperCase()==='POST'&&route==='/v2/checkout/orders'){
        const data=JSON.parse(response.data);
        return {...response,data:JSON.stringify({id:data.id,status:data.status,links:data.links})};
      }
      return response;
    };
    const merchant=createMerchantOrderService({config,secret:'s'.repeat(80),journal,dispatch,authorize:async()=>true});
    assert.equal((await merchant.start(request)).status,'unknown');
    assert.ok(await journal.read(key,'provider-response'));
    assert.equal(await journal.read(key,'created'),null);
    assert.equal((await merchant.start(request)).retryAllowed,false);
    assert.equal((await merchant.inspect({orderKey:key,buyerSubjectId:'subject-1'})).status,'awaiting_buyer');
    assert.ok(await journal.read(key,'created'));
    assert.equal(calls.filter(c=>c.method.toUpperCase()==='POST'&&new URL(c.url).pathname==='/v2/checkout/orders').length,1);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('an approved order recovers its journal after the first GET fails, then captures once',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-paypal-approved-recover-'));
  try{
    const calls=[],stage={status:'CREATED'},base=responder(calls,stage),journal=new MerchantOrderJournal(dir);
    let failGet=true;
    const dispatch=async req=>{
      if(req.method.toUpperCase()==='GET'&&failGet){failGet=false;throw Error('transient_get_failure');}
      return base(req);
    };
    const merchant=createMerchantOrderService({config,secret:'s'.repeat(80),journal,dispatch,authorize:async()=>true});
    assert.equal((await merchant.start(request)).status,'unknown');
    assert.ok(await journal.read(key,'provider-response'));
    assert.equal(await journal.read(key,'created'),null);
    stage.status='APPROVED';
    assert.equal((await merchant.inspect({orderKey:key,buyerSubjectId:'subject-1'})).status,'approved');
    assert.ok(await journal.read(key,'created'));
    assert.equal((await merchant.capture({orderKey:key,buyerSubjectId:'subject-1',confirmed:true})).status,'paid');
    assert.equal(calls.filter(c=>c.method.toUpperCase()==='POST'&&new URL(c.url).pathname==='/v2/checkout/orders').length,1);
    assert.equal(calls.filter(c=>c.method.toUpperCase()==='POST'&&new URL(c.url).pathname.endsWith('/capture')).length,1);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('trusted query must match merchant, amount, order and capture before paid',()=>{
  const expected={paypalOrderId,amount,merchantId:config.merchantId,orderKey:key};
  assert.equal(verifySandboxOrder({id:paypalOrderId,status:'COMPLETED',purchaseUnits:[{amount:{currencyCode:'USD',value:amount},payee:{merchantId:config.merchantId},customId:key,payments:{captures:[{id:'2GG279541U471931P',status:'COMPLETED',amount:{currencyCode:'USD',value:amount}}]}}]},expected,'COMPLETED').financialFactAccepted,true);
  for(const changed of [{merchantId:'other'},{amount:'2.00'},{paypalOrderId:'OTHER'}])assert.throws(()=>verifySandboxOrder({id:paypalOrderId,status:'APPROVED',purchaseUnits:[{amount:{currencyCode:'USD',value:amount},payee:{merchantId:config.merchantId},customId:key}]},changed,'APPROVED'),/order_mismatch/);
});
test('final merchant transport refuses Live and unrelated writes',async()=>{
  let calls=0;const adapter=merchantAdapter(async()=>{calls++;return {status:200}});
  for(const url of ['https://api-m.paypal.com/v2/checkout/orders',`${ORIGIN}/v2/payments/captures/123/refund`,`${ORIGIN}/v2/checkout/orders/ABC?x=1`])await assert.rejects(adapter({url,method:'POST'}),/endpoint_rejected/);
  assert.equal(calls,0);
});
test('no purchase dispatch without a trusted per-purchase consent verifier',async()=>{
  assert.throws(()=>createMerchantOrderService({config,secret:'s'.repeat(80),journal:{}}),/consent_verifier_required/);
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-paypal-'));
  try {let calls=0;const merchant=createMerchantOrderService({config,secret:'s'.repeat(80),journal:new MerchantOrderJournal(dir),authorize:async()=>false,dispatch:async()=>{calls++;}});
    await assert.rejects(merchant.start(request),/consent_required/);assert.equal(calls,0);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});

test('local merchant accepts only a verified Talk proof and signs one queried Sandbox capture',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tujimi-paypal-loop-'));
  const jose=await import('jose');
  const quoteModule=require('./merchant-quote.cjs');
  const {startMerchantServer}=require('./merchant-server.cjs');
  const contract=require(path.resolve(__dirname,'../../../dist/authorization/payment-contract.js'));
  const pair=await jose.generateKeyPair('ES256',{extractable:true});
  const privateJwk=await jose.exportJWK(pair.privateKey);
  const signed=await quoteModule.createSignedSandboxQuote({config,privateJwk,buyerSubjectId:'subject-1'});
  const now=new Date().toISOString();
  const quote=await contract.verifySandboxPaymentQuote({compactJws:signed.compactJws,trust:signed.trust,subjectId:'subject-1',now});
  const proofThread={schemaVersion:1,threadId:'test-thread',updatedAt:now,
    turns:[{id:'turn-offer',at:now,role:'user',origin:'owner',text:'取得测试报价'},
      {id:'turn-confirm',at:now,role:'user',origin:'owner',text:'确认使用沙箱虚拟资金购买测试文件。'}],
    executions:[{id:'run-offer',at:now,turnId:'turn-offer',capabilityId:'paypal-sandbox-sample-file',
      instruction:'quote',ok:true,summary:'商家签名报价',payment:{quoteEvidence:quote.evidence}}]};
  const grant=contract.createTalkPaymentGrant({quote,thread:proofThread,offerExecutionId:'run-offer',
    confirmationTurnId:'turn-confirm',subjectId:'subject-1',now,expiresAt:quote.claims.expiresAt});
  const prepared=contract.prepareTalkPaymentAttempt({thread:proofThread,grant,quote,subjectId:'subject-1',now});
  const payload={compactJws:signed.compactJws,grant,attempt:prepared.attempt,
    proofThread:prepared.thread,buyerSubjectId:'subject-1'};
  const stage={status:'CREATED'},calls=[];
  const baseDispatch=responder(calls,stage);
  const dispatch=async request=>{
    const response=await baseDispatch(request);
    if(new URL(request.url).pathname==='/v1/oauth2/token')return response;
    const data=JSON.parse(response.data);
    data.purchase_units[0].custom_id=prepared.attempt.orderKey;
    return {...response,data:JSON.stringify(data)};
  };
  let server;
  try{
    server=await startMerchantServer({config,secret:'s'.repeat(80),privateJwk,trust:signed.trust,
      local:dir,atomicWriteFile:(file,data)=>fs.writeFile(file,data),report:()=>{},
      app:{quit:()=>{}},dispatch});
    const post=(url,body)=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify(body)});
    const forged=await post(server.purchaseUrl,{...payload,attempt:{...payload.attempt,orderKey:'0'.repeat(64)}});
    assert.equal(forged.status,400);
    assert.equal(calls.filter(c=>new URL(c.url).pathname==='/v2/checkout/orders').length,0);
    const created=await (await post(server.purchaseUrl,payload)).json();
    assert.equal(created.status,'created',JSON.stringify(calls));
    assert.match(created.approvalUrl,/^https:\/\/www\.sandbox\.paypal\.com\//);
    const revoked=await (await post(server.statusUrl,{...payload,
      grant:{...payload.grant,status:'revoked',revokedAt:new Date().toISOString()}})).json();
    assert.equal(revoked.status,'awaiting_buyer');
    stage.status='APPROVED';
    const paid=await (await post(server.statusUrl,payload)).json();
    assert.equal(paid.status,'paid');
    const verified=await contract.verifySandboxPaymentResult({compactJws:paid.resultEvidence,
      trust:signed.trust,subjectId:'subject-1',now:new Date().toISOString()});
    assert.equal(verified.claims.orderKey,prepared.attempt.orderKey);
    assert.equal(verified.claims.transactionId,'2GG279541U471931P');
    const again=await (await post(server.statusUrl,payload)).json();
    assert.equal(again.resultEvidence,paid.resultEvidence);
    assert.equal(calls.filter(c=>new URL(c.url).pathname==='/v2/checkout/orders').length,1);
    assert.equal(calls.filter(c=>new URL(c.url).pathname.endsWith('/capture')).length,1);
  }finally{
    if(server)await server.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
});

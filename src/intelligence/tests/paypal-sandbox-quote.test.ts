import assert from 'node:assert/strict';
import test from 'node:test';
import * as path from 'node:path';
import { promises as fs } from 'node:fs';
import type * as Jose from 'jose';
import { createSandboxQuoteProfessional, projectSandboxQuoteOffer } from '../paypal-sandbox-quote';
import { paymentQuoteDigest, verifySandboxPaymentQuote } from '../../authorization/payment-contract';
import { runTalkTurn } from '../loop';
import { emptyThread } from '../store';
import { readThread, writeThread } from '../store';
import { TalkService } from '../service';
import { listConversationSessionsSync } from '../../subject-core/conversation-sessions';
import { GrantStore } from '../../collaboration/grant-store';
import type { TalkChatFn } from '../types';

test('a signed Sandbox merchant quote enters the existing Talk execution without an order or consent', async () => {
  const jose = await (new Function('return import("jose")') as () => Promise<typeof Jose>)();
  const merchant = require(path.resolve('institution/payment-sandbox/paypal/merchant-quote.cjs'));
  const sandbox = require(path.resolve('institution/payment-sandbox/paypal/sandbox.cjs'));
  const clientId = 'synthetic-client-'.padEnd(80, 'x');
  const config = { provider: 'paypal', environment: 'sandbox', apiOrigin: sandbox.ORIGIN,
    appName: 'tujimi-b42b', clientId, clientSecretRef: sandbox.secretRef(clientId),
    merchantId: 'TESTMERCHANT1', merchantEmail: 'sb-test@business.example.com',
    buyerEmail: 'sb-test@personal.example.com' };
  const pair = await jose.generateKeyPair('ES256', { extractable: true });
  const now = new Date();
  const signed = await merchant.createSignedSandboxQuote({ config,
    privateJwk: await jose.exportJWK(pair.privateKey), buyerSubjectId: 'subject-1', now });
  let requests = 0;
  const connection = { url: 'http://127.0.0.1:54321/quote/' + 'a'.repeat(48), trust: signed.trust };
  const agent = createSandboxQuoteProfessional(connection, 'subject-1', (async (_url: string, init?: RequestInit) => {
      requests += 1;
      assert.equal(init?.method, 'POST');
      return new Response(JSON.stringify({ compactJws: signed.compactJws }), { status: 200 });
    }) as typeof fetch);
  let chats = 0;
  const chat: TalkChatFn = async () => {
    chats += 1;
    return chats === 1
      ? { text: '', toolCalls: [{ id: 'tool-1', name: 'delegate',
        arguments: JSON.stringify({ capabilityId: agent.id, instruction: '取得测试文件报价' }) }] }
      : { text: '测试文件报价为 USD 1.00，尚未付款。' };
  };
  const ran = await runTalkTurn({ thread: emptyThread(now.toISOString(), 'talk-quote'),
    userText: '请看看测试文件的价格', selfContext: '', agents: [agent], chat,
    workRoot: path.resolve('build/payment-contract-tests'), now: now.toISOString(),
    deadlineAt: Date.now() + 20_000 });
  assert.equal(requests, 1);
  const offer = ran.thread.executions.find(e => e.capabilityId === agent.id);
  assert.equal(offer?.ok, true);
  assert.equal(offer?.payment?.quoteEvidence?.source, 'sandbox-merchant-attestation');
  assert.equal(ran.thread.executions.some(e => e.payment?.attempt), false);
  const projected = await projectSandboxQuoteOffer(ran.thread, connection, 'subject-1', now.toISOString());
  assert.equal(projected?.amount, 'USD 1.00');
  assert.equal(projected?.merchantId, config.merchantId);
  assert.equal(await projectSandboxQuoteOffer(ran.thread, connection, 'other-subject', now.toISOString()), undefined);
  assert.equal(await projectSandboxQuoteOffer(ran.thread, connection, 'subject-1',
    new Date(now.valueOf() + 61 * 60_000).toISOString()), undefined);
  const altered = structuredClone(ran.thread);
  altered.executions[0]!.payment!.quoteEvidence!.proofDigest = '0'.repeat(64);
  assert.equal(await projectSandboxQuoteOffer(altered, connection, 'subject-1', now.toISOString()), undefined);
  const verified = await verifySandboxPaymentQuote({ compactJws: signed.compactJws,
    trust: connection.trust, subjectId: 'subject-1', now: now.toISOString() });
  const attempted = structuredClone(ran.thread);
  attempted.executions.push({ id: 'run-purchase', at: now.toISOString(), turnId: 'turn-confirm',
    capabilityId: agent.id, instruction: 'purchase_once', ok: false, summary: '尚未付款',
    payment: { attempt: { grantId: 'grant-1', quoteDigest: paymentQuoteDigest(verified.claims),
      orderKey: 'a'.repeat(64), preparedAt: now.toISOString() } } });
  assert.equal(await projectSandboxQuoteOffer(attempted, connection, 'subject-1', now.toISOString()), undefined);
});

test('an owner click persists one Talk grant and attempt; repeated clicks can only query the original', async t => {
  const root = path.resolve('build/payment-contract-tests');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'talk-confirm-'));
  t.after(async () => { assert.ok(dir.startsWith(root + path.sep)); await fs.rm(dir, { recursive: true, force: true }); });
  const jose = await (new Function('return import("jose")') as () => Promise<typeof Jose>)();
  const merchant = require(path.resolve('institution/payment-sandbox/paypal/merchant-quote.cjs'));
  const sandbox = require(path.resolve('institution/payment-sandbox/paypal/sandbox.cjs'));
  const clientId = 'synthetic-client-'.padEnd(80, 'x');
  const config = { provider: 'paypal', environment: 'sandbox', apiOrigin: sandbox.ORIGIN,
    appName: 'tujimi-b42b', clientId, clientSecretRef: sandbox.secretRef(clientId),
    merchantId: 'TESTMERCHANT1', merchantEmail: 'sb-test@business.example.com',
    buyerEmail: 'sb-test@personal.example.com' };
  const now = new Date();
  const pair = await jose.generateKeyPair('ES256', { extractable: true });
  const signed = await merchant.createSignedSandboxQuote({ config,
    privateJwk: await jose.exportJWK(pair.privateKey), buyerSubjectId: 'subject-1', now });
  const connection = { url: 'http://127.0.0.1:54321/quote/' + 'a'.repeat(48), trust: signed.trust };
  const threadId = listConversationSessionsSync(dir).currentId;
  const verified = await verifySandboxPaymentQuote({ compactJws: signed.compactJws,
    trust: connection.trust, subjectId: 'subject-1', now: now.toISOString() });
  const thread = emptyThread(now.toISOString(), threadId);
  thread.turns.push({ id: 'turn-offer', at: now.toISOString(), role: 'user', origin: 'owner', text: '购买测试服务' });
  thread.executions.push({ id: 'run-offer', at: now.toISOString(), turnId: 'turn-offer',
    capabilityId: 'paypal-sandbox-sample-file', instruction: '取得报价', ok: true,
    summary: '测试报价', payment: { quoteEvidence: verified.evidence } });
  await writeThread(dir, thread);
  let subjectId = 'subject-1';
  const service = new TalkService(() => ({ rootDir: dir, subjectId }), null, () => [], () => now.toISOString());
  const [first, duplicate] = await Promise.all([
    service.confirmSandboxPaymentOffer({ offerExecutionId: 'run-offer', connection }),
    service.confirmSandboxPaymentOffer({ offerExecutionId: 'run-offer', connection }),
  ]);
  assert.equal(first.kind, 'persist_before_dispatch');
  assert.equal(duplicate.kind, 'query_original');
  assert.equal(first.attempt.orderKey, duplicate.attempt.orderKey);
  const reopened = await readThread(dir, now.toISOString(), threadId);
  assert.equal(reopened.turns.filter(turn => turn.text.includes('确认使用沙箱虚拟资金')).length, 1);
  assert.equal(reopened.executions.filter(e => e.payment?.attempt).length, 1);
  assert.equal((await (await GrantStore.open(dir)).list()).length, 1);
  const merchantPurchase = require(path.resolve('institution/payment-sandbox/paypal/merchant-purchase.cjs'));
  const proofPayload = { compactJws: first.quote.evidence.compactJws, grant: first.grant,
    attempt: first.attempt, proofThread: first.proofThread, buyerSubjectId: first.subjectId };
  const verifiedByMerchant = await merchantPurchase.verifySandboxPurchaseProof({ payload: proofPayload,
    trust: connection.trust, now: now.toISOString(), requireCurrent: true });
  assert.equal(verifiedByMerchant.orderKey, first.attempt.orderKey);
  assert.equal(JSON.stringify(first.proofThread).includes('购买测试服务'), false);
  await assert.rejects(merchantPurchase.verifySandboxPurchaseProof({ payload: {
    ...proofPayload, grant: { ...first.grant, grantorSubjectId: 'other-subject' } },
    trust: connection.trust, now: now.toISOString() }), /grant_mismatch|consent_mismatch/);
  await assert.rejects(merchantPurchase.verifySandboxPurchaseProof({ payload: {
    ...proofPayload, attempt: { ...first.attempt, orderKey: '0'.repeat(64) } },
    trust: connection.trust, now: now.toISOString() }), /attempt_mismatch|durable_attempt_required/);
  const paidProof = await merchant.createSignedSandboxPaymentResult({ config,
    privateJwk: await jose.exportJWK(pair.privateKey), quote: verified.claims,
    orderKey: first.attempt.orderKey, captureId: '2GG279541U471931P',
    occurredAt: now.toISOString() });
  await service.recordSandboxPaymentResult({ offerExecutionId: 'run-offer',
    compactJws: paidProof, connection });
  await service.recordSandboxPaymentResult({ offerExecutionId: 'run-offer',
    compactJws: paidProof, connection });
  const delivered = await readThread(dir, now.toISOString(), threadId);
  assert.equal(delivered.turns.filter(turn => turn.result?.title === '测试文件').length, 1);
  assert.match(await fs.readFile(delivered.turns.at(-1)!.result!.path!, 'utf8'), /沙箱测试文件/);
  delivered.executions.push({ ...delivered.executions[0]!, id: 'later-offer' });
  await writeThread(dir, delivered);
  assert.equal((await service.confirmSandboxPaymentOffer({ offerExecutionId: 'run-offer',
    connection, queryOnly: true })).kind, 'query_original');
  subjectId = 'other-subject';
  await assert.rejects(service.confirmSandboxPaymentOffer({ offerExecutionId: 'run-offer', connection, queryOnly: true }),
    /wrong_merchant_application_or_subject/);
  assert.equal((await readThread(dir, now.toISOString(), threadId)).executions.length, 3);
});

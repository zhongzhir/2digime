import assert from 'node:assert/strict';
import test, { before } from 'node:test';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type * as Jose from 'jose';
import {
  attachPaymentEvidence, createPaymentGrant, paymentOrderKey, paymentQuoteDigest,
  createTalkPaymentGrant, prepareTalkPaymentAttempt,
  preparePaymentAttempt, projectPaymentResults, verifySyntheticPaymentQuote, verifySyntheticPaymentResult,
  verifySandboxPaymentQuote, verifySandboxPaymentResult,
  type PaymentQuote, type PaymentResult, type SyntheticMerchantTrust, type VerifiedPaymentQuote,
  type VerifiedPaymentResult,
} from '../../authorization/payment-contract';
import { GrantStore } from '../../collaboration/grant-store';
import type { AuthorizationGrant } from '../../collaboration/schema';
import { JsonObjectStore } from '../../infrastructure/json-store';
import { JobStore } from '../../work-runtime/job-store';
import { recoverJobOnStartup, type ExecutionJob } from '../../work-runtime/execution-job';
import { buildActionReceipt, writeActionReceiptFile, type ActionReceipt } from '../action-receipt';
import { projectRemoteAuthorization } from '../remote-authorization';
import { projectReadonlyTools } from '../adapters/mcp-readonly-policy';
import { DEFAULT_FORBIDDEN_OPERATIONS } from '../../execution/external-executor-contract';
import { persistTalkPaymentAttempt, readThread } from '../../intelligence/store';
import type { TalkThread } from '../../intelligence/types';

const now = '2026-12-05T00:01:00.000Z';
const later = '2026-12-05T01:00:00.000Z';
let jose: typeof Jose;
let privateKey: Awaited<ReturnType<typeof Jose.generateKeyPair>>['privateKey'];
let trust: SyntheticMerchantTrust;
const quote: PaymentQuote = {
  schemaVersion: 'payment-quote/1', environment: 'synthetic', provider: 'synthetic',
  merchantId: 'fixture-merchant', applicationId: 'fixture-app', orderId: 'order-1',
  buyerSubjectId: 'subject-1', capabilityId: 'synthetic-service', serviceId: 'sample-file',
  serviceVersion: '1', quantity: 1, amountMinor: 100, currency: 'CNY',
  issuedAt: '2026-12-05T00:00:00.000Z', expiresAt: '2026-12-05T00:10:00.000Z',
  refundTerms: '合成服务可全额退款', deliveryTerms: '合成文件一份',
};
const job: ExecutionJob = {
  id: 'job_1', taskId: 'task_1', capabilityId: quote.capabilityId, status: 'queued', createdAt: now,
};

before(async () => {
  jose = await (new Function('return import("jose")') as () => Promise<typeof Jose>)();
  const keys = await jose.generateKeyPair('ES256');
  privateKey = keys.privateKey;
  trust = { environment: 'synthetic', provider: 'synthetic', issuer: 'fixture-issuer',
    merchantId: quote.merchantId, applicationId: quote.applicationId,
    publicKeys: [{ ...await jose.exportJWK(keys.publicKey), kid: 'fixture-key', alg: 'ES256' }] };
});

async function sign(claims: unknown, kind: 'quote' | 'result', issuer = trust.issuer): Promise<string> {
  return new jose.CompactSign(Buffer.from(JSON.stringify({ issuer, claims })))
    .setProtectedHeader({ alg: 'ES256', kid: 'fixture-key', typ: `tujimi-synthetic-payment-${kind}+jws` })
    .sign(privateKey);
}
async function verifyQuote(q: unknown = quote, at = now): Promise<VerifiedPaymentQuote> {
  return verifySyntheticPaymentQuote({ compactJws: await sign(q, 'quote'), trust, subjectId: quote.buyerSubjectId, now: at });
}
function result(fields: Partial<PaymentResult> = {}): PaymentResult {
  return { schemaVersion: 'payment-result/1', environment: 'synthetic', provider: 'synthetic',
    merchantId: quote.merchantId, applicationId: quote.applicationId, orderId: quote.orderId,
    buyerSubjectId: quote.buyerSubjectId, quoteDigest: paymentQuoteDigest(quote), orderKey: paymentOrderKey(quote),
    amountMinor: quote.amountMinor, currency: 'CNY', receiptId: 'receipt-paid', transactionId: 'txn-1',
    status: 'paid', occurredAt: '2026-12-05T00:02:00.000Z', ...fields };
}
async function verifyResult(r: unknown = result(), at = later): Promise<VerifiedPaymentResult> {
  return verifySyntheticPaymentResult({ compactJws: await sign(r, 'result'), trust, subjectId: quote.buyerSubjectId, now: at });
}
async function fixture() {
  const q = await verifyQuote();
  const grant = createPaymentGrant({ quote: q, job, subjectId: quote.buyerSubjectId, now, expiresAt: quote.expiresAt });
  const input = { job, grant, quote: q, subjectId: quote.buyerSubjectId, now };
  const prepared = preparePaymentAttempt(input);
  const receipt = buildActionReceipt({ receiptId: 'audit-1', subjectId: quote.buyerSubjectId, taskId: job.taskId,
    jobId: job.id, grantId: grant.id, capabilityId: job.capabilityId, adapterId: 'synthetic-fixture',
    adapterType: 'tool', adapterVersion: '1', sentFields: [], materialRefs: [], startedAt: now });
  return { q, grant, input, prepared, receipt };
}

test('signed quote binds exact consent; preparing does not mutate input or perform payment', async () => {
  const f = await fixture();
  assert.equal(f.prepared.kind, 'persist_before_dispatch');
  assert.equal(job.paymentAttempt, undefined);
  assert.equal(f.prepared.job.status, 'queued');
  assert.equal(f.grant.scope.payment?.quote.amountMinor, 100);
  assert.equal(f.prepared.job.paymentAttempt?.orderKey, paymentOrderKey(quote));
  assert.deepEqual(projectPaymentResults(f.q, []), { environment: 'synthetic', payment: 'unknown', delivery: 'unverified', identity: 'unchanged' });
});

for (const [field, value] of Object.entries({
  amountMinor: 101, quantity: 2, serviceVersion: '2', serviceId: 'another-service', orderId: 'another-order',
  refundTerms: 'changed refund', deliveryTerms: 'changed delivery', expiresAt: '2026-12-05T00:09:00.000Z',
})) {
  test(`changing quote ${field} requires a new explicit consent`, async () => {
    const f = await fixture(); const changed = await verifyQuote({ ...quote, [field]: value });
    assert.throws(() => preparePaymentAttempt({ ...f.input, quote: changed }), /consent_mismatch/);
  });
}

test('wrong merchant, application, buyer, currency and real-money environments are rejected', async () => {
  for (const patch of [
    { merchantId: 'other' }, { applicationId: 'other' }, { buyerSubjectId: 'other' },
    { currency: 'USD' }, { environment: 'live' }, { environment: 'sandbox' }, { provider: 'alipay' },
  ]) await assert.rejects(verifyQuote({ ...quote, ...patch }));
  await assert.rejects(verifySyntheticPaymentQuote({ compactJws: await sign(quote, 'quote'),
    trust: { ...trust, environment: 'live' as never }, subjectId: quote.buyerSubjectId, now }), /synthetic_only/);
});

test('money is an exact positive safe integer; malformed or extra sensitive fields fail closed', async () => {
  for (const amountMinor of [0, -1, 0.1, Number.MAX_SAFE_INTEGER + 1, '100', null]) {
    await assert.rejects(verifyQuote({ ...quote, amountMinor }), /invalid_amount_or_quantity/);
  }
  await assert.rejects(verifyQuote({ ...quote, cardNumber: 'should-not-be-retained' }), /invalid_fields/);
  await assert.rejects(verifyQuote({ ...quote, issuedAt: '2026-02-30T00:00:00.000Z' }), /invalid_time/);
});

test('generic grants, delegated grants, cross-task/job/subject/capability and absent consent cannot pay', async () => {
  const f = await fixture();
  for (const grant of [
    { ...f.grant, scope: { actions: ['execute_subtask'] } },
    { ...f.grant, scope: { ...f.grant.scope, actions: ['purchase_once', 'anything'] } },
    { ...f.grant, grantorSubjectId: 'other' },
    { ...f.grant, origin: { kind: 'personal_context_contract', contractId: 'c', exchangeId: 'e', purposeDigest: 'd' } },
  ] as AuthorizationGrant[]) assert.throws(() => preparePaymentAttempt({ ...f.input, grant }), /consent_mismatch/);
  for (const patch of [{ id: 'other' }, { taskId: 'other' }, { capabilityId: 'other' }]) {
    assert.throws(() => preparePaymentAttempt({ ...f.input, job: { ...job, ...patch } }), /consent_mismatch/);
  }
  assert.throws(() => preparePaymentAttempt({ ...f.input, subjectId: 'other' }), /consent_mismatch/);
});

test('expired, revoked, future or malformed consent and cancelled jobs cannot initiate payment', async () => {
  const f = await fixture();
  for (const patch of [
    { status: 'revoked', revokedAt: now }, { status: 'expired' }, { expiresAt: now },
    { grantedAt: later }, { expiresAt: 'not-a-date' }, { expiresAt: later },
  ]) assert.throws(() => preparePaymentAttempt({ ...f.input, grant: { ...f.grant, ...patch } as AuthorizationGrant }));
  assert.throws(() => preparePaymentAttempt({ ...f.input, now: later }), /consent_inactive/);
  assert.throws(() => preparePaymentAttempt({ ...f.input, job: { ...job, status: 'cancelled' } }), /job_not_active/);
  assert.throws(() => createPaymentGrant({ quote: f.q, job, subjectId: quote.buyerSubjectId, now: later, expiresAt: later }));
});

test('parallel preparations and updated prices retain one merchant key; a persisted attempt is query-only', async () => {
  const f = await fixture();
  const copies = await Promise.all(Array.from({ length: 30 }, async () => preparePaymentAttempt(f.input)));
  assert.equal(new Set(copies.map(p => p.job.paymentAttempt!.orderKey)).size, 1);
  assert.equal(paymentOrderKey({ ...quote, amountMinor: 150, serviceVersion: '2' }), paymentOrderKey(quote));
  const retry = preparePaymentAttempt({ ...f.input, job: f.prepared.job });
  assert.equal(retry.kind, 'query_original');
  assert.deepEqual(retry.job.paymentAttempt, f.prepared.job.paymentAttempt);
  assert.equal(recoverJobOnStartup(f.prepared.job, false), 'mark_failed');
  assert.equal(recoverJobOnStartup(f.prepared.job, true), 'mark_failed');
  assert.equal(recoverJobOnStartup(job, false), 'requeue');
});

test('Grant, Execution and ActionReceipt survive disk reopen; cached proofs must be reverified', async t => {
  const root = path.resolve('build', 'payment-contract-tests');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'case-'));
  t.after(async () => { assert.ok(path.resolve(dir).startsWith(root + path.sep)); await fs.rm(dir, { recursive: true, force: true }); });
  const f = await fixture();
  await (await GrantStore.open(dir)).put(f.grant);
  await new JobStore(new JsonObjectStore({ dir: path.join(dir, 'jobs') })).put(f.prepared.job);
  const paid = await verifyResult();
  const receipt = attachPaymentEvidence({ receipt: f.receipt, job: f.prepared.job, grant: f.grant, quote: f.q, result: paid });
  const receiptPath = await writeActionReceiptFile(path.join(dir, 'audit'), receipt);
  const restoredGrant = (await (await GrantStore.open(dir)).get(f.grant.id))!;
  const restoredJob = (await new JobStore(new JsonObjectStore<ExecutionJob>({ dir: path.join(dir, 'jobs') })).get(job.id))!;
  const restoredReceipt = JSON.parse(await fs.readFile(receiptPath, 'utf8')) as ActionReceipt;
  const q = await verifySyntheticPaymentQuote({ compactJws: restoredGrant.scope.payment!.quoteEvidence.compactJws,
    trust, subjectId: quote.buyerSubjectId, now: later });
  assert.equal(preparePaymentAttempt({ ...f.input, grant: restoredGrant, job: restoredJob, quote: q, now: later }).kind, 'query_original');
  const proofs = await Promise.all(restoredReceipt.paymentEvidence!.map(e => verifySyntheticPaymentResult({
    compactJws: e.compactJws, trust, subjectId: quote.buyerSubjectId, now: later,
  })));
  assert.equal(projectPaymentResults(q, proofs).payment, 'paid');
  assert.throws(() => projectPaymentResults(q, [JSON.parse(JSON.stringify(paid))]), /unverified_result/);
  assert.throws(() => preparePaymentAttempt({ ...f.input, job: { ...restoredJob,
    paymentAttempt: { ...restoredJob.paymentAttempt!, orderKey: 'different' } } }), /attempt_mismatch/);
});

test('browser return, verified:true, model content, tampered signatures and untrusted keys are not evidence', async () => {
  const f = await fixture();
  assert.throws(() => projectPaymentResults(f.q, [{ claims: result(), verified: true } as unknown as VerifiedPaymentResult]), /unverified_result/);
  const signed = await sign(quote, 'quote'); const parts = signed.split('.');
  parts[1] = Buffer.from(JSON.stringify({ issuer: trust.issuer, claims: { ...quote, amountMinor: 1 } })).toString('base64url');
  await assert.rejects(verifySyntheticPaymentQuote({ compactJws: parts.join('.'), trust, subjectId: quote.buyerSubjectId, now }));
  const other = await jose.generateKeyPair('ES256');
  await assert.rejects(verifySyntheticPaymentQuote({ compactJws: signed, trust: { ...trust,
    publicKeys: [{ ...await jose.exportJWK(other.publicKey), kid: 'fixture-key' }] }, subjectId: quote.buyerSubjectId, now }));
  await assert.rejects(verifySyntheticPaymentResult({ compactJws: 'https://example.test/return?success=true', trust,
    subjectId: quote.buyerSubjectId, now }));
  await assert.rejects(verifySyntheticPaymentQuote({ compactJws: await sign(quote, 'quote', 'other-issuer'), trust,
    subjectId: quote.buyerSubjectId, now }), /invalid_issuer/);
});

test('even correctly signed wrong-order, wrong-amount, wrong-quote or future results fail binding', async () => {
  const f = await fixture();
  for (const patch of [{ orderId: 'other' }, { amountMinor: 1 }, { quoteDigest: 'a'.repeat(64) }, { orderKey: 'b'.repeat(64) }]) {
    const r = await verifyResult(result(patch));
    assert.throws(() => projectPaymentResults(f.q, [r]), /result_mismatch/);
  }
  await assert.rejects(verifyResult(result(), now), /future_evidence/);
  await assert.rejects(verifyResult(result({ transactionId: null })), /paid_without_transaction/);
  for (const patch of [{ merchantId: 'other' }, { applicationId: 'other' }, { buyerSubjectId: 'other' }, { environment: 'live' }, { currency: 'USD' }]) {
    await assert.rejects(verifyResult({ ...result(), ...patch }));
  }
});

test('cancellation/revocation/expiry never erase a late valid payment or authorize another charge', async () => {
  const f = await fixture(); const paid = await verifyResult();
  const cancelled: ExecutionJob = { ...f.prepared.job, status: 'cancelled', finishedAt: now };
  const revoked: AuthorizationGrant = { ...f.grant, status: 'revoked', revokedAt: now };
  assert.equal(preparePaymentAttempt({ ...f.input, job: cancelled, grant: revoked, now: later }).kind, 'query_original');
  const receipt = attachPaymentEvidence({ receipt: f.receipt, job: cancelled, grant: revoked, quote: f.q, result: paid });
  assert.equal(receipt.paymentEvidence?.length, 1);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(projectPaymentResults(f.q, [paid]), { environment: 'synthetic', payment: 'paid', delivery: 'unverified', identity: 'unchanged' });
  assert.throws(() => attachPaymentEvidence({ receipt: f.receipt, job, grant: f.grant, quote: f.q, result: paid }), /missing_or_wrong_attempt/);
});

test('duplicate and out-of-order evidence cannot regress payment; conflicting transactions require review', async () => {
  const f = await fixture(); const paid = await verifyResult();
  const pending = await verifyResult(result({ status: 'pending', transactionId: null, receiptId: 'receipt-pending', occurredAt: now }));
  const closed = await verifyResult(result({ status: 'closed', transactionId: null, receiptId: 'receipt-closed' }));
  for (const items of [[paid, pending], [pending, paid, paid], [closed, paid]]) {
    assert.equal(projectPaymentResults(f.q, items).payment, 'paid');
  }
  const first = attachPaymentEvidence({ receipt: f.receipt, job: f.prepared.job, grant: f.grant, quote: f.q, result: paid });
  const duplicate = attachPaymentEvidence({ receipt: first, job: f.prepared.job, grant: f.grant, quote: f.q, result: paid });
  assert.equal(duplicate.paymentEvidence?.length, 1);
  const conflict = await verifyResult(result({ transactionId: 'different-txn', receiptId: 'different-receipt' }));
  assert.equal(projectPaymentResults(f.q, [paid, conflict]).payment, 'review_required');
  const reusedId = await verifyResult(result({ status: 'closed' }));
  assert.equal(projectPaymentResults(f.q, [paid, reusedId]).payment, 'review_required');
});

test('financial consent cannot weaken generic remote, readonly MCP or external-executor payment prohibitions', async () => {
  const f = await fixture();
  assert.throws(() => projectRemoteAuthorization({ goal: 'buy', grant: f.grant }), /付款授权不能降级/);
  assert.deepEqual(projectReadonlyTools([{ name: 'pay', annotations: { readOnlyHint: true } }], ['pay']), []);
  assert.ok(DEFAULT_FORBIDDEN_OPERATIONS.includes('payment'));
});

test('PayPal sandbox/USD evidence stays isolated from synthetic and Live identities', async () => {
  const sandboxQuote: PaymentQuote = { ...quote, environment: 'sandbox', provider: 'paypal', currency: 'USD' };
  const sandboxTrust: SyntheticMerchantTrust = { ...trust, environment: 'sandbox', provider: 'paypal' };
  const signSandbox = (claims: unknown, kind: 'quote' | 'result') => new jose.CompactSign(
    Buffer.from(JSON.stringify({ issuer: sandboxTrust.issuer, claims })))
    .setProtectedHeader({ alg: 'ES256', kid: 'fixture-key', typ: `tujimi-sandbox-payment-${kind}+jws` })
    .sign(privateKey);
  const input = { compactJws: await signSandbox(sandboxQuote, 'quote'), trust: sandboxTrust,
    subjectId: sandboxQuote.buyerSubjectId, now };
  const verified = await verifySandboxPaymentQuote(input);
  assert.equal(verified.evidence.source, 'sandbox-merchant-attestation');
  assert.deepEqual(projectPaymentResults(verified, []), {
    environment: 'sandbox', payment: 'unknown', delivery: 'unverified', identity: 'unchanged',
  });
  await assert.rejects(verifySyntheticPaymentQuote(input), /synthetic_only/);
  await assert.rejects(verifySandboxPaymentQuote({ ...input, trust: trust }), /sandbox_only/);
  await assert.rejects(verifySandboxPaymentQuote({ ...input, trust: { ...sandboxTrust, merchantId: 'other' } }), /wrong_merchant/);
  for (const changed of [{ environment: 'live' }, { currency: 'CNY' }, { provider: 'synthetic' }]) {
    await assert.rejects(verifySandboxPaymentQuote({ ...input, compactJws: await signSandbox({ ...sandboxQuote, ...changed }, 'quote') }),
      /unsupported_payment_environment/);
  }
  const paid: PaymentResult = { schemaVersion: 'payment-result/1', environment: 'sandbox', provider: 'paypal',
    merchantId: sandboxQuote.merchantId, applicationId: sandboxQuote.applicationId, orderId: sandboxQuote.orderId,
    buyerSubjectId: sandboxQuote.buyerSubjectId, quoteDigest: paymentQuoteDigest(sandboxQuote), orderKey: paymentOrderKey(sandboxQuote),
    amountMinor: 100, currency: 'USD', receiptId: 'receipt-1', transactionId: 'capture-1', status: 'paid', occurredAt: now };
  const verifiedPaid = await verifySandboxPaymentResult({ ...input, compactJws: await signSandbox(paid, 'result') });
  assert.equal(projectPaymentResults(verified, [verifiedPaid]).payment, 'paid');
  assert.equal(projectPaymentResults(verified, [verifiedPaid]).identity, 'unchanged');
});

test('current Talk confirmation persists one exact purchase intent before merchant dispatch; restart is query-only', async t => {
  const root = path.resolve('build', 'payment-contract-tests');
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, 'talk-'));
  t.after(async () => { assert.ok(path.resolve(dir).startsWith(root + path.sep)); await fs.rm(dir, { recursive: true, force: true }); });
  const q = await verifyQuote();
  const thread: TalkThread = {
    schemaVersion: 1, threadId: 'talk-purchase', updatedAt: now,
    turns: [
      { id: 'turn-offer', at: '2026-12-05T00:00:30.000Z', role: 'assistant', text: '测试服务报价' },
      { id: 'turn-confirm', at: now, role: 'user', origin: 'owner', text: '确认购买这项测试服务' },
    ],
    executions: [{ id: 'run-offer', at: '2026-12-05T00:00:30.000Z', turnId: 'turn-offer',
      capabilityId: quote.capabilityId, instruction: '取得报价', ok: true, summary: '商家报价',
      payment: { quoteEvidence: q.evidence } }],
  };
  const grant = createTalkPaymentGrant({ quote: q, thread, offerExecutionId: 'run-offer',
    confirmationTurnId: 'turn-confirm', subjectId: quote.buyerSubjectId, now, expiresAt: quote.expiresAt });
  assert.equal(grant.scope.payment?.mode, 'talk');
  const prepared = prepareTalkPaymentAttempt({ thread, grant, quote: q, subjectId: quote.buyerSubjectId, now });
  assert.equal(prepared.kind, 'persist_before_dispatch');
  assert.equal(thread.executions.length, 1);
  await (await GrantStore.open(dir)).put(grant);
  await persistTalkPaymentAttempt(dir, prepared.thread, prepared.attempt, now);
  const reopened = await readThread(dir, later, thread.threadId);
  const restoredGrant = (await (await GrantStore.open(dir)).get(grant.id))!;
  const restoredQuote = await verifySyntheticPaymentQuote({ compactJws: restoredGrant.scope.payment!.quoteEvidence.compactJws,
    trust, subjectId: quote.buyerSubjectId, now: later });
  assert.equal(prepareTalkPaymentAttempt({ thread: reopened, grant: restoredGrant, quote: restoredQuote,
    subjectId: quote.buyerSubjectId, now: later }).kind, 'query_original');
  await assert.rejects(persistTalkPaymentAttempt(dir, thread, prepared.attempt, now), /attempt_mismatch/);
});

test('Talk purchase refuses model text, wrong subject and altered quote as owner consent', async () => {
  const q = await verifyQuote();
  const thread: TalkThread = { schemaVersion: 1, threadId: 'talk-purchase', updatedAt: now,
    turns: [{ id: 'turn-model', at: now, role: 'assistant', text: '我同意付款' }],
    executions: [{ id: 'run-offer', at: now, turnId: 'turn-model', capabilityId: quote.capabilityId,
      instruction: '报价', ok: true, summary: '报价', payment: { quoteEvidence: q.evidence } }] };
  const input = { quote: q, thread, offerExecutionId: 'run-offer', confirmationTurnId: 'turn-model',
    subjectId: quote.buyerSubjectId, now, expiresAt: quote.expiresAt };
  assert.throws(() => createTalkPaymentGrant(input), /talk_offer_or_confirmation_mismatch/);
  const ownerThread: TalkThread = { ...thread, turns: [...thread.turns,
    { id: 'turn-confirm', at: now, role: 'user', origin: 'owner', text: '确认测试购买' }] };
  const granted = createTalkPaymentGrant({ ...input, thread: ownerThread, confirmationTurnId: 'turn-confirm' });
  assert.throws(() => prepareTalkPaymentAttempt({ thread: ownerThread, grant: granted, quote: q,
    subjectId: 'other', now }), /consent_mismatch/);
  const changed = await verifyQuote({ ...quote, amountMinor: 101 });
  assert.throws(() => prepareTalkPaymentAttempt({ thread: ownerThread, grant: granted, quote: changed,
    subjectId: quote.buyerSubjectId, now }), /consent_mismatch/);
});

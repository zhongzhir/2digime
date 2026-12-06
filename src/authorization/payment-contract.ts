/**
 * Mechanical authorization contract, NOT a payment executor.
 * Sandbox merchant evidence is not a provider signature. No provider secrets.
 * Merchant attestation is not a payment-provider signature or an identity claim.
 */
import { createHash } from 'node:crypto';
import type * as Jose from 'jose';
import type { AuthorizationGrant } from '../collaboration/schema';
import type { ExecutionJob } from '../work-runtime/execution-job';
import type { ActionReceipt } from '../capability/action-receipt';
import type { TalkExecution, TalkThread } from '../intelligence/types';

export interface PaymentQuote {
  schemaVersion: 'payment-quote/1';
  environment: 'synthetic' | 'sandbox';
  provider: 'synthetic' | 'paypal';
  merchantId: string;
  applicationId: string;
  orderId: string;
  buyerSubjectId: string;
  capabilityId: string;
  serviceId: string;
  serviceVersion: string;
  quantity: number;
  /** Total including all fees, in minor units. Only synthetic/CNY or PayPal sandbox/USD. */
  amountMinor: number;
  currency: 'CNY' | 'USD';
  issuedAt: string;
  expiresAt: string;
  refundTerms: string;
  deliveryTerms: string;
}

/** Immutable consent snapshot within the existing Grant; no order state here. */
export interface WorkPaymentAuthorization {
  mode: 'work';
  quote: PaymentQuote;
  /** Archived signature, reverified after restart; the normalized quote alone is not trusted. */
  quoteEvidence: PaymentEvidence;
  taskId: string;
  jobId: string;
}

/** Current Talk surface. A buyer confirmation binds one signed offer in one Thread. */
export interface TalkPaymentAuthorization {
  mode: 'talk';
  quote: PaymentQuote;
  quoteEvidence: PaymentEvidence;
  threadId: string;
  offerExecutionId: string;
  confirmationTurnId: string;
}
export type PaymentAuthorization = WorkPaymentAuthorization | TalkPaymentAuthorization;

/** Existing Execution Record holds the attempt, not the Grant or a new store. */
export interface PaymentAttempt {
  grantId: string;
  quoteDigest: string;
  orderKey: string;
  preparedAt: string;
}

export interface PaymentResult {
  schemaVersion: 'payment-result/1';
  environment: 'synthetic' | 'sandbox';
  provider: 'synthetic' | 'paypal';
  merchantId: string;
  applicationId: string;
  orderId: string;
  buyerSubjectId: string;
  quoteDigest: string;
  orderKey: string;
  amountMinor: number;
  currency: 'CNY' | 'USD';
  receiptId: string;
  /** Pending/closed orders may have no provider transaction; never invent one. */
  transactionId: string | null;
  status: 'pending' | 'paid' | 'closed';
  occurredAt: string;
}

export interface PaymentEvidence {
  source: 'synthetic-merchant-attestation' | 'sandbox-merchant-attestation';
  compactJws: string;
  proofDigest: string;
}

/** Pinned by trusted application configuration, never by model/tool output. */
export interface SyntheticMerchantTrust {
  environment: 'synthetic' | 'sandbox';
  provider: 'synthetic' | 'paypal';
  issuer: string;
  merchantId: string;
  applicationId: string;
  publicKeys: Jose.JWK[];
}

interface Verified<T> {
  readonly claims: Readonly<T>;
  readonly evidence: Readonly<PaymentEvidence>;
}
export type VerifiedPaymentQuote = Verified<PaymentQuote>;
export type VerifiedPaymentResult = Verified<PaymentResult>;
const verifiedQuotes = new WeakSet<object>();
const verifiedResults = new WeakSet<object>();
const importJose = new Function('return import("jose")') as () => Promise<typeof Jose>;

function requireCondition(value: unknown, code: string): asserts value {
  if (!value) throw new Error(`payment_contract:${code}`);
}

function timestamp(value: unknown): number {
  requireCondition(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value), 'invalid_time');
  const ms = Date.parse(value);
  requireCondition(Number.isFinite(ms) && new Date(ms).toISOString() === value, 'invalid_time');
  return ms;
}

const quoteFields = [
  'schemaVersion', 'environment', 'provider', 'merchantId', 'applicationId', 'orderId',
  'buyerSubjectId', 'capabilityId', 'serviceId', 'serviceVersion', 'quantity', 'amountMinor',
  'currency', 'issuedAt', 'expiresAt', 'refundTerms', 'deliveryTerms',
] as const;
const resultFields = [
  'schemaVersion', 'environment', 'provider', 'merchantId', 'applicationId', 'orderId',
  'buyerSubjectId', 'quoteDigest', 'orderKey', 'amountMinor', 'currency', 'receiptId',
  'transactionId', 'status', 'occurredAt',
] as const;

function record(raw: unknown, fields: readonly string[]): Record<string, unknown> {
  requireCondition(raw && typeof raw === 'object' && !Array.isArray(raw), 'invalid_record');
  const value = raw as Record<string, unknown>;
  requireCondition(Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k)), 'invalid_fields');
  for (const key of fields) {
    if (key === 'transactionId' && value[key] === null) {
      continue;
    } else if (key === 'amountMinor' || key === 'quantity') {
      requireCondition(Number.isSafeInteger(value[key]) && Number(value[key]) > 0, 'invalid_amount_or_quantity');
    } else {
      requireCondition(typeof value[key] === 'string' && (value[key] as string).trim() === value[key]
        && (value[key] as string).length > 0 && (value[key] as string).length <= 2048
        && !/[\u0000-\u001f\u007f]/.test(value[key] as string), 'invalid_string');
    }
  }
  requireCondition((value.environment === 'synthetic' && value.provider === 'synthetic' && value.currency === 'CNY')
    || (value.environment === 'sandbox' && value.provider === 'paypal' && value.currency === 'USD'), 'unsupported_payment_environment');
  return value;
}

function parseQuote(raw: unknown): PaymentQuote {
  const q = record(raw, quoteFields);
  requireCondition(q.schemaVersion === 'payment-quote/1', 'invalid_quote_version');
  requireCondition(timestamp(q.expiresAt) > timestamp(q.issuedAt), 'invalid_quote_window');
  return Object.fromEntries(quoteFields.map(k => [k, q[k]])) as unknown as PaymentQuote;
}

function parseResult(raw: unknown): PaymentResult {
  const r = record(raw, resultFields);
  requireCondition(r.schemaVersion === 'payment-result/1', 'invalid_result_version');
  requireCondition(['pending', 'paid', 'closed'].includes(String(r.status)), 'invalid_payment_status');
  requireCondition(r.status !== 'paid' || typeof r.transactionId === 'string', 'paid_without_transaction');
  requireCondition(/^[a-f0-9]{64}$/.test(String(r.quoteDigest)) && /^[a-f0-9]{64}$/.test(String(r.orderKey)), 'invalid_digest');
  timestamp(r.occurredAt);
  return Object.fromEntries(resultFields.map(k => [k, r[k]])) as unknown as PaymentResult;
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function paymentQuoteDigest(quote: PaymentQuote): string {
  return digest(parseQuote(quote));
}

/** Quote versions/prices, tasks and retries MUST NOT generate a new merchant order. */
export function paymentOrderKey(quote: PaymentQuote): string {
  const q = parseQuote(quote);
  return digest([q.environment, q.provider, q.merchantId, q.applicationId, q.buyerSubjectId, q.orderId]);
}

async function verify<T extends PaymentQuote | PaymentResult>(input: {
  compactJws: string;
  trust: SyntheticMerchantTrust;
  subjectId: string;
  now: string;
}, kind: 'quote' | 'result'): Promise<Verified<T>> {
  const { trust } = input;
  const now = timestamp(input.now);
  requireCondition((trust.environment === 'synthetic' && trust.provider === 'synthetic')
    || (trust.environment === 'sandbox' && trust.provider === 'paypal'), 'unsupported_payment_environment');
  requireCondition(typeof input.compactJws === 'string' && input.compactJws.length <= 24_000, 'invalid_proof');
  requireCondition(trust.publicKeys.length > 0 && trust.publicKeys.every(k => k.kty === 'EC'
    && k.crv === 'P-256' && k.kid && !('d' in k) && !('k' in k)
    && (!k.alg || k.alg === 'ES256') && (!k.use || k.use === 'sig')), 'invalid_trust_keys');
  const jose = await importJose();
  const verified = await jose.compactVerify(input.compactJws, jose.createLocalJWKSet({ keys: trust.publicKeys }), { algorithms: ['ES256'] });
  const proofType = trust.environment === 'synthetic' ? 'synthetic' : 'sandbox';
  requireCondition(verified.protectedHeader.typ === `tujimi-${proofType}-payment-${kind}+jws`
    && verified.protectedHeader.kid && !verified.protectedHeader.jku && !verified.protectedHeader.jwk
    && !verified.protectedHeader.x5u, 'invalid_proof_header');
  const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(verified.payload));
  requireCondition(envelope && Object.keys(envelope).length === 2 && envelope.issuer === trust.issuer
    && Object.hasOwn(envelope, 'claims'), 'invalid_issuer');
  const claims = kind === 'quote' ? parseQuote(envelope.claims) : parseResult(envelope.claims);
  requireCondition(claims.environment === trust.environment && claims.provider === trust.provider
    && claims.merchantId === trust.merchantId && claims.applicationId === trust.applicationId
    && claims.buyerSubjectId === input.subjectId, 'wrong_merchant_application_or_subject');
  requireCondition(timestamp('issuedAt' in claims ? claims.issuedAt : claims.occurredAt) <= now, 'future_evidence');
  // Immutable signed facts remain verifiable after quote/consent expiry. New sends check expiry separately.
  const result = Object.freeze({
    claims: Object.freeze(claims) as Readonly<T>,
    evidence: Object.freeze({ source: (trust.environment === 'synthetic'
      ? 'synthetic-merchant-attestation' : 'sandbox-merchant-attestation') as PaymentEvidence['source'],
      compactJws: input.compactJws, proofDigest: digest(input.compactJws) }),
  });
  (kind === 'quote' ? verifiedQuotes : verifiedResults).add(result);
  return result;
}

export async function verifySyntheticPaymentQuote(input: Parameters<typeof verify>[0]): Promise<VerifiedPaymentQuote> {
  requireCondition(input.trust.environment === 'synthetic', 'synthetic_only');
  return verify<PaymentQuote>(input, 'quote');
}

export async function verifySyntheticPaymentResult(input: Parameters<typeof verify>[0]): Promise<VerifiedPaymentResult> {
  requireCondition(input.trust.environment === 'synthetic', 'synthetic_only');
  return verify<PaymentResult>(input, 'result');
}

/** Merchant attestation remains untrusted until provider order/capture query is checked. */
export async function verifySandboxPaymentQuote(input: Parameters<typeof verify>[0]): Promise<VerifiedPaymentQuote> {
  requireCondition(input.trust.environment === 'sandbox' && input.trust.provider === 'paypal', 'sandbox_only');
  return verify<PaymentQuote>(input, 'quote');
}

export async function verifySandboxPaymentResult(input: Parameters<typeof verify>[0]): Promise<VerifiedPaymentResult> {
  requireCondition(input.trust.environment === 'sandbox' && input.trust.provider === 'paypal', 'sandbox_only');
  return verify<PaymentResult>(input, 'result');
}

/** Trusted Owner confirmation handler only. This function is not registered as a model tool. */
export function createPaymentGrant(input: {
  quote: VerifiedPaymentQuote; job: ExecutionJob; subjectId: string; now: string; expiresAt: string;
}): AuthorizationGrant {
  requireCondition(verifiedQuotes.has(input.quote), 'unverified_quote');
  const q = input.quote.claims;
  const now = timestamp(input.now);
  requireCondition(input.subjectId === q.buyerSubjectId && input.job.capabilityId === q.capabilityId, 'wrong_subject_or_capability');
  requireCondition(input.job.status === 'queued' && !input.job.paymentAttempt, 'job_already_started');
  requireCondition(now >= timestamp(q.issuedAt) && now < timestamp(input.expiresAt)
    && timestamp(input.expiresAt) <= timestamp(q.expiresAt), 'invalid_consent_window');
  return {
    id: `payg_${digest([input.job.id, paymentQuoteDigest(q)])}`,
    grantorSubjectId: input.subjectId,
    grantee: { kind: 'capability', capabilityId: q.capabilityId },
    scope: { actions: ['purchase_once'], payment: { mode: 'work', quote: { ...q }, quoteEvidence: { ...input.quote.evidence },
      taskId: input.job.taskId, jobId: input.job.id } },
    origin: { kind: 'owner_direct' }, status: 'granted', grantedAt: input.now, expiresAt: input.expiresAt,
  };
}

function assertBinding(job: ExecutionJob, grant: AuthorizationGrant, quote: VerifiedPaymentQuote, subjectId: string): void {
  requireCondition(verifiedQuotes.has(quote), 'unverified_quote');
  const consent = grant.scope.payment;
  requireCondition(consent?.mode === 'work' && grant.origin.kind === 'owner_direct' && grant.grantee.kind === 'capability'
    && grant.grantee.capabilityId === quote.claims.capabilityId && job.capabilityId === quote.claims.capabilityId
    && grant.grantorSubjectId === subjectId && quote.claims.buyerSubjectId === subjectId
    && consent.jobId === job.id && consent.taskId === job.taskId
    && grant.scope.actions.length === 1 && grant.scope.actions[0] === 'purchase_once'
    && paymentQuoteDigest(consent.quote) === paymentQuoteDigest(quote.claims), 'consent_mismatch');
}

/** Called only from a trusted buyer-confirmation handler, never from model output. */
export function createTalkPaymentGrant(input: {
  quote: VerifiedPaymentQuote; thread: TalkThread; offerExecutionId: string;
  confirmationTurnId: string; subjectId: string; now: string; expiresAt: string;
}): AuthorizationGrant {
  requireCondition(verifiedQuotes.has(input.quote), 'unverified_quote');
  const q = input.quote.claims;
  const now = timestamp(input.now);
  requireCondition(input.subjectId === q.buyerSubjectId && now >= timestamp(q.issuedAt)
    && now < timestamp(input.expiresAt) && timestamp(input.expiresAt) <= timestamp(q.expiresAt), 'invalid_consent_window');
  const offer = input.thread.executions.find(e => e.id === input.offerExecutionId);
  const confirmation = input.thread.turns.find(t => t.id === input.confirmationTurnId);
  const latestUser = [...input.thread.turns].reverse().find(t => t.role === 'user');
  requireCondition(offer?.ok === true && offer.capabilityId === q.capabilityId
    && offer.payment?.quoteEvidence?.compactJws === input.quote.evidence.compactJws
    && offer.payment.quoteEvidence.proofDigest === input.quote.evidence.proofDigest
    && confirmation?.role === 'user' && confirmation.origin === 'owner'
    && latestUser?.id === confirmation.id && timestamp(offer.at) <= timestamp(confirmation.at)
    && timestamp(confirmation.at) <= now, 'talk_offer_or_confirmation_mismatch');
  return {
    id: `payg_${digest([input.thread.threadId, input.confirmationTurnId, paymentQuoteDigest(q)])}`,
    grantorSubjectId: input.subjectId,
    grantee: { kind: 'capability', capabilityId: q.capabilityId },
    scope: { actions: ['purchase_once'], payment: { mode: 'talk', quote: { ...q },
      quoteEvidence: { ...input.quote.evidence }, threadId: input.thread.threadId,
      offerExecutionId: input.offerExecutionId, confirmationTurnId: input.confirmationTurnId } },
    origin: { kind: 'owner_direct' }, status: 'granted', grantedAt: input.now, expiresAt: input.expiresAt,
  };
}

function assertTalkBinding(thread: TalkThread, grant: AuthorizationGrant, quote: VerifiedPaymentQuote, subjectId: string): TalkPaymentAuthorization {
  requireCondition(verifiedQuotes.has(quote), 'unverified_quote');
  const consent = grant.scope.payment;
  requireCondition(consent?.mode === 'talk' && grant.origin.kind === 'owner_direct'
    && grant.grantee.kind === 'capability' && grant.grantee.capabilityId === quote.claims.capabilityId
    && grant.grantorSubjectId === subjectId && quote.claims.buyerSubjectId === subjectId
    && grant.scope.actions.length === 1 && grant.scope.actions[0] === 'purchase_once'
    && consent.threadId === thread.threadId && paymentQuoteDigest(consent.quote) === paymentQuoteDigest(quote.claims)
    && consent.quoteEvidence.compactJws === quote.evidence.compactJws
    && thread.turns.some(t => t.id === consent.confirmationTurnId && t.role === 'user' && t.origin === 'owner')
    && thread.executions.some(e => e.id === consent.offerExecutionId && e.ok && e.capabilityId === quote.claims.capabilityId
      && e.payment?.quoteEvidence?.compactJws === quote.evidence.compactJws), 'consent_mismatch');
  return consent;
}

/** The caller MUST persist and re-read `thread` before contacting the merchant. */
export function prepareTalkPaymentAttempt(input: {
  thread: TalkThread; grant: AuthorizationGrant; quote: VerifiedPaymentQuote; subjectId: string; now: string;
}): { kind: 'persist_before_dispatch' | 'query_original'; thread: TalkThread; attempt: PaymentAttempt } {
  const consent = assertTalkBinding(input.thread, input.grant, input.quote, input.subjectId);
  const now = timestamp(input.now);
  const attempt: PaymentAttempt = { grantId: input.grant.id, quoteDigest: paymentQuoteDigest(input.quote.claims),
    orderKey: paymentOrderKey(input.quote.claims), preparedAt: input.now };
  const existing = input.thread.executions.find(e => e.payment?.attempt?.orderKey === attempt.orderKey);
  if (existing) {
    requireCondition(existing.payment?.attempt?.grantId === attempt.grantId
      && existing.payment.attempt.quoteDigest === attempt.quoteDigest, 'attempt_mismatch');
    return { kind: 'query_original', thread: input.thread, attempt: existing.payment.attempt };
  }
  requireCondition(input.grant.status === 'granted' && !input.grant.revokedAt && input.grant.expiresAt
    && timestamp(input.grant.grantedAt) <= now && now < timestamp(input.grant.expiresAt)
    && timestamp(input.grant.expiresAt) <= timestamp(input.quote.claims.expiresAt), 'consent_inactive');
  const execution: TalkExecution = {
    id: `run_${digest([input.thread.threadId, consent.confirmationTurnId, attempt.orderKey])}`,
    at: input.now, turnId: consent.confirmationTurnId, capabilityId: input.quote.claims.capabilityId,
    instruction: 'purchase_once', ok: false, summary: '购买请求已准备，尚未联系商家。',
    payment: { attempt },
  };
  return { kind: 'persist_before_dispatch', thread: { ...input.thread,
    updatedAt: input.now, executions: [...input.thread.executions, execution] }, attempt };
}

/**
 * Returns a write intent, never permission to call a provider. The future runner must persist
 * it before dispatch under its single-writer boundary and require merchant-side idempotency.
 * Persisted attempts (including failed/cancelled jobs) permit QUERY ONLY, never blind repay.
 */
export function preparePaymentAttempt(input: {
  job: ExecutionJob; grant: AuthorizationGrant; quote: VerifiedPaymentQuote; subjectId: string; now: string;
}): { kind: 'persist_before_dispatch' | 'query_original'; job: ExecutionJob } {
  assertBinding(input.job, input.grant, input.quote, input.subjectId);
  const now = timestamp(input.now);
  const q = input.quote.claims;
  const attempt: PaymentAttempt = { grantId: input.grant.id, quoteDigest: paymentQuoteDigest(q),
    orderKey: paymentOrderKey(q), preparedAt: input.now };
  if (input.job.paymentAttempt) {
    const old = input.job.paymentAttempt;
    requireCondition(old.grantId === attempt.grantId && old.quoteDigest === attempt.quoteDigest
      && old.orderKey === attempt.orderKey && timestamp(old.preparedAt) <= now, 'attempt_mismatch');
    return { kind: 'query_original', job: input.job };
  }
  requireCondition(['queued', 'running'].includes(input.job.status), 'job_not_active');
  requireCondition(input.grant.status === 'granted' && !input.grant.revokedAt && input.grant.expiresAt
    && timestamp(input.grant.grantedAt) <= now && now < timestamp(input.grant.expiresAt)
    && timestamp(input.grant.expiresAt) <= timestamp(q.expiresAt)
    && timestamp(q.issuedAt) <= timestamp(input.grant.grantedAt), 'consent_inactive');
  return { kind: 'persist_before_dispatch', job: { ...input.job, paymentAttempt: attempt } };
}

function assertResultBinding(result: VerifiedPaymentResult, quote: VerifiedPaymentQuote): void {
  requireCondition(verifiedResults.has(result) && verifiedQuotes.has(quote), 'unverified_result');
  const r = result.claims; const q = quote.claims;
  requireCondition(r.quoteDigest === paymentQuoteDigest(q) && r.orderKey === paymentOrderKey(q)
    && r.environment === q.environment && r.provider === q.provider && r.merchantId === q.merchantId
    && r.applicationId === q.applicationId && r.orderId === q.orderId && r.buyerSubjectId === q.buyerSubjectId
    && r.amountMinor === q.amountMinor && r.currency === q.currency
    && timestamp(r.occurredAt) >= timestamp(q.issuedAt), 'result_mismatch');
}

/** Append proof to the existing audit attachment; no job transition, fulfillment or KYC mutation. */
export function attachPaymentEvidence(input: {
  receipt: ActionReceipt; job: ExecutionJob; grant: AuthorizationGrant;
  quote: VerifiedPaymentQuote; result: VerifiedPaymentResult;
}): ActionReceipt {
  assertBinding(input.job, input.grant, input.quote, input.receipt.subjectId);
  assertResultBinding(input.result, input.quote);
  const attempt = input.job.paymentAttempt;
  requireCondition(attempt && attempt.grantId === input.grant.id && attempt.quoteDigest === paymentQuoteDigest(input.quote.claims)
    && attempt.orderKey === paymentOrderKey(input.quote.claims)
    && timestamp(input.result.claims.occurredAt) >= timestamp(attempt.preparedAt), 'missing_or_wrong_attempt');
  requireCondition(input.receipt.jobId === input.job.id && input.receipt.taskId === input.job.taskId
    && input.receipt.grantId === input.grant.id && input.receipt.capabilityId === input.job.capabilityId, 'audit_mismatch');
  const evidence = input.receipt.paymentEvidence ?? [];
  if (evidence.some(e => e.compactJws === input.result.evidence.compactJws)) return input.receipt;
  return { ...input.receipt, paymentEvidence: [...evidence, { ...input.result.evidence }] };
}

/** Read projection from reverified proofs. Payment never implies service delivery or KYC. */
export function projectPaymentResults(quote: VerifiedPaymentQuote, results: readonly VerifiedPaymentResult[]): {
  environment: 'synthetic' | 'sandbox';
  payment: 'unknown' | 'pending' | 'paid' | 'closed' | 'review_required';
  delivery: 'unverified'; identity: 'unchanged';
} {
  requireCondition(verifiedQuotes.has(quote), 'unverified_quote');
  for (const result of results) assertResultBinding(result, quote);
  const byId = new Map<string, string>();
  let conflict = false;
  for (const r of results) {
    const old = byId.get(r.claims.receiptId); const hash = digest(r.claims);
    if (old && old !== hash) conflict = true;
    byId.set(r.claims.receiptId, hash);
  }
  const paid = results.filter(r => r.claims.status === 'paid');
  if (new Set(paid.map(r => r.claims.transactionId)).size > 1) conflict = true;
  const payment = conflict ? 'review_required' : paid.length ? 'paid'
    : results.some(r => r.claims.status === 'closed') ? 'closed'
    : results.length ? 'pending' : 'unknown';
  return { environment: quote.claims.environment, payment, delivery: 'unverified', identity: 'unchanged' };
}

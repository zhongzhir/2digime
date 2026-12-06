'use strict';

// Sandbox-only buyer/merchant handoff. The app has already persisted the
// owner's exact Grant and Talk attempt; the merchant independently checks the
// minimal proof before any PayPal order API can be called.
const assert = require('node:assert/strict');
const path = require('node:path');
const contract = require(path.resolve(__dirname, '../../../dist/authorization/payment-contract.js'));
const fail = code => new Error(`paypal_purchase:${code}`);

async function verifySandboxPurchaseProof({ payload, trust, now = new Date().toISOString(),
  requireCurrent = false, allowRevoked = false }) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).sort().join(',') !== 'attempt,buyerSubjectId,compactJws,grant,proofThread') throw fail('invalid_payload');
  const { grant, attempt, proofThread, buyerSubjectId } = payload;
  if (!proofThread || Object.keys(proofThread).sort().join(',') !== 'executions,schemaVersion,threadId,turns,updatedAt' ||
      proofThread.schemaVersion !== 1 || proofThread.turns?.length !== 2 || proofThread.executions?.length !== 2) throw fail('minimal_proof_required');
  if (typeof buyerSubjectId !== 'string' || buyerSubjectId.length < 3 || buyerSubjectId.length > 128 ||
      !grant || !attempt || grant.scope?.payment?.mode !== 'talk') throw fail('invalid_authorization');
  const quote = await contract.verifySandboxPaymentQuote({ compactJws: payload.compactJws, trust, subjectId: buyerSubjectId, now });
  const q = quote.claims;
  if (q.capabilityId !== 'paypal-sandbox-sample-file' || q.serviceId !== 'sandbox-sample-file' ||
      q.amountMinor !== 100 || q.currency !== 'USD' || q.quantity !== 1 ||
      (requireCurrent && Date.parse(q.expiresAt) <= Date.parse(now))) throw fail('invalid_quote');
  const payment = grant.scope.payment;
  const expectedGrant = contract.createTalkPaymentGrant({ quote, thread: proofThread,
    offerExecutionId: payment.offerExecutionId, confirmationTurnId: payment.confirmationTurnId,
    subjectId: buyerSubjectId, now: grant.grantedAt, expiresAt: grant.expiresAt });
  const comparableGrant = allowRevoked && grant.status === 'revoked'
    ? { ...grant, status: 'granted' } : grant;
  if (comparableGrant !== grant) delete comparableGrant.revokedAt;
  try { assert.deepStrictEqual(comparableGrant, expectedGrant); }
  catch { throw fail('grant_mismatch'); }
  const prepared = contract.prepareTalkPaymentAttempt({ thread: proofThread, grant, quote,
    subjectId: buyerSubjectId, now: attempt.preparedAt });
  if (prepared.kind !== 'query_original') throw fail('durable_attempt_required');
  try { assert.deepStrictEqual(attempt, prepared.attempt); }
  catch { throw fail('attempt_mismatch'); }
  return { quote, grant, attempt, orderKey: attempt.orderKey, buyerSubjectId };
}

module.exports = { verifySandboxPurchaseProof };

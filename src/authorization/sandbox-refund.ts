import { createHash } from 'node:crypto';
import type { PaymentEvidence, SyntheticMerchantTrust } from './payment-contract';
import type * as Jose from 'jose';

const importJose = new Function('return import("jose")') as () => Promise<typeof Jose>;

export interface SandboxRefundRequest {
  orderKey: string;
  captureId: string;
  amountMinor: 100;
  currency: 'USD';
  requestedAt: string;
}

export interface SandboxRefundClaims extends SandboxRefundRequest {
  schemaVersion: 'payment-refund/1';
  environment: 'sandbox';
  provider: 'paypal';
  merchantId: string;
  applicationId: string;
  buyerSubjectId: string;
  refundId: string;
  status: 'refunded';
  occurredAt: string;
}

export async function verifySandboxRefundResult(input: {
  compactJws: string; trust: SyntheticMerchantTrust; subjectId: string;
  request: SandboxRefundRequest; now: string;
}): Promise<{ claims: Readonly<SandboxRefundClaims>; evidence: PaymentEvidence }> {
  const { trust, request } = input;
  if (trust.environment !== 'sandbox' || trust.provider !== 'paypal'
    || !Array.isArray(trust.publicKeys) || trust.publicKeys.length < 1
    || !trust.publicKeys.every(k => k.kty === 'EC' && k.crv === 'P-256' && !('d' in k))
    || typeof input.compactJws !== 'string' || input.compactJws.length > 24_000) {
    throw new Error('payment_refund:invalid_trust_or_proof');
  }
  const jose = await importJose();
  const checked = await jose.compactVerify(input.compactJws,
    jose.createLocalJWKSet({ keys: trust.publicKeys }), { algorithms: ['ES256'] });
  if (checked.protectedHeader.typ !== 'tujimi-sandbox-payment-refund+jws'
    || !checked.protectedHeader.kid || checked.protectedHeader.jku
    || checked.protectedHeader.jwk || checked.protectedHeader.x5u) {
    throw new Error('payment_refund:invalid_header');
  }
  const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(checked.payload));
  const claims = envelope?.claims as SandboxRefundClaims;
  if (envelope?.issuer !== trust.issuer || !claims ||
    claims.schemaVersion !== 'payment-refund/1' || claims.environment !== 'sandbox'
    || claims.provider !== 'paypal' || claims.status !== 'refunded'
    || claims.merchantId !== trust.merchantId || claims.applicationId !== trust.applicationId
    || claims.buyerSubjectId !== input.subjectId || claims.orderKey !== request.orderKey
    || claims.captureId !== request.captureId || claims.amountMinor !== request.amountMinor
    || claims.currency !== request.currency || claims.requestedAt !== request.requestedAt
    || !/^[A-Z0-9]{8,30}$/.test(claims.refundId || '')
    || !Number.isFinite(Date.parse(claims.occurredAt))
    || Date.parse(claims.occurredAt) < Date.parse(request.requestedAt)
    || Date.parse(claims.occurredAt) > Date.parse(input.now)) {
    throw new Error('payment_refund:result_mismatch');
  }
  return { claims: Object.freeze(claims), evidence: Object.freeze({
    source: 'sandbox-merchant-attestation', compactJws: input.compactJws,
    proofDigest: createHash('sha256').update(JSON.stringify(input.compactJws)).digest('hex'),
  }) };
}

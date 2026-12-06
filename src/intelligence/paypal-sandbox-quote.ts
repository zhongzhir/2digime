import type { SyntheticMerchantTrust } from '../authorization/payment-contract';
import { paymentQuoteDigest, verifySandboxPaymentQuote } from '../authorization/payment-contract';
import { verifySandboxPaymentResult } from '../authorization/payment-contract';
import { verifySandboxRefundResult } from '../authorization/sandbox-refund';
import type { ProfessionalAgent, TalkThread, TalkView } from './types';

export interface SandboxQuoteConnection {
  url: string;
  trust: SyntheticMerchantTrust;
  /** Present only for an explicitly enabled, local Sandbox merchant process. */
  purchaseUrl?: string;
  statusUrl?: string;
  refundUrl?: string;
  refundStatusUrl?: string;
}

export function sandboxRefundEndpoints(connection: SandboxQuoteConnection): { refund: URL; status: URL } | null {
  try {
    if (!sandboxPurchaseEndpoints(connection) || !connection.refundUrl || !connection.refundStatusUrl) return null;
    const base = new URL(connection.url);
    const refund = new URL(connection.refundUrl);
    const status = new URL(connection.refundStatusUrl);
    if (refund.origin !== base.origin || status.origin !== base.origin ||
      !/^\/refund\/[a-f0-9]{48}$/.test(refund.pathname) ||
      !/^\/refund-status\/[a-f0-9]{48}$/.test(status.pathname) ||
      [refund, status].some(url => url.username || url.password || url.search || url.hash)) return null;
    return { refund, status };
  } catch { return null; }
}

export function sandboxPurchaseEndpoints(connection: SandboxQuoteConnection): { purchase: URL; status: URL } | null {
  try {
    if (!connection.purchaseUrl || !connection.statusUrl) return null;
    const base = new URL(connection.url);
    const purchase = new URL(connection.purchaseUrl);
    const status = new URL(connection.statusUrl);
    if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1'
      || purchase.origin !== base.origin || status.origin !== base.origin
      || !/^\/purchase\/[a-f0-9]{48}$/.test(purchase.pathname)
      || !/^\/status\/[a-f0-9]{48}$/.test(status.pathname)
      || [base, purchase, status].some(url => url.username || url.password || url.search || url.hash)) return null;
    return { purchase, status };
  } catch { return null; }
}

/** Only a verified execution can become a user-facing quote; model prose is ignored. */
export async function projectSandboxQuoteOffer(
  thread: TalkThread, connection: SandboxQuoteConnection, buyerSubjectId: string, now: string,
): Promise<TalkView['paymentOffer'] | undefined> {
  const latest = [...thread.executions].reverse().find(e => e.capabilityId === 'paypal-sandbox-sample-file');
  const evidence = latest?.ok && latest.payment?.quoteEvidence;
  if (!latest || !evidence || evidence.source !== 'sandbox-merchant-attestation') return undefined;
  try {
    const verified = await verifySandboxPaymentQuote({ compactJws: evidence.compactJws,
      trust: connection.trust, subjectId: buyerSubjectId, now });
    if (verified.evidence.proofDigest !== evidence.proofDigest
      || thread.executions.some(e => e.payment?.attempt?.quoteDigest === paymentQuoteDigest(verified.claims))) return undefined;
    const q = verified.claims;
    if (q.capabilityId !== 'paypal-sandbox-sample-file' || q.serviceId !== 'sandbox-sample-file'
      || q.amountMinor !== 100 || q.currency !== 'USD' || q.quantity !== 1
      || Date.parse(q.expiresAt) <= Date.parse(now)) return undefined;
    return { offerExecutionId: latest.id, merchantId: q.merchantId, service: '测试文件',
      amount: 'USD 1.00', refundTerms: q.refundTerms,
      deliveryTerms: q.deliveryTerms, expiresAt: q.expiresAt,
      canPurchase: !!sandboxPurchaseEndpoints(connection) };
  } catch { return undefined; }
}

/** The pending card is derived from the durable Talk attempt, not a UI flag. */
export async function projectSandboxPaymentAttempt(
  thread: TalkThread, connection: SandboxQuoteConnection, buyerSubjectId: string,
): Promise<TalkView['paymentAttempt'] | undefined> {
  const execution = [...thread.executions].reverse().find(e => e.payment?.attempt);
  const attempt = execution?.payment?.attempt;
  if (!attempt || execution?.payment?.resultEvidence) return undefined;
  for (const offer of [...thread.executions].reverse()) {
    if (!offer.payment?.quoteEvidence) continue;
    try {
      const verified = await verifySandboxPaymentQuote({
        compactJws: offer.payment.quoteEvidence.compactJws, trust: connection.trust,
        subjectId: buyerSubjectId, now: attempt.preparedAt,
      });
      if (paymentQuoteDigest(verified.claims) === attempt.quoteDigest) {
        return { offerExecutionId: offer.id, service: '测试文件', amount: 'USD 1.00',
          canCheck: !!sandboxPurchaseEndpoints(connection) };
      }
    } catch { /* A different or damaged offer cannot authorize this attempt. */ }
  }
  return undefined;
}

export async function projectSandboxRefund(
  thread: TalkThread, connection: SandboxQuoteConnection, buyerSubjectId: string, now: string,
): Promise<TalkView['paymentRefund'] | undefined> {
  const execution = [...thread.executions].reverse().find(e => e.payment?.resultEvidence);
  const payment = execution?.payment;
  if (!execution || !payment?.attempt || !payment.resultEvidence) return undefined;
  try {
    const paid = await verifySandboxPaymentResult({ compactJws: payment.resultEvidence.compactJws,
      trust: connection.trust, subjectId: buyerSubjectId, now });
    if (paid.evidence.proofDigest !== payment.resultEvidence.proofDigest || paid.claims.status !== 'paid'
      || paid.claims.orderKey !== payment.attempt.orderKey) return undefined;
    // Bind the paid attempt to the original signed quote.
    let offerExecutionId: string | undefined;
    for (const candidate of [...thread.executions].reverse()) {
      if (!candidate.payment?.quoteEvidence) continue;
      const checked = await verifySandboxPaymentQuote({ compactJws: candidate.payment.quoteEvidence.compactJws,
        trust: connection.trust, subjectId: buyerSubjectId, now });
      if (paymentQuoteDigest(checked.claims) === payment.attempt.quoteDigest) {
        offerExecutionId = candidate.id; break;
      }
    }
    if (!offerExecutionId) return undefined;
    const request = payment.refundRequest;
    if (payment.refundEvidence) {
      if (!request) return undefined;
      const refunded = await verifySandboxRefundResult({ compactJws: payment.refundEvidence.compactJws,
        trust: connection.trust, subjectId: buyerSubjectId, request, now });
      if (refunded.evidence.proofDigest !== payment.refundEvidence.proofDigest) return undefined;
      return { offerExecutionId, status: 'refunded', canUse: false };
    }
    return { offerExecutionId, status: request ? 'requested' : 'available',
      canUse: !!sandboxRefundEndpoints(connection) };
  } catch { return undefined; }
}

/** Quote-only merchant capability. It cannot create, capture or refund an order. */
export function createSandboxQuoteProfessional(
  connection: SandboxQuoteConnection,
  buyerSubjectId: string,
  fetchImpl: typeof fetch = fetch,
): ProfessionalAgent {
  const url = new URL(connection.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !/^\d+$/.test(url.port)
    || !/^\/quote\/[a-f0-9]{48}$/.test(url.pathname) || url.search || url.hash
    || url.username || url.password || connection.trust.environment !== 'sandbox'
    || connection.trust.provider !== 'paypal' || !connection.trust.merchantId
    || !connection.trust.applicationId || !connection.trust.publicKeys.length) {
    throw new Error('sandbox_quote:invalid_connection');
  }
  return {
    id: 'paypal-sandbox-sample-file', label: '沙箱测试文件报价',
    description: '向已连接测试商家取得一份 USD 1.00 测试文件的签名报价；只报价，不下单或付款。',
    authNeeded: '报价无需付款授权；购买前必须本人逐笔确认。',
    runtimeStatus: 'ready', returnsEvidence: true,
    run: async ({ signal }) => {
      const response = await fetchImpl(url.href, { method: 'POST', redirect: 'manual', signal,
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ buyerSubjectId }) });
      if (response.status !== 200 || !response.body) throw new Error('sandbox_quote:unavailable');
      const chunks: Uint8Array[] = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 32_000) throw new Error('sandbox_quote:oversize');
        chunks.push(chunk);
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { compactJws?: string };
      const verified = await verifySandboxPaymentQuote({ compactJws: String(payload.compactJws || ''),
        trust: connection.trust, subjectId: buyerSubjectId, now: new Date().toISOString() });
      const q = verified.claims;
      if (q.capabilityId !== 'paypal-sandbox-sample-file' || q.serviceId !== 'sandbox-sample-file'
        || q.amountMinor !== 100 || q.currency !== 'USD' || q.quantity !== 1) {
        throw new Error('sandbox_quote:unexpected_service');
      }
      return { ok: true, evidenceOnly: true,
        summary: `测试商家报价：测试文件，USD 1.00（沙箱虚拟资金）。${q.deliveryTerms} ${q.refundTerms} 报价有效至 ${q.expiresAt}。尚未下单；购买需要本人逐笔确认。`,
        paymentQuoteEvidence: verified.evidence,
      };
    },
  };
}

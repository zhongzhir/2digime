'use strict';

// Merchant-side sandbox preflight only. Never import into the desktop payment path.
const { createHash, createPrivateKey, createPublicKey, randomUUID } = require('node:crypto');
const { AlipaySdk } = require('alipay-sdk');
const { Dispatcher, getGlobalDispatcher } = require('urllib');

const SANDBOX_ORIGIN = 'https://openapi-sandbox.dl.alipaydev.com';
const SANDBOX_GATEWAY = `${SANDBOX_ORIGIN}/gateway.do`;
const fields = ['schemaVersion', 'environment', 'appId', 'sellerId', 'gateway',
  'applicationPublicKey', 'alipayPublicKey', 'privateKeyRef', 'notifyUrl', 'returnUrl'];

// The SDK transport follows redirects by default. Recheck every outbound hop, including redirects.
class SandboxReadOnlyDispatcher extends Dispatcher {
  constructor(appId) { super(); this.appId = appId; this.inner = getGlobalDispatcher(); }
  dispatch(options, handler) {
    const url = new URL(options.path, String(options.origin));
    requireValue(url.origin === SANDBOX_ORIGIN && url.pathname === '/gateway.do'
      && !url.username && !url.password && options.method === 'POST'
      && url.searchParams.get('method') === 'alipay.trade.query'
      && url.searchParams.get('app_id') === this.appId, 'outbound_request_rejected');
    return this.inner.dispatch(options, handler);
  }
}

function requireValue(value, code) {
  if (!value) throw new Error(`sandbox_preflight:${code}`);
}
function fingerprint(key) {
  return createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex');
}
function publicKey(pem) {
  requireValue(typeof pem === 'string' && pem.length < 10_000
    && pem.startsWith('-----BEGIN PUBLIC KEY-----') && !pem.includes('PRIVATE'), 'invalid_public_key');
  try {
    const key = createPublicKey(pem);
    requireValue(key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048, 'weak_public_key');
    return key;
  } catch { throw new Error('sandbox_preflight:invalid_public_key'); }
}
function callback(value, allowLoopback) {
  if (value === null) return null;
  requireValue(typeof value === 'string' && value.length < 2048, 'invalid_callback');
  let url;
  try { url = new URL(value); } catch { throw new Error('sandbox_preflight:invalid_callback'); }
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  requireValue(!url.username && !url.password && !url.search && !url.hash
    && (url.protocol === 'https:' || (allowLoopback && local && url.protocol === 'http:'))
    && (allowLoopback || !local), 'invalid_callback');
  return url.href;
}

function validateSandboxConfig(raw) {
  requireValue(raw && typeof raw === 'object' && !Array.isArray(raw)
    && Object.keys(raw).length === fields.length && fields.every(k => Object.hasOwn(raw, k)), 'invalid_config_fields');
  requireValue(raw.schemaVersion === 'alipay-sandbox-config/1' && raw.environment === 'sandbox', 'sandbox_only');
  // Exact comparison rejects production, credentials, query overrides, deceptive suffixes and redirects.
  requireValue(raw.gateway === SANDBOX_GATEWAY, 'sandbox_gateway_required');
  requireValue(typeof raw.appId === 'string' && /^\d{16}$/.test(raw.appId)
    && typeof raw.sellerId === 'string' && /^\d{16}$/.test(raw.sellerId), 'invalid_application_or_seller');
  requireValue(raw.privateKeyRef === `payment.alipay.sandbox.${raw.appId}.privateKey`, 'wrong_secret_reference');
  const appKey = publicKey(raw.applicationPublicKey);
  const providerKey = publicKey(raw.alipayPublicKey);
  requireValue(fingerprint(appKey) !== fingerprint(providerKey), 'provider_key_is_application_key');
  return Object.freeze({ ...raw, notifyUrl: callback(raw.notifyUrl, false), returnUrl: callback(raw.returnUrl, true) });
}

function describeSandboxConfig(config) {
  const c = validateSandboxConfig(config);
  return {
    environment: 'sandbox', appId: c.appId, gateway: c.gateway,
    applicationKeyFingerprint: fingerprint(publicKey(c.applicationPublicKey)),
    providerKeyFingerprint: fingerprint(publicKey(c.alipayPublicKey)),
    callbacks: { notification: c.notifyUrl ? 'configured_not_verified' : 'missing',
      browserReturn: c.returnUrl ? 'configured_not_verified' : 'missing' },
    // Config or query success is not a purchase/merchant-onboarding/financial-KYC result.
    accountOwnership: 'not_verified', paymentReady: false, realName: 'not_verified',
  };
}

async function createSandboxPreflight(raw, secrets) {
  const config = validateSandboxConfig(raw);
  requireValue(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'tls_verification_required');
  requireValue(!process.env.NODE_DEBUG, 'debug_logging_must_be_disabled');
  let privatePem;
  try { privatePem = await secrets.get(config.privateKeyRef); }
  catch { throw new Error('sandbox_preflight:secret_unavailable'); }
  requireValue(privatePem, 'secret_unavailable');
  let key;
  try { key = createPrivateKey(privatePem); }
  catch { throw new Error('sandbox_preflight:invalid_private_key'); }
  requireValue(key.asymmetricKeyType === 'rsa' && key.asymmetricKeyDetails.modulusLength >= 2048, 'weak_private_key');
  requireValue(fingerprint(createPublicKey(key)) === fingerprint(publicKey(config.applicationPublicKey)), 'key_pair_mismatch');
  const sdk = new AlipaySdk({
    appId: config.appId,
    privateKey: key.export({ format: 'pem', type: 'pkcs8' }), keyType: 'PKCS8',
    alipayPublicKey: config.alipayPublicKey, gateway: SANDBOX_GATEWAY, endpoint: SANDBOX_ORIGIN,
    signType: 'RSA2', timeout: 10_000, camelcase: false,
    proxyAgent: new SandboxReadOnlyDispatcher(config.appId),
  });
  Object.freeze(sdk.config);
  // Expose no exec/curl/pay/refund/cashier method; even the probe cannot choose its method or order.
  return Object.freeze({
    summary: Object.freeze(describeSandboxConfig(config)),
    verifyNotificationSignature(body) {
      try {
        if (!body || body.sign_type !== 'RSA2' || body.app_id !== config.appId
          || body.seller_id !== config.sellerId) return false;
        return sdk.checkNotifySignV2(body);
      } catch { return false; }
    },
    async probe() {
      // Fresh, never-created test order. Queries do not create or pay an order.
      const orderId = `B42B_PREFLIGHT_${randomUUID().replaceAll('-', '')}`;
      let result;
      try {
        // page.pay uses v2; keep this read-only probe on its v2 query path. v3 support is a separate gate.
        result = await sdk.exec('alipay.trade.query', { bizContent: { outTradeNo: orderId } }, { validateSign: true });
      } catch {
        // SDK errors can carry raw response, signed URLs and account data. Never expose the original error.
        throw new Error('sandbox_preflight:query_or_signature_failed');
      }
      const code = /^[0-9]{5}$/.test(result.code) ? result.code : 'unknown';
      const subCode = typeof result.sub_code === 'string' && /^[a-z0-9_.-]{1,96}$/i.test(result.sub_code) ? result.sub_code : null;
      return {
        environment: 'sandbox', signedResponseVerified: true, code, subCode,
        expectedMissingOrder: code === '40004' && subCode === 'ACQ.TRADE_NOT_EXIST',
        // A missing order establishes neither seller ownership nor page-pay/refund permissions.
        paymentReady: false, accountOwnership: 'not_verified', realName: 'not_verified',
      };
    },
  });
}

module.exports = { SANDBOX_ORIGIN, SANDBOX_GATEWAY, validateSandboxConfig, describeSandboxConfig, createSandboxPreflight };

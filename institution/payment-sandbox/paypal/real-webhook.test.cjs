'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MerchantOrderJournal } = require('./merchant-order.cjs');
const { acceptCaptureEvent } = require('./real-webhook.cjs');
const { sandboxRequest } = require('./webhook-admin.cjs');

test('real capture webhook correlates to settled original order and is idempotent', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tj-webhook-'));
  try {
    const journal = new MerchantOrderJournal(dir);
    const key = 'a'.repeat(64), orderId = 'ORDER123456789', captureId = 'CAPTURE123456789';
    await journal.writeOnce(key, 'intent', { buyerSubjectId: 'subject' });
    await journal.writeOnce(key, 'created', { paypalOrderId: orderId });
    await journal.writeOnce(key, 'result', { captureId });
    const event = { id: 'WH-EVENT123', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: {
      id: captureId, status: 'COMPLETED', amount: { currency_code: 'USD', value: '1.00' },
      payee: { merchant_id: 'MERCHANT12345' }, supplementary_data: { related_ids: { order_id: orderId } } } };
    const args = { raw: Buffer.from(JSON.stringify(event)), headers: {}, webhookId: 'WEBHOOK12345',
      config: { merchantId: 'MERCHANT12345' }, secret: 'unused', journal,
      verify: async () => ({ transmissionId: 'transmission', bodySha256: 'digest' }),
      service: { inspect: async () => ({ status: 'paid', captureId }) } };
    assert.equal((await acceptCaptureEvent(args)).duplicate, false);
    assert.equal((await acceptCaptureEvent(args)).duplicate, true);
    await assert.rejects(acceptCaptureEvent({ ...args, raw: Buffer.from(JSON.stringify({ ...event,
      resource: { ...event.resource, id: 'WRONG123456789' } })) }), /unsettled_order/);
    await assert.rejects(acceptCaptureEvent({ ...args, service: { inspect: async () => ({ status: 'unknown' }) } }), /provider_mismatch/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Sandbox Webhooks API rejects Live and redirects', async () => {
  await assert.rejects(sandboxRequest('https://api-m.paypal.com/v1/notifications/webhooks', { token: 't' }), /route_rejected/);
  await assert.rejects(sandboxRequest('/v1/notifications/webhooks', { token: 't', fetchImpl: async () => ({ status: 302 }) }), /redirect_rejected/);
});

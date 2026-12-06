import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool, PoolClient } from 'pg';
import type { RelayStore, RelayStoredEnvelope } from './server';
import type { ConsumerAccessTokenVerifier } from './tujimi-identity-registry-auth';
import type { TujimiReceiptSigner } from './tujimi-identity-registry-postgres';
import type { TujimiIdentityRegistryHttpGateway } from './tujimi-identity-registry-http';
import { CONTACT_API, CONTACT_TTL_MS, contactRequestBytes, contactWireBytes, publicEndpoint, sameEndpoint,
  validContactId, validPrivateWireSender, type ContactBinding, type ContactWire } from '../subject-comm/contact-protocol';
import { verifyDetachedEd25519 } from '../subject-comm/crypto-identity';
import { validateTujimiId } from '../identity/tujimi-id-receipt';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tujimi_contact_endpoints (
 account_id text PRIMARY KEY REFERENCES tujimi_accounts(account_id),
 endpoint_id text UNIQUE NOT NULL, subject_id text NOT NULL,
 binding_version bigint NOT NULL, endpoint_json jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS tujimi_contact_nonces (
 endpoint_id text NOT NULL, nonce text NOT NULL, used_at timestamptz NOT NULL,
 route text NOT NULL, PRIMARY KEY(endpoint_id, nonce)
);
CREATE INDEX IF NOT EXISTS tujimi_contact_nonces_time ON tujimi_contact_nonces(used_at);
`;
const DIRECTORY = `SELECT e.*, a.current_handle FROM tujimi_contact_endpoints e
 JOIN tujimi_accounts a ON a.account_id=e.account_id
 JOIN tujimi_subject_bindings s ON s.account_id=a.account_id AND s.status='active'
 WHERE a.status='active' AND a.binding_version=e.binding_version AND s.subject_id=e.subject_id`;
class ContactError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
function fail(status: number, code: string): never { throw new ContactError(status, code); }
const header = (req: IncomingMessage, name: string): string => typeof req.headers[name] === 'string' ? req.headers[name] as string : '';
function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function bodyText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {
    const b = Buffer.from(chunk); size += b.length;
    if (size > 16_384) fail(413, 'too_large');
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function binding(row: any): ContactBinding {
  return { handle: row.current_handle, endpoint: publicEndpoint(row.endpoint_json), bindingVersion: Number(row.binding_version) };
}

/** Reachability only: account / handle ownership remains in the identity registry. */
export async function createTujimiContactGateway(options: {
  pool: Pool; signer: TujimiReceiptSigner; accessTokens: ConsumerAccessTokenVerifier; store: RelayStore; relayUrl: string;
}): Promise<TujimiIdentityRegistryHttpGateway> {
  const relay = new URL(options.relayUrl);
  if (relay.username || relay.password || relay.search || relay.hash || relay.pathname !== '/' ||
    (relay.protocol !== 'https:' && !(relay.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(relay.hostname)))) {
    throw new Error('联系人服务地址必须为 HTTPS 或本机回环地址');
  }
  await options.pool.query(SCHEMA);
  async function find(db: PoolClient, column: 'endpoint_id' | 'current_handle', value: string) {
    const rows = await db.query(`${DIRECTORY} AND ${column === 'endpoint_id' ? 'e' : 'a'}.${column}=$1 FOR SHARE OF a,e,s`, [value]);
    return rows.rows[0];
  }
  async function proof(db: PoolClient, req: IncomingMessage, url: URL, body: string, endpoint: ContactBinding['endpoint']) {
    const time = header(req, 'x-tujimi-time'), nonce = header(req, 'x-tujimi-nonce');
    if (header(req, 'x-tujimi-endpoint') !== endpoint.endpointId || !/^\d{13}$/.test(time) ||
      Math.abs(Date.now() - Number(time)) > 120_000 || !validContactId(nonce) ||
      !verifyDetachedEd25519(endpoint.signPublicKey,
        contactRequestBytes(req.method || '', url.pathname + url.search, body, time, nonce), header(req, 'x-tujimi-signature'))) {
      fail(401, 'invalid_proof');
    }
    // Serialize each actor's quota/replay check, including across service processes.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [endpoint.endpointId]);
    await db.query("DELETE FROM tujimi_contact_nonces WHERE used_at < now() - interval '1 hour'");
    const count = await db.query(`SELECT count(*)::int AS n FROM tujimi_contact_nonces
      WHERE endpoint_id=$1 AND route=$2 AND used_at > now() - interval '1 minute'`, [endpoint.endpointId, url.pathname]);
    if (count.rows[0].n >= 60) fail(429, 'rate_limited');
    const used = await db.query(`INSERT INTO tujimi_contact_nonces VALUES ($1,$2,now(),$3)
      ON CONFLICT DO NOTHING RETURNING nonce`, [endpoint.endpointId, nonce, url.pathname]);
    if (!used.rowCount) fail(409, 'replayed_request');
  }
  return { async handle(req, res, url) {
    if (!url.pathname.startsWith(CONTACT_API + '/')) return false;
    let db: PoolClient | undefined;
    try {
      const body = await bodyText(req);
      let data: any;
      try { data = body ? JSON.parse(body) : {}; } catch { fail(400, 'invalid_request'); }
      db = await options.pool.connect(); await db.query('BEGIN');
      const now = new Date().toISOString();
      let result: unknown;
      if (url.pathname === `${CONTACT_API}/endpoints` && req.method === 'POST') {
        let auth;
        try { auth = await options.accessTokens.verify(header(req, 'authorization').replace(/^Bearer /, ''), now); }
        catch { fail(401, 'login_required'); }
        let endpoint;
        try { endpoint = publicEndpoint(data.endpoint); } catch { fail(400, 'invalid_endpoint'); }
        if (endpoint.relayUrl !== relay.origin) fail(400, 'wrong_relay');
        const account = (await db.query(`SELECT a.*, s.subject_id FROM tujimi_accounts a
          JOIN tujimi_auth_bindings b ON a.account_id=b.account_id AND b.revoked_at IS NULL
          JOIN tujimi_subject_bindings s ON s.account_id=a.account_id AND s.status='active'
          WHERE b.issuer=$1 AND b.subject=$2 FOR UPDATE OF a`, [auth.issuer, auth.subject])).rows[0];
        if (!account || account.status !== 'active' || account.subject_id !== endpoint.subjectId) fail(403, 'binding_inactive');
        await proof(db, req, url, body, endpoint);
        const old = (await db.query('SELECT * FROM tujimi_contact_endpoints WHERE account_id=$1', [account.account_id])).rows[0];
        if (old && old.binding_version === account.binding_version && !sameEndpoint(publicEndpoint(old.endpoint_json), endpoint)) {
          fail(409, 'endpoint_changed');
        }
        await db.query(`INSERT INTO tujimi_contact_endpoints VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(account_id) DO UPDATE SET endpoint_id=$2,subject_id=$3,binding_version=$4,endpoint_json=$5`,
          [account.account_id, endpoint.endpointId, endpoint.subjectId, account.binding_version, endpoint]);
        result = { binding: await options.signer.signEndpoint({ handle: account.current_handle, endpoint, bindingVersion: Number(account.binding_version) }, now) };
      } else {
        const actor = await find(db, 'endpoint_id', header(req, 'x-tujimi-endpoint'));
        if (!actor) fail(401, 'login_required');
        const self = binding(actor);
        await proof(db, req, url, body, self.endpoint);
        if (url.pathname === `${CONTACT_API}/directory` && req.method === 'GET') {
          let value = url.searchParams.get('handle') || '', column: 'endpoint_id' | 'current_handle' = 'current_handle';
          if (url.searchParams.has('endpoint')) { column = 'endpoint_id'; value = url.searchParams.get('endpoint') || ''; }
          else { try { value = validateTujimiId(value); } catch { fail(400, 'invalid_handle'); } }
          const target = await find(db, column, value);
          if (!target) fail(404, 'contact_not_found');
          result = { binding: await options.signer.signEndpoint(binding(target), now) };
        } else if (url.pathname === `${CONTACT_API}/mail` && req.method === 'POST') {
          const w = data as ContactWire;
          if (!w || w.version !== 1 || w.purpose !== 'contact' || !validContactId(w.envelopeId) ||
            (w.envelopeId.startsWith('dm_') && !validPrivateWireSender(w.envelopeId, self.endpoint.endpointId)) ||
            w.fromEndpointId !== self.endpoint.endpointId || w.keyId !== self.endpoint.keyId ||
            !Number.isFinite(Date.parse(w.createdAt)) || Date.parse(w.createdAt) > Date.now() + 30_000 ||
            !w.expiresAt || !Number.isFinite(Date.parse(w.expiresAt)) || Date.parse(w.expiresAt) <= Date.now() ||
            Date.parse(w.expiresAt) - Date.parse(w.createdAt) > CONTACT_TTL_MS || !w.sealed ||
            ['ephPublicSpkiB64','ivB64','tagB64','ciphertextB64'].some(k => typeof (w.sealed as any)[k] !== 'string') ||
            !verifyDetachedEd25519(self.endpoint.signPublicKey, contactWireBytes(w), w.signatureB64)) fail(400, 'invalid_envelope');
          const target = await find(db, 'endpoint_id', w.toEndpointId);
          if (!target || target.account_id === actor.account_id) fail(404, 'contact_not_found');
          await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 2))', [w.toEndpointId]);
          const pending = await options.store.listForRecipient(w.toEndpointId);
          if (!pending.some(i => i.envelopeId === w.envelopeId) &&
            pending.filter(i => i.purpose === 'contact' && i.expiresAt! > now).length >= 200) fail(429, 'mailbox_full');
          const clean: RelayStoredEnvelope = { version: 1, purpose: 'contact', envelopeId: w.envelopeId,
            fromEndpointId: w.fromEndpointId, toEndpointId: w.toEndpointId, keyId: w.keyId,
            createdAt: w.createdAt, expiresAt: w.expiresAt, sealed: {
              ephPublicSpkiB64: w.sealed.ephPublicSpkiB64, ivB64: w.sealed.ivB64,
              tagB64: w.sealed.tagB64, ciphertextB64: w.sealed.ciphertextB64 },
            signatureB64: w.signatureB64, storedAt: now };
          const put = await options.store.putIfAbsent(clean);
          if (!put.inserted) {
            const old = (await options.store.listForRecipient(w.toEndpointId, { includeAcked: true })).find(i => i.envelopeId === w.envelopeId);
            if (!old || old.purpose !== 'contact' || old.signatureB64 !== w.signatureB64 ||
              !contactWireBytes(old as ContactWire).equals(contactWireBytes(w))) fail(409, 'envelope_conflict');
          }
          result = { ok: true };
        } else if (url.pathname === `${CONTACT_API}/mail` && req.method === 'GET') {
          const items = [];
          for (const w of await options.store.listForRecipient(self.endpoint.endpointId)) {
            if (w.purpose !== 'contact' || !w.expiresAt || w.expiresAt <= now) continue;
            const sender = await find(db, 'endpoint_id', w.fromEndpointId);
            if (!sender || sender.endpoint_json.keyId !== w.keyId) continue;
            items.push({ wire: w, binding: await options.signer.signEndpoint(binding(sender), now) });
            if (items.length >= 50) break;
          }
          result = { items };
        } else if (req.method === 'POST' && url.pathname.startsWith(`${CONTACT_API}/mail/`) && url.pathname.endsWith('/ack')) {
          const id = url.pathname.slice(`${CONTACT_API}/mail/`.length, -4);
          if (!validContactId(id)) fail(400, 'invalid_request');
          result = await options.store.ack(self.endpoint.endpointId, id);
        } else fail(404, 'not_found');
      }
      await db.query('COMMIT'); json(res, 200, result);
    } catch (error) {
      await db?.query('ROLLBACK').catch(() => undefined);
      json(res, error instanceof ContactError ? error.status : 503,
        { error: error instanceof ContactError ? error.code : 'contacts_unavailable' });
    } finally { db?.release(); }
    return true;
  } };
}

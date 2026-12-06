import { createHash } from 'node:crypto';
import type * as Jose from 'jose';
import { parseInvite, INVITE_KIND } from './invite';
import type { SubjectEndpointPublic } from './endpoint';
import type { RelayWireEnvelope } from './relay-wire';
import { canonicalRelaySignBytes, sealedCanonicalJson } from './crypto-identity';
import { validateTujimiId } from '../identity/tujimi-id-receipt';

export const CONTACT_BINDING_TYPE = 'tujimi.endpoint-binding.v1';
export const CONTACT_API = '/v1/contacts';
export const CONTACT_TTL_MS = 7 * 24 * 60 * 60_000;
export interface ContactBinding {
  handle: string;
  endpoint: SubjectEndpointPublic;
  bindingVersion: number;
}
export interface ContactMessage {
  kind: 'request' | 'accept' | 'reject';
  requestId: string;
  createdAt: string;
}
export type PrivateMessage = {
  kind: 'message'; messageId: string; connectionId: string; createdAt: string; text: string;
} | { kind: 'delivery'; messageId: string; connectionId: string; createdAt: string };
export const MAX_PRIVATE_MESSAGE_BYTES = 8_000;
export function privateWireId(kind: 'message' | 'delivery', messageId: string, senderEndpoint: string): string {
  const sender = createHash('sha256').update(senderEndpoint).digest('hex').slice(0, 16);
  return `${messageId}${kind === 'delivery' ? '_receipt' : ''}_${sender}`;
}
export function validPrivateWireSender(id: string, senderEndpoint: string): boolean {
  return /^dm_[a-zA-Z0-9_-]{16,80}_[a-f0-9]{16}$/.test(id) &&
    id.endsWith(`_${createHash('sha256').update(senderEndpoint).digest('hex').slice(0,16)}`);
}
export function validPrivateText(text: unknown): text is string {
  return typeof text === 'string' && Boolean(text.trim()) && text.length <= 2_000 && Buffer.byteLength(text, 'utf8') <= MAX_PRIVATE_MESSAGE_BYTES;
}
export function parseContactPayload(value: unknown, wire: ContactWire): ContactMessage | PrivateMessage {
  if (!value || typeof value !== 'object') throw new Error('invalid');
  const m = value as Record<string, unknown>;
  if (m.createdAt !== wire.createdAt || typeof m.createdAt !== 'string' || !Number.isFinite(Date.parse(m.createdAt)) ||
    Date.parse(m.createdAt) > Date.now() + 30_000 || Date.parse(m.createdAt) + CONTACT_TTL_MS <= Date.now()) throw new Error('invalid');
  if (m.kind === 'message' || m.kind === 'delivery') {
    if (typeof m.messageId !== 'string' || !/^dm_[a-zA-Z0-9_-]{16,80}$/.test(m.messageId) ||
      !validContactId(m.connectionId) || (m.kind === 'message' && !validPrivateText(m.text)) ||
      wire.envelopeId !== privateWireId(m.kind, m.messageId, wire.fromEndpointId)) throw new Error('invalid');
    return m as unknown as PrivateMessage;
  }
  if (!['request', 'accept', 'reject'].includes(String(m.kind)) || !validContactId(m.requestId) ||
    wire.envelopeId !== (m.kind === 'request' ? m.requestId : `${m.requestId}_reply`)) throw new Error('invalid');
  return m as unknown as ContactMessage;
}
export type ContactWire = RelayWireEnvelope & { purpose: 'contact' };
export const validContactId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(value);

export function contactRequestBytes(method: string, path: string, body: string, time: string, nonce: string): Buffer {
  return Buffer.from(JSON.stringify(['tujimi-contact-http-v1', method, path,
    createHash('sha256').update(body).digest('hex'), time, nonce]));
}
export function contactWireBytes(wire: RelayWireEnvelope): Buffer {
  return Buffer.concat([Buffer.from('tujimi-contact-v1\n'), canonicalRelaySignBytes({
    envelopeId: wire.envelopeId, fromEndpointId: wire.fromEndpointId, toEndpointId: wire.toEndpointId,
    keyId: wire.keyId, createdAt: wire.createdAt, expiresAt: wire.expiresAt || '', sealedJson: sealedCanonicalJson(wire.sealed),
  })]);
}
export function publicEndpoint(value: unknown): SubjectEndpointPublic {
  return parseInvite({ kind: INVITE_KIND, endpoint: value }).endpoint;
}
export function sameEndpoint(a: SubjectEndpointPublic, b: SubjectEndpointPublic): boolean {
  return a.subjectId === b.subjectId && a.endpointId === b.endpointId && a.keyId === b.keyId &&
    a.signPublicKey === b.signPublicKey && a.encPublicKey === b.encPublicKey && a.relayUrl === b.relayUrl;
}

const dynamicImport = new Function('specifier', 'return import(specifier)') as (s: string) => Promise<typeof Jose>;
export async function verifyContactBinding(token: string, trust: {
  trustedReceiptPublicKeys: Jose.JWK[]; expectedReceiptIssuer: string; expectedReceiptAudience: string;
}, now = Date.now()): Promise<ContactBinding> {
  if (typeof token !== 'string' || token.length > 12_000 || !trust.trustedReceiptPublicKeys.length ||
    trust.trustedReceiptPublicKeys.some(k => k.kty === 'oct' || 'd' in k || 'k' in k || !k.kid)) throw new Error('无法核对联系人身份');
  const jose = await dynamicImport('jose');
  const { payload, protectedHeader } = await jose.jwtVerify(token, jose.createLocalJWKSet({ keys: trust.trustedReceiptPublicKeys }), {
    issuer: trust.expectedReceiptIssuer, audience: trust.expectedReceiptAudience, algorithms: ['ES256', 'EdDSA'],
    currentDate: new Date(now), requiredClaims: ['iat', 'exp', 'iss', 'aud', 'jti'],
  });
  if (protectedHeader.typ !== CONTACT_BINDING_TYPE || !protectedHeader.kid || typeof payload.iat !== 'number' ||
    payload.iat * 1000 > now + 30_000 || typeof payload.exp !== 'number' || payload.exp - payload.iat > 300 ||
    typeof payload.handle !== 'string' || validateTujimiId(payload.handle) !== payload.handle ||
    !Number.isSafeInteger(payload.binding_version) || Number(payload.binding_version) < 1) throw new Error('无法核对联系人身份');
  return { handle: payload.handle, endpoint: publicEndpoint(payload.endpoint), bindingVersion: Number(payload.binding_version) };
}

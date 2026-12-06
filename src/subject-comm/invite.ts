/**
 * 最小 pairing invite — 无公开目录；交换 subject / endpoint / 公钥 / relay。
 */
import {
  SUBJECT_ENDPOINT_PROTOCOL,
  type SubjectEndpointPublic,
} from './endpoint';
import type { CommIdentityStore } from './identity-store';
import { createHash } from 'node:crypto';
import { loadEncPublic, loadSignPublic } from './crypto-identity';

export const INVITE_KIND = 'digitalme.subject_invite.v1' as const;

export interface SubjectInvite {
  kind: typeof INVITE_KIND;
  createdAt: string;
  endpoint: SubjectEndpointPublic;
}

export function createInvite(endpoint: SubjectEndpointPublic, createdAt: string): SubjectInvite {
  return {
    kind: INVITE_KIND,
    createdAt,
    endpoint: {
      ...endpoint,
      protocolVersion: SUBJECT_ENDPOINT_PROTOCOL,
      relayUrl: endpoint.relayUrl.replace(/\/+$/, ''),
    },
  };
}

export function parseInvite(raw: unknown): SubjectInvite {
  if (!raw || typeof raw !== 'object') throw new Error('邀请无效');
  const o = raw as Record<string, unknown>;
  if (o.kind !== INVITE_KIND) throw new Error('邀请格式不受支持');
  const ep = o.endpoint as SubjectEndpointPublic | undefined;
  if (!ep || !ep.subjectId || !ep.endpointId || !ep.relayUrl) {
    throw new Error('邀请缺少端点信息');
  }
  if (!ep.signPublicKey || !ep.encPublicKey || !ep.keyId) {
    throw new Error('邀请缺少公钥');
  }
  for (const value of [ep.subjectId, ep.endpointId, ep.keyId]) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_:.\-]{1,200}$/.test(value) ||
      ['__proto__', 'constructor', 'prototype'].includes(value)) throw new Error('邀请中的标识无效');
  }
  if (ep.protocolVersion !== SUBJECT_ENDPOINT_PROTOCOL) throw new Error('邀请版本不受支持');
  if (typeof ep.displayName !== 'string' || !ep.displayName.trim() || ep.displayName.length > 80) {
    throw new Error('邀请中的昵称无效');
  }
  if (typeof ep.relayUrl !== 'string' || ep.relayUrl.length > 2048) throw new Error('邀请中的服务地址无效');
  let relay: URL;
  try { relay = new URL(ep.relayUrl); } catch { throw new Error('邀请中的服务地址无效'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(relay.hostname);
  if ((relay.protocol !== 'https:' && !(local && relay.protocol === 'http:')) || relay.username ||
    relay.password || relay.search || relay.hash) throw new Error('邀请中的服务地址不安全');
  try {
    if (typeof ep.signPublicKey !== 'string' || ep.signPublicKey.length > 256 ||
      typeof ep.encPublicKey !== 'string' || ep.encPublicKey.length > 256 ||
      loadSignPublic(ep.signPublicKey).asymmetricKeyType !== 'ed25519' ||
      loadEncPublic(ep.encPublicKey).asymmetricKeyType !== 'x25519') throw new Error();
  } catch { throw new Error('邀请中的安全码无效'); }
  return {
    kind: INVITE_KIND,
    createdAt: String(o.createdAt || ''),
    endpoint: {
      protocolVersion: SUBJECT_ENDPOINT_PROTOCOL,
      subjectId: ep.subjectId,
      endpointId: ep.endpointId,
      displayName: ep.displayName || ep.subjectId,
      relayUrl: relay.href.replace(/\/+$/, ''),
      signPublicKey: ep.signPublicKey,
      encPublicKey: ep.encPublicKey,
      keyId: ep.keyId,
    },
  };
}

/** 手动交换邀请的安全码，只标识公钥，不冒充实名或号码认证。 */
export function inviteFingerprint(endpoint: SubjectEndpointPublic): string {
  return createHash('sha256').update(`${endpoint.signPublicKey}\n${endpoint.encPublicKey}`)
    .digest('hex').match(/.{8}/g)!.join(' ');
}

export async function acceptInvite(
  store: CommIdentityStore,
  inviteRaw: unknown,
): Promise<{ peer: SubjectEndpointPublic; replyInvite: SubjectInvite }> {
  const invite = parseInvite(inviteRaw);
  const self = await store.getLocalProfile();
  if (!self) throw new Error('请先完成本机端点与 Relay 连接');
  if (self.relayUrl.replace(/\/+$/, '') !== invite.endpoint.relayUrl) {
    // 允许同 host 不同写法已规范化；仍要求同一 Relay
    throw new Error('双方需使用同一 Relay 地址');
  }
  const peer = await store.putPeer(invite.endpoint);
  const replyInvite = createInvite(self, new Date().toISOString());
  return { peer, replyInvite };
}

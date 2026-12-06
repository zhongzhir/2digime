import type { SubjectIdentity } from '../subject-core/subject-package';
import {
  isVerifiedTujimiIdReceipt,
  type TujimiIdStatus,
  type VerifiedTujimiIdReceipt,
} from './tujimi-id-receipt';

export const IDENTITY_LAYERS_SCHEMA_VERSION = 1 as const;

export type PrivateContactState = 'not_provided' | 'provided_unverified';

export type TujimiIdLayer =
  | {
      status: 'not_opened';
      authority: 'tujimi_identity_service';
      visibility: 'public';
      uniqueness: 'service_enforced';
      searchable: false;
    }
  | {
      status: TujimiIdStatus;
      value: string;
      authority: 'tujimi_identity_service';
      visibility: 'public';
      uniqueness: 'service_enforced';
      searchable: boolean;
      receipt: {
        issuer: string;
        bindingVersion: number;
        verifiedAt: string;
        expiresAt: string;
      };
    }
  | {
      status: 'last_verified';
      lastStatus: TujimiIdStatus;
      value: string;
      authority: 'tujimi_identity_service';
      visibility: 'public';
      uniqueness: 'service_enforced';
      searchable: false;
      receipt: {
        issuer: string;
        bindingVersion: number;
        verifiedAt: string;
        expiresAt: string;
      };
    };

export interface IdentityLayers {
  schemaVersion: typeof IDENTITY_LAYERS_SCHEMA_VERSION;
  subjectId: {
    value: string;
    authority: 'subject_package';
    stability: 'package_lifetime';
    discoverability: 'protocol_only';
  };
  name: {
    value: string;
    authority: 'owner';
    visibility: 'public';
    uniqueness: 'not_required';
    editable: true;
  };
  tujimiId: TujimiIdLayer;
  contacts: {
    visibility: 'private';
    purpose: 'recovery_and_notification';
    email: {
      state: PrivateContactState;
      hint?: string;
    };
    phone: {
      state: PrivateContactState;
      hint?: string;
    };
  };
  realName: {
    status: 'not_verified';
    authority: 'trusted_identity_provider';
    visibility: 'private';
    independentFromNameAndTujimiId: true;
  };
  /** 旧版本本机 username 只为迁移兼容；不得投影为兔机米号。 */
  legacy: {
    localUsername?: string;
  };
}

function maskEmail(value: string): string {
  const [local = '', domain = ''] = value.trim().split('@');
  if (!local || !domain) return '';
  return `${local.slice(0, 1)}***@${domain}`;
}

function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (!digits) return '';
  return `***${digits.slice(-4)}`;
}

function contact(stateValue: string | undefined, kind: 'email' | 'phone') {
  const value = String(stateValue || '').trim();
  if (!value) return { state: 'not_provided' as const };
  const hint = kind === 'email' ? maskEmail(value) : maskPhone(value);
  return {
    state: 'provided_unverified' as const,
    ...(hint ? { hint } : {}),
  };
}

/**
 * B3.1 身份分层只投影现有权威，不创建第二个 Identity Store。
 * 本机 username、电话或邮箱都不能让兔机米号/实名状态变成已开通或已验证。
 */
export function projectIdentityLayers(input: {
  subjectId: string;
  identity: SubjectIdentity;
  /** 只能传入 verifyTujimiIdReceipt 返回的已核验回执。 */
  tujimiIdReceipt?: VerifiedTujimiIdReceipt;
  /** 传回执时必填，用于把过期缓存降级为 last_verified。 */
  now?: string;
}): IdentityLayers {
  let tujimiId: TujimiIdLayer = {
    status: 'not_opened',
    authority: 'tujimi_identity_service',
    visibility: 'public',
    uniqueness: 'service_enforced',
    searchable: false,
  };
  if (input.tujimiIdReceipt) {
    if (!isVerifiedTujimiIdReceipt(input.tujimiIdReceipt)) {
      throw new Error('兔机米号状态必须来自已核验的服务签名回执');
    }
    if (input.tujimiIdReceipt.subjectId !== input.subjectId) {
      throw new Error('兔机米号回执不属于当前 Subject');
    }
    if (!input.now || !Number.isFinite(Date.parse(input.now))) {
      throw new Error('投影兔机米号回执必须提供有效当前时间');
    }
    const receipt = {
      issuer: input.tujimiIdReceipt.issuer,
      bindingVersion: input.tujimiIdReceipt.bindingVersion,
      verifiedAt: input.tujimiIdReceipt.verifiedAt,
      expiresAt: input.tujimiIdReceipt.expiresAt,
    };
    tujimiId = input.tujimiIdReceipt.isCurrentAt(input.now)
      ? {
          status: input.tujimiIdReceipt.status,
          value: input.tujimiIdReceipt.handle,
          authority: 'tujimi_identity_service',
          visibility: 'public',
          uniqueness: 'service_enforced',
          searchable: input.tujimiIdReceipt.status === 'active',
          receipt,
        }
      : {
          status: 'last_verified',
          lastStatus: input.tujimiIdReceipt.status,
          value: input.tujimiIdReceipt.handle,
          authority: 'tujimi_identity_service',
          visibility: 'public',
          uniqueness: 'service_enforced',
          searchable: false,
          receipt,
        };
  }
  return {
    schemaVersion: IDENTITY_LAYERS_SCHEMA_VERSION,
    subjectId: {
      value: input.subjectId,
      authority: 'subject_package',
      stability: 'package_lifetime',
      discoverability: 'protocol_only',
    },
    name: {
      value: input.identity.displayName,
      authority: 'owner',
      visibility: 'public',
      uniqueness: 'not_required',
      editable: true,
    },
    tujimiId,
    contacts: {
      visibility: 'private',
      purpose: 'recovery_and_notification',
      email: contact(input.identity.email, 'email'),
      phone: contact(input.identity.phone, 'phone'),
    },
    realName: {
      status: 'not_verified',
      authority: 'trusted_identity_provider',
      visibility: 'private',
      independentFromNameAndTujimiId: true,
    },
    legacy: {
      ...(input.identity.username ? { localUsername: input.identity.username } : {}),
    },
  };
}

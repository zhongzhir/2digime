import type * as Jose from 'jose';

export const TUJIMI_ID_RECEIPT_TYPE = 'tujimi-id-receipt+jwt' as const;
export const TUJIMI_ID_RECEIPT_MAX_TTL_SECONDS = 15 * 60;
export const TUJIMI_ID_RECEIPT_ALGORITHMS = ['ES256', 'EdDSA'] as const;

export type TujimiIdStatus = 'active' | 'frozen';
export type TujimiIdOperation =
  | 'claim'
  | 'rename'
  | 'freeze'
  | 'recover'
  | 'rebind';

export type TujimiIdReceiptOperation = TujimiIdOperation | 'refresh';

type JoseModule = typeof Jose;
const verifiedReceiptConstructionToken = Symbol('verified-tujimi-id-receipt');
const verifiedReceiptInstances = new WeakSet<object>();
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<JoseModule>;

export function normalizeTujimiId(value: string): string {
  return String(value || '').normalize('NFKC').trim().toLowerCase();
}

export function validateTujimiId(value: string): string {
  const normalized = normalizeTujimiId(value);
  if (!/^[a-z][a-z0-9_-]{3,19}$/.test(normalized)) {
    throw new Error('兔机米号须为 4–20 位，以小写字母开头，且只含小写字母、数字、_ 或 -');
  }
  return normalized;
}

export class VerifiedTujimiIdReceipt {
  private readonly receiptBrand = true;

  private constructor(
    readonly issuer: string,
    readonly audience: string,
    readonly receiptId: string,
    readonly accountId: string,
    readonly handle: string,
    readonly status: TujimiIdStatus,
    readonly subjectId: string,
    readonly bindingVersion: number,
    readonly operation: TujimiIdReceiptOperation,
    readonly issuedAt: string,
    readonly expiresAt: string,
    readonly verifiedAt: string,
    readonly keyId: string,
    readonly algorithm: (typeof TUJIMI_ID_RECEIPT_ALGORITHMS)[number],
  ) {
    verifiedReceiptInstances.add(this);
    Object.freeze(this);
  }

  static fromVerifiedClaims(input: {
    issuer: string;
    audience: string;
    receiptId: string;
    accountId: string;
    handle: string;
    status: TujimiIdStatus;
    subjectId: string;
    bindingVersion: number;
    operation: TujimiIdReceiptOperation;
    issuedAt: string;
    expiresAt: string;
    verifiedAt: string;
    keyId: string;
    algorithm: (typeof TUJIMI_ID_RECEIPT_ALGORITHMS)[number];
  }, token: symbol): VerifiedTujimiIdReceipt {
    if (token !== verifiedReceiptConstructionToken) {
      throw new Error('兔机米号回执必须先完成签名核验');
    }
    return new VerifiedTujimiIdReceipt(
      input.issuer,
      input.audience,
      input.receiptId,
      input.accountId,
      input.handle,
      input.status,
      input.subjectId,
      input.bindingVersion,
      input.operation,
      input.issuedAt,
      input.expiresAt,
      input.verifiedAt,
      input.keyId,
      input.algorithm,
    );
  }

  isCurrentAt(now: string): boolean {
    void this.receiptBrand;
    const nowMs = Date.parse(now);
    return Number.isFinite(nowMs) && nowMs >= Date.parse(this.issuedAt) && nowMs < Date.parse(this.expiresAt);
  }
}

export function isVerifiedTujimiIdReceipt(value: unknown): value is VerifiedTujimiIdReceipt {
  return typeof value === 'object' && value !== null && verifiedReceiptInstances.has(value);
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`兔机米号回执缺少 ${name}`);
  }
  return value;
}

function isOperation(value: unknown): value is TujimiIdReceiptOperation {
  return ['claim', 'rename', 'freeze', 'recover', 'rebind', 'refresh'].includes(String(value));
}

function isStatus(value: unknown): value is TujimiIdStatus {
  return value === 'active' || value === 'frozen';
}

function validatePublicVerificationKeys(keys: Jose.JWK[]): void {
  if (!keys.length) throw new Error('兔机米号回执缺少可信公钥');
  for (const key of keys) {
    if (!key.kid || !key.kty || key.kty === 'oct' || 'd' in key || 'k' in key) {
      throw new Error('兔机米号回执只接受带 kid 的非对称公钥');
    }
    if (key.use && key.use !== 'sig') throw new Error('兔机米号回执公钥用途必须为签名');
    if (key.alg && !TUJIMI_ID_RECEIPT_ALGORITHMS.includes(
      key.alg as (typeof TUJIMI_ID_RECEIPT_ALGORITHMS)[number],
    )) {
      throw new Error('兔机米号回执公钥算法不在白名单');
    }
  }
}

interface TujimiIdReceiptVerificationInput {
  compactJwt: string;
  trustedPublicKeys: Jose.JWK[];
  expectedIssuer: string;
  expectedAudience: string;
  expectedSubjectId: string;
  now: string;
}

/** 新收到的服务回执必须仍在有效期内。 */
export function verifyTujimiIdReceipt(
  input: TujimiIdReceiptVerificationInput,
): Promise<VerifiedTujimiIdReceipt> {
  return verifyReceipt(input, false);
}

/** 本机缓存每次重验签名；允许保留已过期证据，投影只会显示 last_verified。 */
export function verifyCachedTujimiIdReceipt(
  input: TujimiIdReceiptVerificationInput,
): Promise<VerifiedTujimiIdReceipt> {
  return verifyReceipt(input, true);
}

async function verifyReceipt(
  input: TujimiIdReceiptVerificationInput,
  cached: boolean,
): Promise<VerifiedTujimiIdReceipt> {
  const nowMs = Date.parse(input.now);
  if (!Number.isFinite(nowMs)) throw new Error('兔机米号回执核验时间无效');
  validatePublicVerificationKeys(input.trustedPublicKeys);
  const jose = await dynamicImport('jose');
  const keySet = jose.createLocalJWKSet({ keys: input.trustedPublicKeys });
  const verificationOptions: Jose.JWTVerifyOptions = {
    algorithms: [...TUJIMI_ID_RECEIPT_ALGORITHMS],
    issuer: input.expectedIssuer,
    audience: input.expectedAudience,
    currentDate: new Date(nowMs),
    clockTolerance: 30,
    requiredClaims: ['iss', 'aud', 'iat', 'exp', 'jti'],
  };
  let result: Jose.JWTVerifyResult;
  try {
    result = await jose.jwtVerify(input.compactJwt, keySet, verificationOptions);
  } catch (error) {
    if (!cached || !(error instanceof jose.errors.JWTExpired) ||
        error.claim !== 'exp' || typeof error.payload.exp !== 'number') throw error;
    // 只对“已验签但到期”的缓存重验其有效期内的签名/合同；不改变回执 exp，
    // 后续仍使用真实 now 检查未来签发，并由 isCurrentAt 禁止过期证据恢复 active。
    result = await jose.jwtVerify(input.compactJwt, keySet, {
      ...verificationOptions,
      currentDate: new Date(error.payload.exp * 1000 - 1),
    });
  }
  const { protectedHeader, payload } = result;
  if (
    protectedHeader.typ !== TUJIMI_ID_RECEIPT_TYPE ||
    typeof protectedHeader.kid !== 'string' ||
    !protectedHeader.kid ||
    !TUJIMI_ID_RECEIPT_ALGORITHMS.includes(
      protectedHeader.alg as (typeof TUJIMI_ID_RECEIPT_ALGORITHMS)[number],
    )
  ) {
    throw new Error('兔机米号回执头无效');
  }
  if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') {
    throw new Error('兔机米号回执时间无效');
  }
  if (
    payload.iat * 1000 > nowMs + 30_000 ||
    payload.exp <= payload.iat ||
    payload.exp - payload.iat > TUJIMI_ID_RECEIPT_MAX_TTL_SECONDS
  ) {
    throw new Error('兔机米号回执有效期超出允许范围');
  }
  const accountId = requiredString(payload.account_id, 'account_id');
  if (accountId.length > 256) throw new Error('兔机米号回执 account_id 无效');
  const handle = requiredString(payload.handle, 'handle');
  const normalizedHandle = requiredString(payload.normalized_handle, 'normalized_handle');
  if (handle !== normalizedHandle || validateTujimiId(handle) !== normalizedHandle) {
    throw new Error('兔机米号回执中的号码未按服务规则规范化');
  }
  const subjectId = requiredString(payload.subject_id, 'subject_id');
  if (subjectId !== input.expectedSubjectId) throw new Error('兔机米号回执 Subject 不匹配');
  if (!isStatus(payload.status)) throw new Error('兔机米号回执状态无效');
  if (!isOperation(payload.operation)) throw new Error('兔机米号回执操作无效');
  if (!Number.isSafeInteger(payload.binding_version) || Number(payload.binding_version) < 1) {
    throw new Error('兔机米号回执绑定版本无效');
  }
  const audience = input.expectedAudience;
  const issuer = requiredString(payload.iss, 'iss');
  const receiptId = requiredString(payload.jti, 'jti');
  return VerifiedTujimiIdReceipt.fromVerifiedClaims({
    issuer,
    audience,
    receiptId,
    accountId,
    handle,
    status: payload.status,
    subjectId,
    bindingVersion: Number(payload.binding_version),
    operation: payload.operation,
    issuedAt: new Date(payload.iat * 1000).toISOString(),
    expiresAt: new Date(payload.exp * 1000).toISOString(),
    verifiedAt: input.now,
    keyId: protectedHeader.kid,
    algorithm: protectedHeader.alg as (typeof TUJIMI_ID_RECEIPT_ALGORITHMS)[number],
  }, verifiedReceiptConstructionToken);
}

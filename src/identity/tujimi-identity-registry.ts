import type * as Jose from 'jose';
import {
  normalizeTujimiId,
  validateTujimiId,
  verifyTujimiIdReceipt,
  type TujimiIdOperation,
  type TujimiIdReceiptOperation,
  type VerifiedTujimiIdReceipt,
} from './tujimi-id-receipt';

export const TUJIMI_ID_REGISTRY_API_VERSION = 'v1' as const;
export const TUJIMI_IDENTITY_EXPORT_SCHEMA_VERSION = 1 as const;
export const TUJIMI_IDENTITY_EXPORT_PATH = '/v1/tujimi-identity/export' as const;
export const TUJIMI_ID_CURRENT_PATH = '/v1/tujimi-id/current' as const;

export type TujimiIdentityRegistryErrorCode =
  | 'AUTHENTICATION_REQUIRED'
  | 'IDENTITY_NOT_FOUND'
  | 'SUBJECT_BINDING_MISMATCH'
  | 'RECENT_STRONG_AUTH_REQUIRED'
  | 'HANDLE_INVALID'
  | 'HANDLE_RESERVED'
  | 'HANDLE_TAKEN'
  | 'HANDLE_ALREADY_CLAIMED'
  | 'HANDLE_UNCHANGED'
  | 'HANDLE_COOLDOWN'
  | 'RENAME_RATE_LIMITED'
  | 'ACCOUNT_FROZEN'
  | 'ACCOUNT_CLOSED'
  | 'SUBJECT_ALREADY_BOUND'
  | 'BINDING_VERSION_CONFLICT'
  | 'IDEMPOTENCY_CONFLICT'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'CONTRACT_INVALID';

export interface TujimiRegistryAuthorization {
  /** 返回短时、audience 指向登记服务的 access token；实现不得写入日志或普通文件。 */
  accessToken(): Promise<string>;
}

export interface TujimiIdentityExportV1 {
  schemaVersion: typeof TUJIMI_IDENTITY_EXPORT_SCHEMA_VERSION;
  exportedAt: string;
  account: {
    accountId: string;
    status: 'active' | 'frozen' | 'closed';
    createdAt: string;
  };
  authBindings: Array<{
    issuer: string;
    subject: string;
    verifiedAt: string;
    revokedAt?: string;
  }>;
  handleHistory: Array<{
    handle: string;
    normalizedHandle: string;
    status: 'active' | 'frozen' | 'cooldown' | 'released';
    validFrom: string;
    validUntil?: string;
  }>;
  subjectBindings: Array<{
    subjectId: string;
    bindingVersion: number;
    status: 'active' | 'revoked';
    boundAt: string;
    revokedAt?: string;
  }>;
  auditEvents: Array<{
    eventId: string;
    operation: TujimiIdOperation | 'account_created' | 'account_closed';
    result: 'succeeded' | 'rejected';
    at: string;
    requestId?: string;
  }>;
}

interface RegistryCommandBase {
  idempotencyKey: string;
  subjectId: string;
}

export type TujimiIdentityRegistryCommand =
  | (RegistryCommandBase & { operation: 'claim'; handle: string })
  | (RegistryCommandBase & {
      operation: 'rename';
      handle: string;
      expectedBindingVersion: number;
    })
  | (RegistryCommandBase & {
      operation: 'freeze' | 'recover' | 'rebind';
      expectedBindingVersion: number;
    });

export interface TujimiIdentityRegistryClientOptions {
  baseUrl: string;
  expectedReceiptIssuer: string;
  expectedReceiptAudience: string;
  trustedReceiptPublicKeys: Jose.JWK[];
  authorization: TujimiRegistryAuthorization;
  fetchImpl?: typeof fetch;
  /** 仅允许隔离本机服务；正式服务必须为 HTTPS。 */
  allowInsecureLoopback?: boolean;
}

export interface TujimiIdentityRegistryReceiptResult {
  verifiedReceipt: VerifiedTujimiIdReceipt;
  /** 服务原始签名回执；可加密缓存后在每次投影前重新核验。 */
  compactJwt: string;
}

const commandPaths: Record<TujimiIdOperation, string> = {
  claim: '/v1/tujimi-id/claims',
  rename: '/v1/tujimi-id/renames',
  freeze: '/v1/tujimi-id/freezes',
  recover: '/v1/tujimi-id/recoveries',
  rebind: '/v1/tujimi-id/rebindings',
};

function loopback(url: URL): boolean {
  return (
    url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)
  );
}

function validateBaseUrl(value: string, allowInsecureLoopback: boolean): URL {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('兔机米身份登记服务地址不得包含凭据、查询或片段');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error('兔机米身份登记服务地址必须使用独立 origin');
  }
  if (url.protocol !== 'https:' && !(allowInsecureLoopback && loopback(url))) {
    throw new Error('兔机米身份登记服务必须使用 HTTPS');
  }
  return new URL(`${url.href.replace(/\/+$/, '')}/`);
}

function validateIdempotencyKey(value: string): string {
  const key = String(value || '').trim();
  if (!/^[A-Za-z0-9_.:-]{16,128}$/.test(key)) {
    throw new Error('兔机米身份登记幂等键无效');
  }
  return key;
}

function validateSubjectId(value: string): string {
  const subjectId = String(value || '').trim();
  if (!subjectId || subjectId.length > 256) throw new Error('兔机米身份登记 Subject 无效');
  return subjectId;
}

function validateBindingVersion(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('兔机米身份登记期望版本无效');
  }
  return value;
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`兔机米身份导出缺少 ${name}`);
  }
  return value as Record<string, unknown>;
}

function textValue(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) {
    throw new Error(`兔机米身份导出 ${name} 无效`);
  }
  return value;
}

function dateValue(value: unknown, name: string): string {
  const text = textValue(value, name);
  if (!Number.isFinite(Date.parse(text))) throw new Error(`兔机米身份导出 ${name} 无效`);
  return text;
}

function optionalDate(value: unknown, name: string): string | undefined {
  return value === undefined ? undefined : dateValue(value, name);
}

function arrayValue(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value) || value.length > 100_000) {
    throw new Error(`兔机米身份导出 ${name} 无效`);
  }
  return value;
}

const forbiddenExportKeys = new Set([
  'access_token',
  'refresh_token',
  'id_token',
  'secret',
  'client_secret',
  'password',
  'otp',
  'email',
  'phone',
  'digital_self',
  'conversations',
  'files',
]);

function rejectForbiddenExportKeys(
  value: unknown,
  seen: WeakSet<object> = new WeakSet<object>(),
  depth = 0,
): void {
  if (!value || typeof value !== 'object') return;
  if (depth > 20 || seen.has(value)) throw new Error('兔机米身份导出嵌套结构无效');
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) rejectForbiddenExportKeys(item, seen, depth + 1);
    return;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (forbiddenExportKeys.has(key.toLowerCase())) {
      throw new Error('兔机米身份导出包含禁止字段');
    }
    rejectForbiddenExportKeys(nested, seen, depth + 1);
  }
}

/**
 * 用户可携带的账号/号码审计导出。它不含 token、Secret、联系方式或 Digital Self，
 * 也不能被导入后直接恢复在线权威；在线状态仍以当前服务签名回执为准。
 */
export function parseTujimiIdentityExport(value: unknown): TujimiIdentityExportV1 {
  rejectForbiddenExportKeys(value);
  const root = record(value, 'root');
  if (root.schema_version !== TUJIMI_IDENTITY_EXPORT_SCHEMA_VERSION) {
    throw new Error('兔机米身份导出 schema_version 不受支持');
  }
  const account = record(root.account, 'account');
  const accountStatus = account.status;
  if (!['active', 'frozen', 'closed'].includes(String(accountStatus))) {
    throw new Error('兔机米身份导出 account.status 无效');
  }
  const authBindings = arrayValue(root.auth_bindings, 'auth_bindings').map((item) => {
    const binding = record(item, 'auth_binding');
    const revokedAt = optionalDate(binding.revoked_at, 'auth_binding.revoked_at');
    return {
      issuer: textValue(binding.issuer, 'auth_binding.issuer'),
      subject: textValue(binding.subject, 'auth_binding.subject'),
      verifiedAt: dateValue(binding.verified_at, 'auth_binding.verified_at'),
      ...(revokedAt ? { revokedAt } : {}),
    };
  });
  const handleHistory = arrayValue(root.handle_history, 'handle_history').map((item) => {
    const lease = record(item, 'handle_history item');
    const status = String(lease.status);
    if (!['active', 'frozen', 'cooldown', 'released'].includes(status)) {
      throw new Error('兔机米身份导出 handle status 无效');
    }
    const handle = textValue(lease.handle, 'handle');
    const normalizedHandle = textValue(lease.normalized_handle, 'normalized_handle');
    if (handle !== normalizedHandle || validateTujimiId(handle) !== normalizedHandle) {
      throw new Error('兔机米身份导出 handle 未规范化');
    }
    const validUntil = optionalDate(lease.valid_until, 'handle.valid_until');
    return {
      handle,
      normalizedHandle,
      status: status as TujimiIdentityExportV1['handleHistory'][number]['status'],
      validFrom: dateValue(lease.valid_from, 'handle.valid_from'),
      ...(validUntil ? { validUntil } : {}),
    };
  });
  const subjectBindings = arrayValue(root.subject_bindings, 'subject_bindings').map((item) => {
    const binding = record(item, 'subject_binding');
    const status = String(binding.status);
    if (status !== 'active' && status !== 'revoked') {
      throw new Error('兔机米身份导出 subject binding status 无效');
    }
    const version = Number(binding.binding_version);
    const revokedAt = optionalDate(binding.revoked_at, 'subject_binding.revoked_at');
    return {
      subjectId: textValue(binding.subject_id, 'subject_binding.subject_id'),
      bindingVersion: validateBindingVersion(version),
      status: status as 'active' | 'revoked',
      boundAt: dateValue(binding.bound_at, 'subject_binding.bound_at'),
      ...(revokedAt ? { revokedAt } : {}),
    };
  });
  const auditEvents = arrayValue(root.audit_events, 'audit_events').map((item) => {
    const event = record(item, 'audit_event');
    const operation = String(event.operation);
    const result = String(event.result);
    if (![...Object.keys(commandPaths), 'account_created', 'account_closed'].includes(operation)) {
      throw new Error('兔机米身份导出 audit operation 无效');
    }
    if (result !== 'succeeded' && result !== 'rejected') {
      throw new Error('兔机米身份导出 audit result 无效');
    }
    const requestId = event.request_id === undefined
      ? undefined
      : textValue(event.request_id, 'audit_event.request_id');
    return {
      eventId: textValue(event.event_id, 'audit_event.event_id'),
      operation: operation as TujimiIdentityExportV1['auditEvents'][number]['operation'],
      result: result as 'succeeded' | 'rejected',
      at: dateValue(event.at, 'audit_event.at'),
      ...(requestId ? { requestId } : {}),
    };
  });
  return {
    schemaVersion: TUJIMI_IDENTITY_EXPORT_SCHEMA_VERSION,
    exportedAt: dateValue(root.exported_at, 'exported_at'),
    account: {
      accountId: textValue(account.account_id, 'account.account_id'),
      status: accountStatus as TujimiIdentityExportV1['account']['status'],
      createdAt: dateValue(account.created_at, 'account.created_at'),
    },
    authBindings,
    handleHistory,
    subjectBindings,
    auditEvents,
  };
}

const knownErrorCodes = new Set<TujimiIdentityRegistryErrorCode>([
  'IDENTITY_NOT_FOUND',
  'SUBJECT_BINDING_MISMATCH',
  'AUTHENTICATION_REQUIRED',
  'RECENT_STRONG_AUTH_REQUIRED',
  'HANDLE_INVALID',
  'HANDLE_RESERVED',
  'HANDLE_TAKEN',
  'HANDLE_ALREADY_CLAIMED',
  'HANDLE_UNCHANGED',
  'HANDLE_COOLDOWN',
  'RENAME_RATE_LIMITED',
  'ACCOUNT_FROZEN',
  'ACCOUNT_CLOSED',
  'SUBJECT_ALREADY_BOUND',
  'BINDING_VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'RATE_LIMITED',
  'SERVICE_UNAVAILABLE',
  'CONTRACT_INVALID',
]);

export class TujimiIdentityRegistryError extends Error {
  constructor(
    readonly code: TujimiIdentityRegistryErrorCode,
    readonly httpStatus: number,
    readonly retryable: boolean,
    readonly requestId?: string,
  ) {
    super(`兔机米身份登记失败：${code}`);
    this.name = 'TujimiIdentityRegistryError';
  }
}

function parseRegistryError(body: unknown, status: number): TujimiIdentityRegistryError {
  const object = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const nested = object.error && typeof object.error === 'object'
    ? object.error as Record<string, unknown>
    : object;
  const candidate = typeof nested.code === 'string'
    ? nested.code as TujimiIdentityRegistryErrorCode
    : 'CONTRACT_INVALID';
  const code = knownErrorCodes.has(candidate) ? candidate : 'CONTRACT_INVALID';
  const requestId = typeof nested.request_id === 'string' ? nested.request_id : undefined;
  const retryable = nested.retryable === true || status === 429 || status >= 500;
  return new TujimiIdentityRegistryError(
    code,
    status,
    retryable,
    requestId,
  );
}

function requestBody(command: TujimiIdentityRegistryCommand): Record<string, unknown> {
  const base: Record<string, unknown> = {
    subject_id: validateSubjectId(command.subjectId),
  };
  if (command.operation === 'claim' || command.operation === 'rename') {
    base.handle = validateTujimiId(normalizeTujimiId(command.handle));
  }
  if ('expectedBindingVersion' in command) {
    base.expected_binding_version = validateBindingVersion(command.expectedBindingVersion);
  }
  return base;
}

/**
 * Relay 边界内的可替换 HTTP 适配器。请求体没有 account_id；服务必须从 access token
 * 识别账号，并通过签名回执证明结果。客户端只返回已核验的名义类型。
 */
export class TujimiIdentityRegistryHttpClient {
  private readonly baseUrl: URL;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: TujimiIdentityRegistryClientOptions) {
    this.baseUrl = validateBaseUrl(
      options.baseUrl,
      options.allowInsecureLoopback === true,
    );
    this.fetchImpl = options.fetchImpl || fetch;
  }

  private async accountAccessToken(): Promise<string> {
    let accessToken: string;
    try {
      accessToken = String(await this.options.authorization.accessToken()).trim();
    } catch {
      throw new TujimiIdentityRegistryError('AUTHENTICATION_REQUIRED', 0, false);
    }
    if (!accessToken) {
      throw new TujimiIdentityRegistryError('AUTHENTICATION_REQUIRED', 0, false);
    }
    return accessToken;
  }

  private async request(url: URL, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      return await this.fetchImpl(url, { ...init, redirect: 'error', signal: controller.signal });
    } catch {
      throw new TujimiIdentityRegistryError('SERVICE_UNAVAILABLE', 0, true);
    } finally {
      clearTimeout(timeout);
    }
  }

  async execute(
    command: TujimiIdentityRegistryCommand,
    now: string,
  ): Promise<VerifiedTujimiIdReceipt> {
    return (await this.executeWithCompactReceipt(command, now)).verifiedReceipt;
  }

  async executeWithCompactReceipt(
    command: TujimiIdentityRegistryCommand,
    now: string | (() => string),
  ): Promise<TujimiIdentityRegistryReceiptResult> {
    const clock = typeof now === 'function' ? now : () => now;
    if (!Number.isFinite(Date.parse(clock()))) throw new Error('兔机米身份登记时间无效');
    const accessToken = await this.accountAccessToken();
    const idempotencyKey = validateIdempotencyKey(command.idempotencyKey);
    const body = requestBody(command);
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
    };
    if ('expectedBindingVersion' in command) {
      headers['if-match'] = `"${command.expectedBindingVersion}"`;
    }
    const response = await this.request(
      new URL(commandPaths[command.operation], this.baseUrl),
      { method: 'POST', headers, body: JSON.stringify(body) },
    );
    const result = await this.receiveReceipt(response, command.subjectId, clock, command.operation);
    if ('expectedBindingVersion' in command &&
        result.verifiedReceipt.bindingVersion <= command.expectedBindingVersion) {
      throw new TujimiIdentityRegistryError('CONTRACT_INVALID', response.status, false);
    }
    return result;
  }

  async readCurrentReceipt(subjectId: string, clock: () => string): Promise<TujimiIdentityRegistryReceiptResult> {
    const url = new URL(TUJIMI_ID_CURRENT_PATH, this.baseUrl);
    url.searchParams.set('subject_id', validateSubjectId(subjectId));
    const accessToken = await this.accountAccessToken();
    const response = await this.request(url, {
      method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
    });
    return this.receiveReceipt(response, subjectId, clock, 'refresh');
  }

  private async receiveReceipt(
    response: Response,
    subjectId: string,
    clock: () => string,
    operation: TujimiIdReceiptOperation,
  ): Promise<TujimiIdentityRegistryReceiptResult> {
    let parsed: unknown = null;
    try {
      const text = await response.text();
      parsed = text ? JSON.parse(text.slice(0, 65_536)) : null;
    } catch {
      if (!response.ok) throw parseRegistryError(null, response.status);
      throw new TujimiIdentityRegistryError('CONTRACT_INVALID', response.status, false);
    }
    if (!response.ok) throw parseRegistryError(parsed, response.status);
    const receipt = parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>).receipt
      : undefined;
    if (typeof receipt !== 'string' || !receipt) {
      throw new TujimiIdentityRegistryError('CONTRACT_INVALID', response.status, false);
    }
    let verified: VerifiedTujimiIdReceipt;
    try {
      verified = await verifyTujimiIdReceipt({
        compactJwt: receipt,
        trustedPublicKeys: this.options.trustedReceiptPublicKeys,
        expectedIssuer: this.options.expectedReceiptIssuer,
        expectedAudience: this.options.expectedReceiptAudience,
        expectedSubjectId: subjectId,
        // 授权/网络等待后重新读时钟，不能把请求开始时间当成回执收到时间。
        now: clock(),
      });
    } catch {
      throw new TujimiIdentityRegistryError('CONTRACT_INVALID', response.status, false);
    }
    if (verified.operation !== operation) {
      throw new TujimiIdentityRegistryError('CONTRACT_INVALID', response.status, false);
    }
    return { verifiedReceipt: verified, compactJwt: receipt };
  }

  async exportIdentityData(): Promise<TujimiIdentityExportV1> {
    const accessToken = await this.accountAccessToken();
    const response = await this.request(new URL(TUJIMI_IDENTITY_EXPORT_PATH, this.baseUrl), {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
    });
    const declaredLength = Number(response.headers.get('content-length') || 0);
    if (declaredLength > 2 * 1024 * 1024) {
      throw new TujimiIdentityRegistryError('CONTRACT_INVALID', response.status, false);
    }
    let parsed: unknown = null;
    try {
      const text = await response.text();
      if (text.length > 2 * 1024 * 1024) {
        throw new Error('export too large');
      }
      parsed = text ? JSON.parse(text) : null;
    } catch {
      if (!response.ok) throw parseRegistryError(null, response.status);
      throw new TujimiIdentityRegistryError('CONTRACT_INVALID', response.status, false);
    }
    if (!response.ok) throw parseRegistryError(parsed, response.status);
    try {
      return parseTujimiIdentityExport(parsed);
    } catch {
      throw new TujimiIdentityRegistryError('CONTRACT_INVALID', response.status, false);
    }
  }
}

import { createHash, randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import type * as Jose from 'jose';
import {
  TUJIMI_ID_RECEIPT_TYPE,
  validateTujimiId,
  type TujimiIdOperation,
  type TujimiIdReceiptOperation,
  type TujimiIdStatus,
} from '../identity/tujimi-id-receipt';
import {
  TujimiIdentityRegistryError,
  type TujimiIdentityRegistryCommand,
} from '../identity/tujimi-identity-registry';
import type { VerifiedRegistryAccountAuthentication } from './tujimi-identity-registry-auth';
import { CONTACT_BINDING_TYPE, type ContactBinding } from '../subject-comm/contact-protocol';

type JoseModule = typeof Jose;
const dynamicImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<JoseModule>;

export const TUJIMI_REGISTRY_SCHEMA_VERSION = 1 as const;
export const TUJIMI_HANDLE_POLICY_VERSION = 1 as const;
export const TUJIMI_RENAME_MIN_INTERVAL_DAYS = 90;
export const TUJIMI_RENAME_MAX_PER_ROLLING_YEAR = 2;
export const TUJIMI_OLD_HANDLE_COOLDOWN_DAYS = 180;
export const TUJIMI_RECENT_STRONG_AUTH_MS = 10 * 60_000;

const DEFAULT_RESERVED_HANDLES = [
  'admin',
  'help',
  'official',
  'root',
  'security',
  'support',
  'system',
  'tujimi',
];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS tujimi_registry_schema (
  schema_version integer PRIMARY KEY,
  installed_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS tujimi_accounts (
  account_id text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('active', 'frozen', 'closed')),
  current_handle text,
  binding_version bigint NOT NULL DEFAULT 0 CHECK (binding_version >= 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  last_renamed_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS tujimi_accounts_current_handle_unique
  ON tujimi_accounts(current_handle) WHERE current_handle IS NOT NULL;

CREATE TABLE IF NOT EXISTS tujimi_auth_bindings (
  issuer text NOT NULL,
  subject text NOT NULL,
  account_id text NOT NULL REFERENCES tujimi_accounts(account_id),
  verified_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (issuer, subject)
);

CREATE INDEX IF NOT EXISTS tujimi_auth_bindings_account_idx
  ON tujimi_auth_bindings(account_id);

CREATE TABLE IF NOT EXISTS tujimi_handle_registry (
  normalized_handle text PRIMARY KEY,
  handle text NOT NULL,
  account_id text NOT NULL REFERENCES tujimi_accounts(account_id),
  state text NOT NULL CHECK (state IN ('active', 'frozen', 'cooldown')),
  available_after timestamptz,
  updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS tujimi_handle_history (
  history_id bigserial PRIMARY KEY,
  account_id text NOT NULL REFERENCES tujimi_accounts(account_id),
  normalized_handle text NOT NULL,
  handle text NOT NULL,
  state text NOT NULL CHECK (state IN ('active', 'frozen', 'cooldown', 'released')),
  valid_from timestamptz NOT NULL,
  valid_until timestamptz,
  binding_version bigint NOT NULL CHECK (binding_version >= 1)
);

CREATE INDEX IF NOT EXISTS tujimi_handle_history_account_idx
  ON tujimi_handle_history(account_id, valid_from);

CREATE TABLE IF NOT EXISTS tujimi_subject_bindings (
  binding_id bigserial PRIMARY KEY,
  account_id text NOT NULL REFERENCES tujimi_accounts(account_id),
  subject_id text NOT NULL,
  binding_version bigint NOT NULL CHECK (binding_version >= 1),
  status text NOT NULL CHECK (status IN ('active', 'revoked')),
  bound_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS tujimi_subject_bindings_account_active_unique
  ON tujimi_subject_bindings(account_id) WHERE status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS tujimi_subject_bindings_subject_active_unique
  ON tujimi_subject_bindings(subject_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS tujimi_identity_commands (
  account_id text NOT NULL REFERENCES tujimi_accounts(account_id),
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('claim', 'rename', 'freeze', 'recover', 'rebind')),
  receipt_jwt text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (account_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS tujimi_identity_audit (
  event_id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES tujimi_accounts(account_id),
  operation text NOT NULL CHECK (operation IN ('claim', 'rename', 'freeze', 'recover', 'rebind', 'account_created', 'account_closed')),
  result text NOT NULL CHECK (result IN ('succeeded', 'rejected')),
  occurred_at timestamptz NOT NULL,
  request_id text,
  reason_code text
);

CREATE INDEX IF NOT EXISTS tujimi_identity_audit_account_time_idx
  ON tujimi_identity_audit(account_id, occurred_at);

INSERT INTO tujimi_registry_schema(schema_version, installed_at)
VALUES (1, now())
ON CONFLICT (schema_version) DO NOTHING;
`;

export interface TujimiReceiptSignerOptions {
  issuer: string;
  audience: string;
  privateJwk: Jose.JWK;
  ttlSeconds?: number;
}

export interface RegistryCommandResult {
  receipt: string;
  replayed: boolean;
}

export interface TujimiIdentityRegistryService {
  readCurrentReceipt(input: {
    authentication: VerifiedRegistryAccountAuthentication;
    subjectId: string;
    now: string;
  }): Promise<{ receipt: string }>;
  execute(input: {
    authentication: VerifiedRegistryAccountAuthentication;
    command: TujimiIdentityRegistryCommand;
    now: string;
  }): Promise<RegistryCommandResult>;
  exportIdentityData(input: {
    authentication: VerifiedRegistryAccountAuthentication;
    now: string;
  }): Promise<Record<string, unknown>>;
}

export class TujimiReceiptSigner {
  private readonly ttlSeconds: number;
  private readonly keyPromise: Promise<Awaited<ReturnType<JoseModule['importJWK']>>>;
  private readonly algorithm: 'ES256' | 'EdDSA';
  private readonly keyId: string;

  constructor(private readonly options: TujimiReceiptSignerOptions) {
    const algorithm = options.privateJwk.alg;
    if ((algorithm !== 'ES256' && algorithm !== 'EdDSA') || !options.privateJwk.kid || !('d' in options.privateJwk)) {
      throw new Error('兔机米号回执签名必须使用带 kid 的 ES256/EdDSA 私钥');
    }
    this.algorithm = algorithm as 'ES256' | 'EdDSA';
    this.keyId = options.privateJwk.kid;
    this.ttlSeconds = Math.max(60, Math.min(options.ttlSeconds || 600, 900));
    this.keyPromise = dynamicImport('jose').then((jose) =>
      jose.importJWK(options.privateJwk, this.algorithm),
    );
  }

  async sign(input: {
    accountId: string;
    handle: string;
    status: TujimiIdStatus;
    subjectId: string;
    bindingVersion: number;
    operation: TujimiIdReceiptOperation;
    now: string;
  }): Promise<string> {
    const nowMs = Date.parse(input.now);
    if (!Number.isFinite(nowMs)) throw new Error('兔机米号回执签发时间无效');
    const issuedAt = Math.floor(nowMs / 1000);
    const jose = await dynamicImport('jose');
    return new jose.SignJWT({
      account_id: input.accountId,
      handle: input.handle,
      normalized_handle: input.handle,
      status: input.status,
      subject_id: input.subjectId,
      binding_version: input.bindingVersion,
      operation: input.operation,
      handle_policy_version: TUJIMI_HANDLE_POLICY_VERSION,
    })
      .setProtectedHeader({
        alg: this.algorithm,
        kid: this.keyId,
        typ: TUJIMI_ID_RECEIPT_TYPE,
      })
      .setIssuer(this.options.issuer)
      .setAudience(this.options.audience)
      .setJti(`tujimi_receipt_${randomUUID()}`)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + this.ttlSeconds)
      .sign(await this.keyPromise);
  }

  async signEndpoint(binding: ContactBinding, now: string): Promise<string> {
    const issuedAt = Math.floor(Date.parse(now) / 1000);
    const jose = await dynamicImport('jose');
    return new jose.SignJWT({ handle: binding.handle, endpoint: binding.endpoint, binding_version: binding.bindingVersion })
      .setProtectedHeader({ alg: this.algorithm, kid: this.keyId, typ: CONTACT_BINDING_TYPE })
      .setIssuer(this.options.issuer).setAudience(this.options.audience).setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 120).setJti(`binding_${randomUUID()}`).sign(await this.keyPromise);
  }
}

interface AccountRow {
  account_id: string;
  status: 'active' | 'frozen' | 'closed';
  current_handle: string | null;
  binding_version: string | number;
  created_at: Date | string;
  updated_at: Date | string;
  last_renamed_at: Date | string | null;
}

interface CommandRow {
  request_hash: string;
  receipt_jwt: string;
}

function iso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('数据库时间无效');
  return date.toISOString();
}

function requestHash(command: TujimiIdentityRegistryCommand): string {
  const normalized = {
    operation: command.operation,
    subjectId: command.subjectId,
    ...('handle' in command ? { handle: validateTujimiId(command.handle) } : {}),
    ...('expectedBindingVersion' in command
      ? { expectedBindingVersion: command.expectedBindingVersion }
      : {}),
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function domainError(
  code: ConstructorParameters<typeof TujimiIdentityRegistryError>[0],
  status = 409,
  retryable = false,
): TujimiIdentityRegistryError {
  return new TujimiIdentityRegistryError(code, status, retryable);
}

function validateCommandShape(command: TujimiIdentityRegistryCommand): void {
  if (!/^[A-Za-z0-9_.:-]{16,128}$/.test(String(command.idempotencyKey || '').trim())) {
    throw domainError('CONTRACT_INVALID', 400);
  }
  if (!command.subjectId || command.subjectId.length > 256) {
    throw domainError('CONTRACT_INVALID', 400);
  }
  if ('expectedBindingVersion' in command &&
      (!Number.isSafeInteger(command.expectedBindingVersion) || command.expectedBindingVersion < 1)) {
    throw domainError('CONTRACT_INVALID', 400);
  }
}

function isRecentStrongAuthentication(
  authentication: VerifiedRegistryAccountAuthentication,
  now: string,
): boolean {
  if (!authentication.strongAuthentication || !authentication.authenticatedAt) return false;
  const nowMs = Date.parse(now);
  const authMs = Date.parse(authentication.authenticatedAt);
  return Number.isFinite(nowMs) && Number.isFinite(authMs) &&
    authMs <= nowMs + 30_000 && nowMs - authMs <= TUJIMI_RECENT_STRONG_AUTH_MS;
}

export class PostgresTujimiIdentityRegistry implements TujimiIdentityRegistryService {
  private readonly reservedHandles: Set<string>;

  constructor(
    private readonly pool: Pool,
    private readonly signer: TujimiReceiptSigner,
    options: { reservedHandles?: string[] } = {},
  ) {
    this.reservedHandles = new Set(
      (options.reservedHandles || DEFAULT_RESERVED_HANDLES).map((value) => validateTujimiId(value)),
    );
  }

  async migrate(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('tujimi-registry-schema-v1', 0))");
      await client.query(SCHEMA_SQL);
      const versions = await client.query<{ schema_version: number }>(
        'SELECT schema_version FROM tujimi_registry_schema ORDER BY schema_version',
      );
      if (versions.rows.length !== 1 || Number(versions.rows[0]?.schema_version) !== TUJIMI_REGISTRY_SCHEMA_VERSION) {
        throw new Error('兔机米身份登记数据库 schema 版本不兼容');
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async resolveOrCreateAccount(
    authentication: VerifiedRegistryAccountAuthentication,
    now: string,
  ): Promise<string> {
    if (!authentication.issuer || !authentication.subject ||
        authentication.issuer.length > 512 || authentication.subject.length > 512) {
      throw domainError('AUTHENTICATION_REQUIRED', 401);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const bindingKey = JSON.stringify([authentication.issuer, authentication.subject]);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [bindingKey]);
      const existing = await client.query<{ account_id: string }>(
        `SELECT account_id FROM tujimi_auth_bindings
         WHERE issuer = $1 AND subject = $2 AND revoked_at IS NULL`,
        [authentication.issuer, authentication.subject],
      );
      if (existing.rows[0]) {
        await client.query(
          `UPDATE tujimi_auth_bindings SET verified_at = $3
           WHERE issuer = $1 AND subject = $2`,
          [authentication.issuer, authentication.subject, now],
        );
        await client.query('COMMIT');
        return existing.rows[0].account_id;
      }
      const accountId = `acct_${randomUUID().replace(/-/g, '')}`;
      await client.query(
        `INSERT INTO tujimi_accounts(
           account_id, status, current_handle, binding_version, created_at, updated_at
         ) VALUES ($1, 'active', NULL, 0, $2, $2)`,
        [accountId, now],
      );
      await client.query(
        `INSERT INTO tujimi_auth_bindings(issuer, subject, account_id, verified_at)
         VALUES ($1, $2, $3, $4)`,
        [authentication.issuer, authentication.subject, accountId, now],
      );
      await client.query(
        `INSERT INTO tujimi_identity_audit(
           event_id, account_id, operation, result, occurred_at
         ) VALUES ($1, $2, 'account_created', 'succeeded', $3)`,
        [`event_${randomUUID()}`, accountId, now],
      );
      await client.query('COMMIT');
      return accountId;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async existingCommand(
    client: PoolClient,
    accountId: string,
    idempotencyKey: string,
    hash: string,
  ): Promise<RegistryCommandResult | null> {
    const found = await client.query<CommandRow>(
      `SELECT request_hash, receipt_jwt FROM tujimi_identity_commands
       WHERE account_id = $1 AND idempotency_key = $2`,
      [accountId, idempotencyKey],
    );
    const row = found.rows[0];
    if (!row) return null;
    if (row.request_hash !== hash) throw domainError('IDEMPOTENCY_CONFLICT');
    return { receipt: row.receipt_jwt, replayed: true };
  }

  private async acquireHandle(
    client: PoolClient,
    input: { accountId: string; handle: string; now: string },
  ): Promise<void> {
    const inserted = await client.query<{ normalized_handle: string }>(
      `INSERT INTO tujimi_handle_registry(
         normalized_handle, handle, account_id, state, available_after, updated_at
       ) VALUES ($1, $1, $2, 'active', NULL, $3)
       ON CONFLICT (normalized_handle) DO NOTHING
       RETURNING normalized_handle`,
      [input.handle, input.accountId, input.now],
    );
    if (inserted.rows[0]) return;
    const occupied = await client.query<{
      state: 'active' | 'frozen' | 'cooldown';
      available_after: Date | string | null;
    }>(
      `SELECT state, available_after FROM tujimi_handle_registry
       WHERE normalized_handle = $1 FOR UPDATE`,
      [input.handle],
    );
    const row = occupied.rows[0];
    if (row?.state === 'cooldown' && row.available_after &&
        Date.parse(iso(row.available_after)) <= Date.parse(input.now)) {
      await client.query(
        `UPDATE tujimi_handle_registry
         SET handle = $1, account_id = $2, state = 'active', available_after = NULL, updated_at = $3
         WHERE normalized_handle = $1`,
        [input.handle, input.accountId, input.now],
      );
      return;
    }
    if (row?.state === 'cooldown') throw domainError('HANDLE_COOLDOWN');
    throw domainError('HANDLE_TAKEN');
  }

  private async currentSubject(client: PoolClient, accountId: string): Promise<string | null> {
    const result = await client.query<{ subject_id: string }>(
      `SELECT subject_id FROM tujimi_subject_bindings
       WHERE account_id = $1 AND status = 'active'`,
      [accountId],
    );
    return result.rows[0]?.subject_id || null;
  }

  private async bindSubject(
    client: PoolClient,
    input: {
      accountId: string;
      subjectId: string;
      bindingVersion: number;
      now: string;
      revokeCurrent: boolean;
    },
  ): Promise<void> {
    if (input.revokeCurrent) {
      await client.query(
        `UPDATE tujimi_subject_bindings
         SET status = 'revoked', revoked_at = $2
         WHERE account_id = $1 AND status = 'active'`,
        [input.accountId, input.now],
      );
    }
    const inserted = await client.query<{ binding_id: string }>(
      `INSERT INTO tujimi_subject_bindings(
         account_id, subject_id, binding_version, status, bound_at
       ) VALUES ($1, $2, $3, 'active', $4)
       ON CONFLICT DO NOTHING
       RETURNING binding_id`,
      [input.accountId, input.subjectId, input.bindingVersion, input.now],
    );
    if (!inserted.rows[0]) throw domainError('SUBJECT_ALREADY_BOUND');
  }

  private async auditRejected(
    client: PoolClient,
    accountId: string,
    command: TujimiIdentityRegistryCommand,
    now: string,
    reason: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO tujimi_identity_audit(
         event_id, account_id, operation, result, occurred_at, request_id, reason_code
       ) VALUES ($1, $2, $3, 'rejected', $4, $5, $6)`,
      [
        `event_${randomUUID()}`,
        accountId,
        command.operation,
        now,
        command.idempotencyKey,
        reason.slice(0, 80),
      ],
    ).catch(() => undefined);
  }

  async execute(input: {
    authentication: VerifiedRegistryAccountAuthentication;
    command: TujimiIdentityRegistryCommand;
    now: string;
  }): Promise<RegistryCommandResult> {
    validateCommandShape(input.command);
    if (!Number.isFinite(Date.parse(input.now))) throw domainError('CONTRACT_INVALID', 400);
    let handle: string | undefined;
    if ('handle' in input.command) {
      try {
        handle = validateTujimiId(input.command.handle);
      } catch {
        throw domainError('HANDLE_INVALID', 400);
      }
      if (this.reservedHandles.has(handle)) throw domainError('HANDLE_RESERVED');
    }
    const accountId = await this.resolveOrCreateAccount(input.authentication, input.now);
    const hash = requestHash(input.command);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const firstReplay = await this.existingCommand(
        client,
        accountId,
        input.command.idempotencyKey,
        hash,
      );
      if (firstReplay) {
        await client.query('COMMIT');
        return firstReplay;
      }
      const locked = await client.query<AccountRow>(
        'SELECT * FROM tujimi_accounts WHERE account_id = $1 FOR UPDATE',
        [accountId],
      );
      const account = locked.rows[0];
      if (!account) throw domainError('AUTHENTICATION_REQUIRED', 401);
      const secondReplay = await this.existingCommand(
        client,
        accountId,
        input.command.idempotencyKey,
        hash,
      );
      if (secondReplay) {
        await client.query('COMMIT');
        return secondReplay;
      }
      if (account.status === 'closed') throw domainError('ACCOUNT_CLOSED', 410);
      const currentVersion = Number(account.binding_version);
      const currentSubject = await this.currentSubject(client, accountId);
      let nextVersion = currentVersion + 1;
      let nextHandle = account.current_handle;
      let nextStatus: TujimiIdStatus = account.status === 'frozen' ? 'frozen' : 'active';
      let receiptSubject = input.command.subjectId;

      if (input.command.operation === 'claim') {
        if (account.current_handle) throw domainError('HANDLE_ALREADY_CLAIMED');
        await this.acquireHandle(client, { accountId, handle: handle!, now: input.now });
        if (currentSubject && currentSubject !== input.command.subjectId) {
          throw domainError('BINDING_VERSION_CONFLICT', 412);
        }
        if (!currentSubject) {
          await this.bindSubject(client, {
            accountId,
            subjectId: input.command.subjectId,
            bindingVersion: nextVersion,
            now: input.now,
            revokeCurrent: false,
          });
        }
        nextHandle = handle!;
        nextStatus = 'active';
        await client.query(
          `INSERT INTO tujimi_handle_history(
             account_id, normalized_handle, handle, state, valid_from, binding_version
           ) VALUES ($1, $2, $2, 'active', $3, $4)`,
          [accountId, nextHandle, input.now, nextVersion],
        );
      } else {
        if (!account.current_handle || !currentSubject) throw domainError('CONTRACT_INVALID', 409);
        if (input.command.expectedBindingVersion !== currentVersion) {
          throw domainError('BINDING_VERSION_CONFLICT', 412);
        }
        if (input.command.operation === 'rename') {
          if (account.status === 'frozen') throw domainError('ACCOUNT_FROZEN', 423);
          if (currentSubject !== input.command.subjectId) throw domainError('BINDING_VERSION_CONFLICT', 412);
          if (account.current_handle === handle) throw domainError('HANDLE_UNCHANGED', 409);
          const limits = await client.query<{ interval_blocked: boolean; annual_count: string }>(
            `SELECT
               COALESCE($2::timestamptz < last_renamed_at + interval '90 days', false) AS interval_blocked,
               (SELECT count(*)::text FROM tujimi_identity_audit
                WHERE account_id = $1 AND operation = 'rename' AND result = 'succeeded'
                  AND occurred_at >= $2::timestamptz - interval '365 days') AS annual_count
             FROM tujimi_accounts WHERE account_id = $1`,
            [accountId, input.now],
          );
          if (limits.rows[0]?.interval_blocked || Number(limits.rows[0]?.annual_count || 0) >= 2) {
            throw domainError('RENAME_RATE_LIMITED', 429);
          }
          await this.acquireHandle(client, { accountId, handle: handle!, now: input.now });
          await client.query(
            `UPDATE tujimi_handle_registry
             SET state = 'cooldown', available_after = $2::timestamptz + interval '180 days', updated_at = $2
             WHERE normalized_handle = $1 AND account_id = $3`,
            [account.current_handle, input.now, accountId],
          );
          await client.query(
            `INSERT INTO tujimi_handle_history(
               account_id, normalized_handle, handle, state, valid_from, valid_until, binding_version
             ) VALUES
               ($1, $2, $2, 'cooldown', $3, $3::timestamptz + interval '180 days', $4),
               ($1, $5, $5, 'active', $3, NULL, $4)`,
            [accountId, account.current_handle, input.now, nextVersion, handle!],
          );
          nextHandle = handle!;
        } else if (input.command.operation === 'freeze') {
          if (currentSubject !== input.command.subjectId) throw domainError('BINDING_VERSION_CONFLICT', 412);
          if (account.status === 'frozen') throw domainError('ACCOUNT_FROZEN', 423);
          await client.query(
            `UPDATE tujimi_handle_registry
             SET state = 'frozen', available_after = NULL, updated_at = $2
             WHERE normalized_handle = $1 AND account_id = $3`,
            [account.current_handle, input.now, accountId],
          );
          await client.query(
            `INSERT INTO tujimi_handle_history(
               account_id, normalized_handle, handle, state, valid_from, binding_version
             ) VALUES ($1, $2, $2, 'frozen', $3, $4)`,
            [accountId, account.current_handle, input.now, nextVersion],
          );
          nextStatus = 'frozen';
        } else {
          if (!isRecentStrongAuthentication(input.authentication, input.now)) {
            throw domainError('RECENT_STRONG_AUTH_REQUIRED', 403);
          }
          if (input.command.operation === 'recover' && account.status !== 'frozen') {
            throw domainError('CONTRACT_INVALID', 409);
          }
          const changingSubject = currentSubject !== input.command.subjectId;
          if (input.command.operation === 'rebind' && !changingSubject) {
            throw domainError('CONTRACT_INVALID', 400);
          }
          if (changingSubject) {
            await this.bindSubject(client, {
              accountId,
              subjectId: input.command.subjectId,
              bindingVersion: nextVersion,
              now: input.now,
              revokeCurrent: true,
            });
          }
          if (input.command.operation === 'recover') {
            await client.query(
              `UPDATE tujimi_handle_registry
               SET state = 'active', available_after = NULL, updated_at = $2
               WHERE normalized_handle = $1 AND account_id = $3`,
              [account.current_handle, input.now, accountId],
            );
            nextStatus = 'active';
            await client.query(
              `INSERT INTO tujimi_handle_history(
                 account_id, normalized_handle, handle, state, valid_from, binding_version
               ) VALUES ($1, $2, $2, 'active', $3, $4)`,
              [accountId, account.current_handle, input.now, nextVersion],
            );
          }
        }
      }

      if (currentSubject === receiptSubject) {
        await client.query(
          `UPDATE tujimi_subject_bindings SET binding_version = $2
           WHERE account_id = $1 AND status = 'active'`,
          [accountId, nextVersion],
        );
      }
      await client.query(
        `UPDATE tujimi_accounts
         SET status = $2, current_handle = $3, binding_version = $4, updated_at = $5,
             last_renamed_at = CASE WHEN $6 = 'rename' THEN $5 ELSE last_renamed_at END
         WHERE account_id = $1`,
        [accountId, nextStatus, nextHandle, nextVersion, input.now, input.command.operation],
      );
      const receipt = await this.signer.sign({
        accountId,
        handle: nextHandle!,
        status: nextStatus,
        subjectId: receiptSubject,
        bindingVersion: nextVersion,
        operation: input.command.operation,
        now: input.now,
      });
      await client.query(
        `INSERT INTO tujimi_identity_commands(
           account_id, idempotency_key, request_hash, operation, receipt_jwt, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [accountId, input.command.idempotencyKey, hash, input.command.operation, receipt, input.now],
      );
      await client.query(
        `INSERT INTO tujimi_identity_audit(
           event_id, account_id, operation, result, occurred_at, request_id
         ) VALUES ($1, $2, $3, 'succeeded', $4, $5)`,
        [
          `event_${randomUUID()}`,
          accountId,
          input.command.operation,
          input.now,
          input.command.idempotencyKey,
        ],
      );
      await client.query('COMMIT');
      return { receipt, replayed: false };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      const reason = error instanceof TujimiIdentityRegistryError ? error.code : 'SERVICE_UNAVAILABLE';
      await this.auditRejected(client, accountId, input.command, input.now, reason);
      if (error instanceof TujimiIdentityRegistryError) throw error;
      throw domainError('SERVICE_UNAVAILABLE', 503, true);
    } finally {
      client.release();
    }
  }

  async readCurrentReceipt(input: {
    authentication: VerifiedRegistryAccountAuthentication;
    subjectId: string;
    now: string;
  }): Promise<{ receipt: string }> {
    if (!input.subjectId || input.subjectId.length > 256 || !Number.isFinite(Date.parse(input.now))) {
      throw domainError('CONTRACT_INVALID', 400);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // 与号码变更串行化；读取不创建账号、不改号码、不重绑 Subject 或增加版本。
      const accounts = await client.query<AccountRow>(
        `SELECT a.* FROM tujimi_accounts a JOIN tujimi_auth_bindings auth ON auth.account_id = a.account_id
         WHERE auth.issuer = $1 AND auth.subject = $2 AND auth.revoked_at IS NULL FOR SHARE OF a, auth`,
        [input.authentication.issuer, input.authentication.subject],
      );
      const account = accounts.rows[0];
      if (!account) throw domainError('IDENTITY_NOT_FOUND', 404);
      if (account.status === 'closed') throw domainError('ACCOUNT_CLOSED', 410);
      const binding = await client.query<{ subject_id: string }>(
        `SELECT subject_id FROM tujimi_subject_bindings WHERE account_id = $1 AND status = 'active'`,
        [account.account_id],
      );
      if (!account.current_handle || !binding.rows[0]) throw domainError('IDENTITY_NOT_FOUND', 404);
      if (binding.rows[0].subject_id !== input.subjectId) throw domainError('SUBJECT_BINDING_MISMATCH', 403);
      const receipt = await this.signer.sign({
        accountId: account.account_id, handle: account.current_handle,
        status: account.status, subjectId: input.subjectId,
        bindingVersion: Number(account.binding_version), operation: 'refresh', now: input.now,
      });
      await client.query('COMMIT');
      return { receipt };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async exportIdentityData(input: {
    authentication: VerifiedRegistryAccountAuthentication;
    now: string;
  }): Promise<Record<string, unknown>> {
    if (!Number.isFinite(Date.parse(input.now))) throw domainError('CONTRACT_INVALID', 400);
    const accountId = await this.resolveOrCreateAccount(input.authentication, input.now);
    const account = await this.pool.query<AccountRow>(
      'SELECT * FROM tujimi_accounts WHERE account_id = $1',
      [accountId],
    );
    const row = account.rows[0];
    if (!row) throw domainError('AUTHENTICATION_REQUIRED', 401);
    const authBindings = await this.pool.query<{
      issuer: string;
      subject: string;
      verified_at: Date | string;
      revoked_at: Date | string | null;
    }>(
      `SELECT issuer, subject, verified_at, revoked_at FROM tujimi_auth_bindings
       WHERE account_id = $1 ORDER BY verified_at`,
      [accountId],
    );
    const handles = await this.pool.query<{
      handle: string;
      normalized_handle: string;
      state: 'active' | 'frozen' | 'cooldown' | 'released';
      valid_from: Date | string;
      valid_until: Date | string | null;
    }>(
      `SELECT handle, normalized_handle, state, valid_from, valid_until
       FROM tujimi_handle_history WHERE account_id = $1 ORDER BY history_id`,
      [accountId],
    );
    const subjects = await this.pool.query<{
      subject_id: string;
      binding_version: string | number;
      status: 'active' | 'revoked';
      bound_at: Date | string;
      revoked_at: Date | string | null;
    }>(
      `SELECT subject_id, binding_version, status, bound_at, revoked_at
       FROM tujimi_subject_bindings WHERE account_id = $1 ORDER BY binding_id`,
      [accountId],
    );
    const audit = await this.pool.query<{
      event_id: string;
      operation: string;
      result: 'succeeded' | 'rejected';
      occurred_at: Date | string;
      request_id: string | null;
    }>(
      `SELECT event_id, operation, result, occurred_at, request_id
       FROM tujimi_identity_audit WHERE account_id = $1 ORDER BY occurred_at, event_id`,
      [accountId],
    );
    return {
      schema_version: 1,
      exported_at: input.now,
      account: {
        account_id: row.account_id,
        status: row.status,
        created_at: iso(row.created_at),
      },
      auth_bindings: authBindings.rows.map((binding) => ({
        issuer: binding.issuer,
        subject: binding.subject,
        verified_at: iso(binding.verified_at),
        ...(binding.revoked_at ? { revoked_at: iso(binding.revoked_at) } : {}),
      })),
      handle_history: handles.rows.map((lease) => ({
        handle: lease.handle,
        normalized_handle: lease.normalized_handle,
        status: lease.state,
        valid_from: iso(lease.valid_from),
        ...(lease.valid_until ? { valid_until: iso(lease.valid_until) } : {}),
      })),
      subject_bindings: subjects.rows.map((binding) => ({
        subject_id: binding.subject_id,
        binding_version: Number(binding.binding_version),
        status: binding.status,
        bound_at: iso(binding.bound_at),
        ...(binding.revoked_at ? { revoked_at: iso(binding.revoked_at) } : {}),
      })),
      audit_events: audit.rows.map((event) => ({
        event_id: event.event_id,
        operation: event.operation,
        result: event.result,
        at: iso(event.occurred_at),
        ...(event.request_id ? { request_id: event.request_id } : {}),
      })),
    };
  }
}

export function createTujimiRegistryPostgresPool(connectionString: string): Pool {
  if (!/^postgres(?:ql)?:\/\//i.test(connectionString)) {
    throw new Error('兔机米身份登记数据库必须使用 PostgreSQL connection string');
  }
  return new Pool({
    connectionString,
    max: 20,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'tujimi-identity-registry',
  });
}

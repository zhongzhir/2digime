"use strict";
/**
 * V2 模型凭证引导(App Shell only)。
 * - packaged/dev:仅 V2 FileSecretStore + Electron safeStorage,禁止 Legacy 路径;
 * - 未配置凭证时 documentCapability=none(禁止静默 Fake);
 * - API Key 只进加密 SecretStore,不进 model-config.json / 日志 / 命令行。
 */
const fs = require("node:fs");
const path = require("node:path");
const {
  FileSecretStore,
  providerCredentialKey,
} = require("../dist/infrastructure/secret-store");
const {
  createElectronSafeStorageCipherAdapter,
  isElectronSafeStorageAvailable,
} = require("../dist/infrastructure/electron-safe-storage-cipher");
const { chatComplete } = require("../dist/infrastructure/model-http");
const {
  MODEL_CONNECTORS,
  connectorById,
  inferConnectorId,
  normalizeBaseUrl,
  publicConnectorCatalog,
  resolveConnector,
} = require("./model-connectors.cjs");

const DEFAULT_PROVIDER_PRESETS = MODEL_CONNECTORS;

function modelConfigPath(userDataPath) {
  return path.join(userDataPath, "model-config.json");
}

function secretsPath(userDataPath) {
  return path.join(userDataPath, "secrets.v2.json");
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeModelConfig(userDataPath, cfg) {
  fs.mkdirSync(userDataPath, { recursive: true });
  const safe = {
    providerPreset: cfg.providerPreset || "openai-compatible",
    providerId: cfg.providerId || "openai-compatible",
    protocol: cfg.protocol || connectorById(cfg.providerPreset).protocol,
    baseUrl: normalizeBaseUrl(cfg.baseUrl),
    model: String(cfg.model || "").trim(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(modelConfigPath(userDataPath), `${JSON.stringify(safe, null, 2)}\n`, "utf8");
  return safe;
}

function readModelConfig(userDataPath) {
  const parsed = readJsonSafe(modelConfigPath(userDataPath));
  if (!parsed) return null;
  const providerPreset = parsed.providerPreset || inferConnectorId(parsed.baseUrl, parsed.protocol);
  const connector = connectorById(providerPreset);
  return {
    providerPreset,
    providerId: parsed.providerId || connector.providerId,
    protocol: parsed.protocol || connector.protocol,
    baseUrl: normalizeBaseUrl(parsed.baseUrl),
    model: String(parsed.model || "").trim(),
  };
}

function inferPreset(baseUrl) {
  return inferConnectorId(baseUrl, "openai-chat-completions");
}

function hostOf(baseUrl) {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "unknown";
  }
}

function publicStatus(cfg, credentialConfigured, isPackaged, reason, geminiSearchConfigured) {
  return {
    credentialConfigured: !!credentialConfigured,
    needsCredentialSetup: !credentialConfigured,
    geminiSearchConfigured: !!geminiSearchConfigured,
    providerPreset: (cfg && cfg.providerPreset) || "deepseek",
    providerId: (cfg && cfg.providerId) || "openai-compatible",
    protocol: (cfg && cfg.protocol) || connectorById(cfg && cfg.providerPreset).protocol,
    baseUrl: (cfg && cfg.baseUrl) || DEFAULT_PROVIDER_PRESETS.deepseek.baseUrl,
    model: (cfg && cfg.model) || DEFAULT_PROVIDER_PRESETS.deepseek.model,
    modelMeta: credentialConfigured
      ? {
          model: cfg.model,
          baseUrlHost: hostOf(cfg.baseUrl),
          source: isPackaged ? "v2_secret_store_packaged" : "v2_secret_store_dev",
        }
      : null,
    reason: reason || null,
    connectors: publicConnectorCatalog(),
    presets: {
      deepseek: {
        label: DEFAULT_PROVIDER_PRESETS.deepseek.label,
        baseUrl: DEFAULT_PROVIDER_PRESETS.deepseek.baseUrl,
        model: DEFAULT_PROVIDER_PRESETS.deepseek.model,
      },
      "openai-compatible": {
        label: DEFAULT_PROVIDER_PRESETS["openai-compatible"].label,
        baseUrl: "",
        model: "",
      },
    },
  };
}

/**
 * 一次性导入:文件可含 apiKey/baseUrl/model/providerId。
 * 返回导入的元数据(不含 key)。
 */
async function importCredentialOnce(store, userDataPath, importFile) {
  if (!importFile) return null;
  let raw;
  try {
    raw = fs.readFileSync(importFile, "utf8");
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const apiKey = String(parsed.apiKey || "").trim();
  const baseUrl = normalizeBaseUrl(parsed.baseUrl);
  const model = String(parsed.model || "").trim();
  const providerPreset = parsed.providerPreset || inferConnectorId(baseUrl, parsed.protocol);
  const connector = connectorById(providerPreset);
  const providerId = String(parsed.providerId || connector.providerId).trim() || connector.providerId;
  const protocol = parsed.protocol || connector.protocol;
  if (!apiKey || !baseUrl || !model) return null;

  await store.put(providerCredentialKey(providerId), apiKey);
  const geminiApiKey = String(parsed.geminiApiKey || parsed.GEMINI_API_KEY || "").trim();
  if (geminiApiKey) {
    await store.put(providerCredentialKey("gemini-search"), geminiApiKey);
  }
  writeModelConfig(userDataPath, {
    providerPreset,
    providerId,
    protocol,
    baseUrl,
    model,
  });
  return { providerId, baseUrl, model, source: "credential_import" };
}

function createCredentialOps(store, userDataPath, dependencies = {}) {
  const complete = dependencies.chatComplete || chatComplete;

  async function probe(input = {}) {
    const cfg = readModelConfig(userDataPath) || {};
    const resolved = resolveConnector({
      providerPreset: input.providerPreset || cfg.providerPreset,
      protocol: input.protocol || cfg.protocol,
      baseUrl: input.baseUrl || cfg.baseUrl,
      model: input.model || cfg.model,
    });
    const providerId = String(input.providerId || resolved.providerId).trim() || resolved.providerId;
    const apiKeyFromInput = String(input.apiKey || "").trim();
    const apiKey = apiKeyFromInput || (await store.get(providerCredentialKey(providerId)));
    if (!apiKey) throw new Error("请输入 API Key 后再连接");
    if (!resolved.baseUrl || !resolved.model) throw new Error("请填写服务地址与模型名称");
    const result = await complete({
      baseUrl: resolved.baseUrl,
      apiKey,
      model: resolved.model,
      protocol: resolved.protocol,
      messages: [{ role: "user", content: "请只回复一个字：好" }],
      maxTokens: 64,
      temperature: 0,
      timeoutMs: 45_000,
    });
    const text = String(result.text || "").trim();
    if (!text) throw new Error("模型未返回有效内容");
    return {
      ok: true,
      ...resolved,
      providerId,
      baseUrlHost: hostOf(resolved.baseUrl),
      previewChars: text.length,
    };
  }

  return {
    saveCredential: async (input) => {
      const candidate = await probe(input);
      const keyName = providerCredentialKey(candidate.providerId);
      const apiKey = String(input.apiKey || (await store.get(keyName)) || "").trim();
      const oldKey = await store.get(keyName);
      const geminiKeyName = providerCredentialKey("gemini-search");
      const oldGeminiKey = await store.get(geminiKeyName);
      const configFile = modelConfigPath(userDataPath);
      const hadConfigFile = fs.existsSync(configFile);
      const oldConfigText = hadConfigFile ? fs.readFileSync(configFile, "utf8") : null;
      const geminiApiKey = String(input.geminiApiKey || "").trim();
      try {
        await store.put(keyName, apiKey);
        if (geminiApiKey) await store.put(geminiKeyName, geminiApiKey);
        writeModelConfig(userDataPath, candidate);
      } catch (error) {
        if (oldKey) await store.put(keyName, oldKey);
        else await store.delete(keyName);
        if (geminiApiKey) {
          if (oldGeminiKey) await store.put(geminiKeyName, oldGeminiKey);
          else await store.delete(geminiKeyName);
        }
        if (oldConfigText !== null) fs.writeFileSync(configFile, oldConfigText, "utf8");
        else if (fs.existsSync(configFile)) fs.rmSync(configFile);
        throw error;
      }
      return candidate;
    },
    saveGeminiSearchCredential: async (input) => {
      const geminiApiKey = String((input && (input.geminiApiKey || input.apiKey)) || "").trim();
      if (!geminiApiKey) {
        throw new Error("请输入联网搜索密钥后再保存");
      }
      await store.put(providerCredentialKey("gemini-search"), geminiApiKey);
      return { ok: true };
    },
    deleteGeminiSearchCredential: async () => {
      await store.delete(providerCredentialKey("gemini-search"));
      return { ok: true };
    },
    deleteCredential: async (input = {}) => {
      const cfg = readModelConfig(userDataPath);
      const providerId =
        (input && input.providerId) || (cfg && cfg.providerId) || "openai-compatible";
      await store.delete(providerCredentialKey(providerId));
      return { ok: true };
    },
    testConnection: async (input = {}) => probe(input),
  };
}

/**
 * @param {{
 *   safeStorage: import('electron').SafeStorage,
 *   userDataPath: string,
 *   isPackaged: boolean,
 *   allowDevRuntimeFile?: boolean,
 *   cipherOverride?: import('../dist/infrastructure/secret-store').CipherAdapter,
 * }} opts
 */
async function resolveModelConfig(opts) {
  const { safeStorage, userDataPath, isPackaged } = opts;
  if (!opts.cipherOverride && !isElectronSafeStorageAvailable(safeStorage)) {
    const cfg = readModelConfig(userDataPath) || {
      providerPreset: "deepseek",
      providerId: "openai-compatible",
      protocol: DEFAULT_PROVIDER_PRESETS.deepseek.protocol,
      baseUrl: DEFAULT_PROVIDER_PRESETS.deepseek.baseUrl,
      model: DEFAULT_PROVIDER_PRESETS.deepseek.model,
    };
    return {
      ok: false,
      reason: "safeStorage_unavailable",
      documentCapability: "none",
      needsCredentialSetup: true,
      status: publicStatus(cfg, false, isPackaged, "safeStorage_unavailable", false),
    };
  }

  fs.mkdirSync(userDataPath, { recursive: true });
  const cipher = opts.cipherOverride || createElectronSafeStorageCipherAdapter(safeStorage);
  const store = new FileSecretStore({
    filePath: secretsPath(userDataPath),
    cipher,
  });
  const ops = createCredentialOps(store, userDataPath);

  const importFile = process.env.DIGITALME_V2_CREDENTIAL_IMPORT || "";
  if (importFile) {
    await importCredentialOnce(store, userDataPath, importFile);
  }

  if (!isPackaged && opts.allowDevRuntimeFile !== false) {
    const runtimeFile = path.resolve(
      __dirname,
      "..",
      "scripts",
      "_mvp-p14-real-capability-evidence",
      ".runtime-model-credential.json",
    );
    const existingKey = await store.get(providerCredentialKey("openai-compatible"));
    if (!existingKey && fs.existsSync(runtimeFile)) {
      await importCredentialOnce(store, userDataPath, runtimeFile);
    }
  }

  let cfg = readModelConfig(userDataPath);
  if (!cfg || !cfg.baseUrl || !cfg.model) {
    cfg = {
      providerPreset: "deepseek",
      providerId: "openai-compatible",
      protocol: DEFAULT_PROVIDER_PRESETS.deepseek.protocol,
      baseUrl: DEFAULT_PROVIDER_PRESETS.deepseek.baseUrl,
      model: DEFAULT_PROVIDER_PRESETS.deepseek.model,
    };
  }

  const apiKey = await store.get(providerCredentialKey(cfg.providerId));
  const geminiStored = String((await store.get(providerCredentialKey("gemini-search"))) || "").trim();
  const geminiEnv = String(process.env.GEMINI_API_KEY || "").trim();
  let geminiSearchApiKey = geminiStored || null;
  if (!geminiSearchApiKey && geminiEnv) {
    geminiSearchApiKey = geminiEnv;
    if (!isPackaged) {
      await store.put(providerCredentialKey("gemini-search"), geminiEnv);
    }
  }
  const geminiSearchModel =
    String(process.env.GEMINI_SEARCH_MODEL || process.env.GEMINI_MODEL || "").trim() || null;
  if (!apiKey) {
    return {
      ok: false,
      reason: "no_model_credential",
      documentCapability: "none",
      needsCredentialSetup: true,
      status: publicStatus(cfg, false, isPackaged, "no_model_credential", !!geminiSearchApiKey),
      secrets: store.accessor(),
      geminiSearchApiKey,
      geminiSearchModel,
      ...ops,
    };
  }

  return {
    ok: true,
    documentCapability: "openai-compatible",
    openaiCompatible: {
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      providerId: cfg.providerId,
      protocol: cfg.protocol,
      displayName: "对话模型",
      timeoutMs: 600_000,
    },
    secrets: store.accessor(),
    geminiSearchApiKey,
    geminiSearchModel,
    modelMeta: {
      model: cfg.model,
      baseUrlHost: hostOf(cfg.baseUrl),
      source: isPackaged ? "v2_secret_store_packaged" : "v2_secret_store_dev",
    },
    status: publicStatus(cfg, true, isPackaged, null, !!geminiSearchApiKey),
    needsCredentialSetup: false,
    ...ops,
  };
}

/** @deprecated 兼容旧名 */
async function resolveDevModelConfig(opts) {
  const { app } = require("electron");
  return resolveModelConfig({
    safeStorage: opts.safeStorage,
    userDataPath: opts.userDataPath || app.getPath("userData"),
    isPackaged: !!(opts.isPackaged ?? require("electron").app.isPackaged),
    allowDevRuntimeFile: opts.allowDevRuntimeFile,
  });
}

function publicModelConnectionError(error) {
  const kind = error && typeof error.kind === "string" ? error.kind : "unknown";
  const status = error && Number.isFinite(error.status) ? error.status : undefined;
  let message = "连接失败，请检查设置后重试";
  let field = null;
  if (kind === "unauthorized") {
    message = "API Key 无效或无权使用该服务";
    field = "apiKey";
  } else if (kind === "rate_limited") {
    message = "请求过于频繁或账户额度不足，请稍后重试";
  } else if (kind === "timeout") {
    message = "连接超时，请检查网络和服务地址";
    field = "baseUrl";
  } else if (kind === "network") {
    message = "无法访问服务，请检查网络和服务地址";
    field = "baseUrl";
  } else if (kind === "server_error") {
    message = "模型服务暂时不可用，请稍后重试";
  } else if (kind === "bad_request" && (status === 404 || status === 405)) {
    message = "协议与服务地址不匹配，请检查所选服务类型和地址";
    field = "baseUrl";
  } else if (kind === "bad_request") {
    message = "模型名称、协议或账户权限不匹配";
    field = "model";
  } else if (kind === "bad_response") {
    message = "服务已响应，但返回格式与所选协议不匹配";
    field = "baseUrl";
  } else if (error && typeof error.message === "string") {
    if (/API Key|密钥/i.test(error.message)) {
      message = "请输入有效的 API Key";
      field = "apiKey";
    } else if (/服务地址|模型名称/.test(error.message)) {
      message = error.message;
    }
  }
  return {
    kind,
    ...(status !== undefined ? { status } : {}),
    message,
    ...(field ? { field } : {}),
  };
}

module.exports = {
  resolveModelConfig,
  resolveDevModelConfig,
  writeModelConfig,
  readModelConfig,
  createCredentialOps,
  publicStatus,
  publicModelConnectionError,
  secretsPath,
  modelConfigPath,
  DEFAULT_PROVIDER_PRESETS,
};

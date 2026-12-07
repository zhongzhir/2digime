"use strict";
/**
 * Electron main — 仅命令路由、窗口、文件对话框、文件夹揭示、模型凭证设置。
 * packaged 与 dev 共用本入口与同一领域运行链(无 packaged 专用业务分支)。
 * 未配置真实模型时不注册 Fake Adapter。
 */
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu } = require("electron");
const { externalWindowOpenDecision } = require("./external-links.cjs");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { installApplicationMenu } = require("./app-menu.cjs");
const { loadBrand, publicBrandView } = require("./brand.cjs");
const { version: APP_VERSION } = require("../package.json");
/** Brand Kit：官方默认 digitalme-v2；白标用独立 userDataDirName，避免串读用户数据。 */
const RUNTIME_BRAND = loadBrand();
const DISPLAY_NAME = RUNTIME_BRAND.productName || "兔机米";
const USER_DATA_DIR_NAME = RUNTIME_BRAND.userDataDirName || "digitalme-v2";
app.setName(DISPLAY_NAME);
const {
  ensureDefaultPackageAttached: ensureDefaultPackageAttachedCore,
  sanitizeCommandError,
  USER_FACING_ATTACH_FAILED,
} = require("./default-package.cjs");

function isElectronTestHarness() {
  return !app.isPackaged && process.env.DIGITALME_V2_ELECTRON_TEST === "1";
}

if (process.env.DIGITALME_V2_USER_DATA) {
  app.setPath("userData", process.env.DIGITALME_V2_USER_DATA);
} else {
  app.setPath("userData", path.join(app.getPath("appData"), USER_DATA_DIR_NAME));
}
// Windows 的"文档"来自系统已知文件夹，不跟随 HOME/USERPROFILE；隔离运行时项目目录必须落在 DIGITALME_V2_HOME 下。
if (process.env.DIGITALME_V2_HOME) {
  const isolatedDocuments = path.join(process.env.DIGITALME_V2_HOME, "Documents");
  fs.mkdirSync(isolatedDocuments, { recursive: true });
  app.setPath("documents", isolatedDocuments);
}
if (isElectronTestHarness()) {
  app.commandLine.appendSwitch("disable-gpu");
  app.commandLine.appendSwitch("disable-dev-shm-usage");
}

/** @type {import('../dist/runtime/digitalme-runtime').DigitalMeRuntime | null} */
let runtime = null;
/** @type {import('../dist/runtime/commands').CommandBus | null} */
let bus = null;
/** @type {BrowserWindow | null} */
let mainWindow = null;
const activeTalkAborts = new Set();
const pendingFolderAccess = new Map();
let activeTalkProgressRequestId = "";
function currentTalkTurnSignal() {
  try {
    const mod = require(path.join(__dirname, "..", "dist", "intelligence", "service.js"));
    return typeof mod.currentTalkTurnSignal === "function" ? mod.currentTalkTurnSignal() : null;
  } catch {
    return null;
  }
}

function dismissFolderAccess() {
  for (const finish of pendingFolderAccess.values()) {
    try {
      finish(false, true);
    } catch {
      /* ignore */
    }
  }
  pendingFolderAccess.clear();
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (win) win.webContents.send("shell:folder-access-dismiss");
}

function askFolderAccessInPage(folderPath, label) {
  const signal = currentTalkTurnSignal();
  if (signal && signal.aborted) {
    const reason = signal.reason;
    if (reason instanceof Error) throw reason;
    return Promise.resolve(false);
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!win) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    let settled = false;
    const finish = (allowed, aborted) => {
      if (settled) return;
      settled = true;
      pendingFolderAccess.delete(id);
      if (signal) signal.removeEventListener("abort", onAbort);
      if (aborted) {
        const reason = signal && signal.reason;
        reject(reason instanceof Error ? reason : Object.assign(new Error("已取消。"), { name: "TalkCancelled" }));
        return;
      }
      resolve(allowed === true);
    };
    const onAbort = () => finish(false, true);
    pendingFolderAccess.set(id, finish);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    if (activeTalkProgressRequestId) {
      win.webContents.send("shell:capability-progress", {
        surface: "talk",
        requestId: activeTalkProgressRequestId,
        stage: "waiting_permission",
        elapsedMs: 0,
      });
    }
    win.webContents.send("shell:folder-access", { id, path: folderPath, label: label || folderPath });
  });
}
/** @type {(() => void) | null} */
let unsubscribe = null;
/** @type {null | ((input: any) => Promise<any>)} */
let saveCredential = null;
/** @type {null | ((input?: any) => Promise<any>)} */
let deleteCredential = null;
/** @type {null | ((input: any) => Promise<any>)} */
let saveGeminiSearchCredential = null;
/** @type {null | (() => Promise<any>)} */
let deleteGeminiSearchCredential = null;
/** @type {null | ((input?: any) => Promise<any>)} */
let testConnection = null;
/** @type {{ modelReady: boolean, modelMeta: any, needsCredentialSetup: boolean, status: any, isPackaged: boolean, buildMeta: any } | null} */
let lastBootInfo = null;
/** 外部专业能力是否已经过真实可达性验证（本进程内）。 */
let remoteReachabilityVerified = false;

const COMMAND_NAMES = new Set([
  "subject.createPackage",
  "subject.openPackage",
  "subject.getOverview",
  "subject.confirmExperience",
  "subject.respondToLearning",
  "subject.captureInput",
  "subject.importMaterial",
  "subject.removeMaterial",
  "work.submitTask",
  "work.delegateTask",
  "work.retryTask",
  "work.reviseArtifact",
  "work.cancelJob",
  "work.getTask",
  "work.listTasks",
  "work.converse",
  "artifact.getContent",
  "artifact.saveEdit",
  "artifact.export",
  "artifact.revealInFolder",
  "capability.list",
  "collab.interact",
  "subject.communicate",
  "digitalSelf",
  "talk",
  "content",
]);

/** @type {{ enabled: boolean, path: 'managed' | 'byok' }} */
let webDiscoveryState = { enabled: true, path: "managed" };
/** @type {{ path: 'managed' | 'byok' }} */
let aiCapabilityState = { path: "managed" };
let managedAiRuntime = { gatewayUrl: "", installToken: "", ready: false };

function resolveAppRoot() {
  return path.resolve(__dirname, "..");
}

function buildBootInfo(model, appRoot, remoteCapabilityStatus) {
  const managedReady = managedAiRuntime.ready === true;
  const aiPath = aiCapabilityState.path === "byok" ? "byok" : "managed";
  const status = model.status || {
    credentialConfigured: model.ok === true,
    needsCredentialSetup: model.ok !== true,
    modelMeta: model.modelMeta || null,
  };
  const { readMode } = require("./institution-adapter.cjs");
  const institution = readMode(app.getPath("userData"));
  return {
    appVersion: APP_VERSION,
    modelReady: managedReady || model.ok === true,
    modelMeta:
      managedReady && aiPath === "managed"
        ? { model: "兔机米提供", baseUrlHost: "", source: "managed" }
        : model.modelMeta || null,
    needsCredentialSetup: managedReady ? false : !!model.needsCredentialSetup || model.ok !== true,
    isPackaged: app.isPackaged,
    electronTest: isElectronTestHarness(),
    buildMeta: loadBuildMeta(appRoot),
    status: {
      ...status,
      needsCredentialSetup: managedReady ? false : !!status.needsCredentialSetup,
      webDiscoveryEnabled: webDiscoveryState.enabled !== false,
      webDiscoveryPath: webDiscoveryState.path === "byok" ? "byok" : "managed",
      aiCapabilityPath: aiPath,
      aiService: aiPath === "byok" ? "byok" : "managed",
    },
    remoteCapability: remoteCapabilityStatus || null,
    institution: {
      enabled: Boolean(institution.enabled),
      organizationName: institution.organizationName || null,
      institutionUserId: institution.institutionUserId || null,
      // never expose virtual key / master key in boot info
      gatewayHost: (() => {
        try {
          return institution.gatewayBaseUrl ? new URL(institution.gatewayBaseUrl).host : null;
        } catch {
          return null;
        }
      })(),
    },
    brand: publicBrandView(RUNTIME_BRAND),
  };
}

async function bootstrapRuntime() {
  const appRoot = resolveAppRoot();
  const {
    createDigitalMeRuntime,
  } = require(path.join(appRoot, "dist", "runtime", "digitalme-runtime"));
  const { createCommandBus } = require(path.join(appRoot, "dist", "runtime", "command-bus"));
  const { resolveModelConfig } = require(path.join(__dirname, "bootstrap-secrets.cjs"));
  let identityCipher = null;
  try {
    const {
      createElectronSafeStorageCipherAdapter,
      isElectronSafeStorageAvailable,
    } = require(path.join(appRoot, "dist", "infrastructure", "electron-safe-storage-cipher"));
    const { setCommCipher } = require(path.join(
      appRoot,
      "dist",
      "subject-comm",
      "transport-factory",
    ));
    if (isElectronSafeStorageAvailable(safeStorage)) {
      identityCipher = createElectronSafeStorageCipherAdapter(safeStorage);
      setCommCipher(identityCipher);
    }
  } catch {
    /* 通信密钥适配可选 */
  }

  const model = await resolveModelConfig({
    safeStorage,
    userDataPath: app.getPath("userData"),
    isPackaged: app.isPackaged,
    allowDevRuntimeFile: process.env.DIGITALME_V2_ALLOW_DEV_CREDENTIAL === "1",
    // 隔离的 Electron UI 测试不依赖宿主机钥匙串；正式产品始终使用 safeStorage。
    ...(isElectronTestHarness()
      ? {
          cipherOverride: require(path.join(
            appRoot,
            "dist",
            "infrastructure",
            "secret-store",
          )).createAesGcmCipherAdapter(Buffer.alloc(32, 41)),
        }
      : {}),
  });

  const userDataPath = app.getPath("userData");
  const {
    readWebDiscoveryPreference,
  } = require(path.join(appRoot, "dist", "capability", "web-discovery-preference"));
  const {
    readOrCreateInstallCapabilityToken,
  } = require(path.join(appRoot, "dist", "capability", "install-capability-token"));
  const webPref = await readWebDiscoveryPreference(userDataPath);
  webDiscoveryState = webPref;
  const installToken = await readOrCreateInstallCapabilityToken(userDataPath);
  const allowManagedGateway = !(isElectronTestHarness() && process.env.DIGITALME_V2_OPEN_WEB_DISCOVERY !== "1");
  const webDiscoveryGatewayUrl = allowManagedGateway
    ? String(process.env.DIGITALME_WEB_DISCOVERY_URL || RUNTIME_BRAND.webDiscoveryGatewayUrl || "").trim()
    : "";
  const webDiscoveryRuntime = {
    webDiscoveryEnabled: webPref.enabled !== false,
    webDiscoveryPath: webPref.path === "byok" ? "byok" : "managed",
    ...(webDiscoveryGatewayUrl ? { webDiscoveryGatewayUrl } : {}),
    ...(installToken ? { webDiscoveryInstallToken: installToken } : {}),
  };

  const {
    readOrMigrateAiCapabilityPreference,
  } = require(path.join(appRoot, "dist", "capability", "ai-capability-preference"));
  const aiPref = await readOrMigrateAiCapabilityPreference(userDataPath, {
    hasByokKey: model.ok === true,
  });
  aiCapabilityState = aiPref;
  const allowManagedAi = !(
    isElectronTestHarness() && process.env.DIGITALME_V2_OPEN_MANAGED_AI !== "1"
  );
  const aiGatewayUrl = allowManagedAi
    ? String(
        process.env.DIGITALME_AI_GATEWAY_URL ||
          process.env.DIGITALME_WEB_DISCOVERY_URL ||
          RUNTIME_BRAND.webDiscoveryGatewayUrl ||
          "",
      ).trim()
    : "";
  const useManagedAi = aiPref.path === "managed" && !!aiGatewayUrl && !!installToken;
  let managedComplete = null;
  if (useManagedAi) {
    const { createManagedAiChatComplete } = require(path.join(
      appRoot,
      "dist",
      "capability",
      "managed-ai-client",
    ));
    managedComplete = createManagedAiChatComplete({
      gatewayUrl: aiGatewayUrl,
      installToken,
    });
  }
  managedAiRuntime = {
    gatewayUrl: aiGatewayUrl,
    installToken: installToken || "",
    ready: useManagedAi,
  };
  const managedOpenaiCompatible = useManagedAi
    ? {
        baseUrl: aiGatewayUrl,
        model: "managed-ai",
        providerId: "managed-ai",
        displayName: "兔机米提供",
        timeoutMs: 600000,
        complete: managedComplete,
      }
    : null;

  saveCredential = typeof model.saveCredential === "function" ? model.saveCredential : null;
  deleteCredential = typeof model.deleteCredential === "function" ? model.deleteCredential : null;
  saveGeminiSearchCredential =
    typeof model.saveGeminiSearchCredential === "function" ? model.saveGeminiSearchCredential : null;
  deleteGeminiSearchCredential =
    typeof model.deleteGeminiSearchCredential === "function"
      ? model.deleteGeminiSearchCredential
      : null;
  testConnection = typeof model.testConnection === "function" ? model.testConnection : null;

  // App Shell:仅真实模型或无能力。禁止注册 Fake / both。
  // P2.2:有模型时注册真实 code-analysis;无模型时 needs_setup(无本地替代)。
  // 确定性 Adapter 仅显式 DIGITALME_V2_P21_DETERMINISTIC=1 时用于工程回退。
  const forceDeterministic = process.env.DIGITALME_V2_P21_DETERMINISTIC === "1";
  const codeAnalysisCapability =
    useManagedAi || model.documentCapability === "openai-compatible"
      ? "openai-compatible"
      : forceDeterministic
        ? "deterministic"
        : "needs_setup";

  // 仅 UX 专项验收(未打包)可启用 Fake 文档能力;产品路径仍禁止 Fake。
  const uxAcceptanceFake = !app.isPackaged && process.env.DIGITALME_V2_UX_ACCEPTANCE === "1";

  // 外部专业能力：优先已保存配置；环境变量仅开发覆盖；停用则不注册。
  const {
    readRemoteCapabilityConfig,
    resolveResearchBaseUrl,
    publicRemoteCapabilityStatus,
  } = require(path.join(__dirname, "bootstrap-remote-capability.cjs"));
  const savedRemote = readRemoteCapabilityConfig(userDataPath);
  const resolvedRemote = resolveResearchBaseUrl(userDataPath);
  let a2aRemoteCapability = undefined;
  let remoteRegistered = false;
  // 每次重建运行时：未做本轮探测前不得冒充可用
  remoteReachabilityVerified = false;
  let remoteConnectionState = "disconnected";
  if (resolvedRemote.enabled && resolvedRemote.baseUrl) {
    try {
      const {
        buildResearchEndpointPolicy,
        assertEndpointPolicyShape,
      } = require(path.join(appRoot, "dist", "capability", "remote-endpoint-policy"));
      const endpoint = buildResearchEndpointPolicy({ baseUrl: resolvedRemote.baseUrl });
      assertEndpointPolicyShape(endpoint);
      a2aRemoteCapability = {
        endpoint,
        pollIntervalMs: 200,
      };
      remoteRegistered = true;
      remoteConnectionState = "configured_unverified";
    } catch (err) {
      console.warn("[digitalme] external capability not registered:", err && err.message);
      remoteRegistered = false;
      remoteConnectionState = "unreachable";
      a2aRemoteCapability = undefined;
    }
  } else if (savedRemote.enabled && savedRemote.baseUrl) {
    remoteConnectionState = "configured_unverified";
  }

  const {
    applyOwnerScenarioPatch,
  } = require(path.join(__dirname, "owner-scenario-env.cjs"));

  const options = applyOwnerScenarioPatch(
    uxAcceptanceFake
      ? {
          documentCapability: "fake",
          registerOpenAiStub: false,
          codeAnalysisCapability: "needs_setup",
          ...(a2aRemoteCapability ? { a2aRemoteCapability } : {}),
          ...webDiscoveryRuntime,
        }
      : useManagedAi && managedOpenaiCompatible
        ? {
            documentCapability: "openai-compatible",
            openaiCompatible: managedOpenaiCompatible,
            ...(model.secrets ? { secrets: model.secrets } : {}),
            registerOpenAiStub: false,
            codeAnalysisCapability,
            ...(model.geminiSearchApiKey ? { geminiSearchApiKey: model.geminiSearchApiKey } : {}),
            ...(model.geminiSearchModel ? { geminiSearchModel: model.geminiSearchModel } : {}),
            ...(a2aRemoteCapability ? { a2aRemoteCapability } : {}),
            acquiredCodingCapability: {
              runtimeRoot: path.join(userDataPath, "runtimes"),
              connection: managedOpenaiCompatible,
            },
            ...webDiscoveryRuntime,
          }
      : model.documentCapability === "openai-compatible"
        ? {
            documentCapability: "openai-compatible",
            openaiCompatible: model.openaiCompatible,
            secrets: model.secrets,
            registerOpenAiStub: false,
            codeAnalysisCapability,
            ...(model.geminiSearchApiKey ? { geminiSearchApiKey: model.geminiSearchApiKey } : {}),
            ...(model.geminiSearchModel ? { geminiSearchModel: model.geminiSearchModel } : {}),
            ...(a2aRemoteCapability ? { a2aRemoteCapability } : {}),
            acquiredCodingCapability: {
              runtimeRoot: path.join(userDataPath, "runtimes"),
              connection: model.openaiCompatible,
            },
            ...webDiscoveryRuntime,
          }
        : {
            documentCapability: "none",
            registerOpenAiStub: false,
            ...(model.secrets ? { secrets: model.secrets } : {}),
            ...(model.geminiSearchApiKey ? { geminiSearchApiKey: model.geminiSearchApiKey } : {}),
            ...(model.geminiSearchModel ? { geminiSearchModel: model.geminiSearchModel } : {}),
            codeAnalysisCapability,
            ...(a2aRemoteCapability ? { a2aRemoteCapability } : {}),
            ...webDiscoveryRuntime,
          },
  );
  // Development-only, quote-only Sandbox merchant connection. The merchant
  // secret remains in its isolated process; packaged builds never read it.
  if (!app.isPackaged && process.env.DIGITALME_PAYPAL_SANDBOX_QUOTE === "1") {
    const quoteConnectionFile = path.join(appRoot, "build", "local-services", "payment-sandbox", "paypal", "merchant-quote-listener.json");
    try {
      const connection = JSON.parse(fs.readFileSync(quoteConnectionFile, "utf8"));
      if (connection.trust?.environment !== "sandbox" || connection.trust?.provider !== "paypal" ||
          connection.trust?.merchantId !== "K3ATWE8U9PWVQ" ||
          connection.trust?.publicKeys?.length !== 1 ||
          connection.trust.publicKeys[0]?.kid !== "i6OqIkTfchzcm6d2WKMp8qFkBYDPCjVv7WQFydNSsHs") {
        throw new Error("sandbox_quote:merchant_key_mismatch");
      }
      if (!Number.isSafeInteger(connection.pid) || connection.pid <= 0) throw new Error("sandbox_quote:listener_missing");
      try { process.kill(connection.pid, 0); }
      catch {
        fs.rmSync(quoteConnectionFile, { force: true });
        throw new Error("sandbox_quote:listener_stopped");
      }
      if (process.env.DIGITALME_PAYPAL_SANDBOX_PURCHASE !== "1") {
        delete connection.purchaseUrl;
        delete connection.statusUrl;
        delete connection.refundUrl;
        delete connection.refundStatusUrl;
      }
      options.paypalSandboxQuoteConnection = connection;
    } catch {
      console.warn("[digitalme] PayPal Sandbox 报价服务未连接");
    }
  }
  const consumerIssuer = String(
    process.env.DIGITALME_TUJIMI_OIDC_ISSUER || process.env.DIGITALME_AUTH0_ISSUER || "",
  ).trim();
  const consumerClientId = String(
    process.env.DIGITALME_TUJIMI_OIDC_CLIENT_ID || process.env.DIGITALME_AUTH0_CLIENT_ID || "",
  ).trim();
  const registryUrl = String(process.env.DIGITALME_TUJIMI_REGISTRY_URL || "").trim();
  const receiptIssuer = String(process.env.DIGITALME_TUJIMI_RECEIPT_ISSUER || "").trim();
  const receiptAudience = String(
    process.env.DIGITALME_TUJIMI_RECEIPT_AUDIENCE || "digitalme-desktop",
  ).trim();
  const receiptJwksJson = String(process.env.DIGITALME_TUJIMI_RECEIPT_JWKS_JSON || "").trim();
  const identityRequested = [
    consumerIssuer,
    consumerClientId,
    registryUrl,
    receiptIssuer,
    receiptJwksJson,
  ].some(Boolean);
  if (identityRequested) {
    if (!identityCipher && isElectronTestHarness()) {
      const { createAesGcmCipherAdapter } = require(path.join(
        appRoot,
        "dist",
        "infrastructure",
        "secret-store",
      ));
      identityCipher = createAesGcmCipherAdapter(Buffer.alloc(32, 61));
      require(path.join(appRoot, "dist", "subject-comm", "transport-factory")).setCommCipher(identityCipher);
    }
    if (!identityCipher) throw new Error("兔机米账号开发沙箱需要可用的系统安全存储");
    if (!consumerIssuer || !consumerClientId || !registryUrl || !receiptIssuer || !receiptJwksJson) {
      throw new Error("兔机米账号开发沙箱配置不完整");
    }
    const {
      createTujimiIdentityDesktopClientFactory,
      parseTrustedReceiptJwks,
    } = require(path.join(appRoot, "dist", "identity", "tujimi-identity-desktop"));
    options.tujimiIdentityClientFactory = createTujimiIdentityDesktopClientFactory({
      cipher: identityCipher,
      configuration: {
        environment: "development_sandbox",
        contactsEnabled: process.env.DIGITALME_TUJIMI_CONTACTS_ENABLED === "1",
        provider: {
          id: "auth0-owner-development-consumer",
          displayName: "Auth0 合成账号开发沙箱",
          issuer: consumerIssuer,
          clientId: consumerClientId,
          redirectUri: String(
            process.env.DIGITALME_TUJIMI_OIDC_REDIRECT_URI ||
              "http://127.0.0.1:43121/callback",
          ).trim(),
          scopes: ["openid", "profile"],
          clientAuthentication: { method: "none" },
          securityProfile: "oidc-code-pkce",
          allowLoopbackRedirect: true,
          // 源码开发门可使用本机标准 OIDC Provider；安装包继续要求 HTTPS issuer。
          allowInsecureLoopback: !app.isPackaged,
          audience: String(
            process.env.DIGITALME_TUJIMI_OIDC_AUDIENCE ||
              "https://identity.tujimi.example/registry",
          ).trim(),
        },
        registry: {
          baseUrl: registryUrl,
          expectedReceiptIssuer: receiptIssuer,
          expectedReceiptAudience: receiptAudience,
          trustedReceiptPublicKeys: parseTrustedReceiptJwks(receiptJwksJson),
          allowInsecureLoopback: true,
        },
      },
    });
  }
  if (process.env.DIGITALME_V2_DIGITAL_SELF_STUB === "1") {
    const stub = require(path.join(__dirname, "digital-self-test-stub.cjs"));
    options.digitalSelfChat = stub.chat;
  } else if (process.env.DIGITALME_V2_DIGITAL_SELF_TRACE_DIR && model.ok && model.openaiCompatible && model.secrets) {
    const traceDir = process.env.DIGITALME_V2_DIGITAL_SELF_TRACE_DIR;
    fs.mkdirSync(traceDir, { recursive: true });
    const { chatComplete } = require(path.join(appRoot, "dist", "infrastructure", "model-http"));
    const { providerCredentialKey } = require(path.join(
      appRoot,
      "dist",
      "infrastructure",
      "secret-store",
    ));
    const cfg = model.openaiCompatible;
    let dsTraceSeq = 0;
    options.digitalSelfChat = async ({ messages }) => {
      const apiKey = await model.secrets.get(
        providerCredentialKey(cfg.providerId || "openai-compatible"),
      );
      const result = await chatComplete({
        messages,
        baseUrl: cfg.baseUrl,
        apiKey,
        model: cfg.model,
        ...(cfg.protocol ? { protocol: cfg.protocol } : {}),
        temperature: 0.2,
        responseFormat: { type: "json_object" },
        timeoutMs: 180000,
      });
      dsTraceSeq += 1;
      let host = "unknown";
      try {
        host = new URL(cfg.baseUrl).host;
      } catch {
        /* ignore */
      }
      fs.writeFileSync(
        path.join(traceDir, `raw-${String(dsTraceSeq).padStart(2, "0")}.json`),
        `${JSON.stringify(
          {
            stub: false,
            kind: "digital-self",
            model: cfg.model,
            providerHost: host,
            at: new Date().toISOString(),
            messages: messages.map((m) => ({
              role: m.role,
              content: m.content,
            })),
            text: result.text,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      return { text: result.text };
    };
  }
  if (process.env.DIGITALME_V2_TALK_STUB === "1") {
    const talkStub = require(path.join(__dirname, "talk-test-stub.cjs"));
    options.talkChat = talkStub.chat;
  } else if (process.env.DIGITALME_V2_TALK_TRACE_DIR && model.ok && model.openaiCompatible && model.secrets) {
    const talkTraceDir = process.env.DIGITALME_V2_TALK_TRACE_DIR;
    fs.mkdirSync(talkTraceDir, { recursive: true });
    const { chatComplete } = require(path.join(appRoot, "dist", "infrastructure", "model-http"));
    const { providerCredentialKey } = require(path.join(
      appRoot,
      "dist",
      "infrastructure",
      "secret-store",
    ));
    const cfg = model.openaiCompatible;
    let talkTraceSeq = 0;
    options.talkChat = async ({ messages, tools, signal, timeoutMs }) => {
      const apiKey = await model.secrets.get(
        providerCredentialKey(cfg.providerId || "openai-compatible"),
      );
      const result = await chatComplete({
        messages,
        baseUrl: cfg.baseUrl,
        apiKey,
        model: cfg.model,
        ...(cfg.protocol ? { protocol: cfg.protocol } : {}),
        temperature: 0.2,
        timeoutMs: typeof timeoutMs === "number" && Number.isFinite(timeoutMs) ? timeoutMs : (cfg.timeoutMs || 600000),
        ...(signal ? { signal } : {}),
        ...(tools && tools.length ? { tools, toolChoice: "auto" } : {}),
      });
      talkTraceSeq += 1;
      let host = "unknown";
      try {
        host = new URL(cfg.baseUrl).host;
      } catch {
        /* ignore */
      }
      const last = messages[messages.length - 1] || {};
      fs.writeFileSync(
        path.join(talkTraceDir, `raw-${String(talkTraceSeq).padStart(2, "0")}.json`),
        `${JSON.stringify(
          {
            stub: false,
            kind: "talk",
            lastRole: last.role || null,
            model: cfg.model,
            providerHost: host,
            at: new Date().toISOString(),
            tools: (tools || []).map((t) => t.function && t.function.name).filter(Boolean),
            messages: messages.map((m) => ({
              role: m.role,
              content: m.content,
              ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
              ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
            })),
            text: result.text,
            toolCalls: result.toolCalls || [],
            finishReason: result.finishReason || null,
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      return {
        text: result.text,
        ...(result.toolCalls && result.toolCalls.length
          ? {
              toolCalls: result.toolCalls.map((call) => ({
                id: call.id,
                name: call.function.name,
                arguments: call.function.arguments,
              })),
            }
          : {}),
      };
    };
  }

  options.autonomousCollabReceive = true;
  options.capabilityEventSink = (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("shell:capability-progress", event);
    }
  };
  options.requestFolderAccess = isElectronTestHarness()
    ? async () => false
    : async ({ path: folderPath, label }) => askFolderAccessInPage(folderPath, label);
  runtime = createDigitalMeRuntime(options);
  bus = createCommandBus(runtime);
  unsubscribe = runtime.eventBus.subscribe((event) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("domain:event", event);
    }
  });
  const remoteStatus = publicRemoteCapabilityStatus({
    saved: savedRemote,
    resolved: resolvedRemote,
    registered: remoteRegistered,
    connectionState: remoteConnectionState,
    reachabilityVerified: remoteReachabilityVerified,
  });
  lastBootInfo = buildBootInfo(model, appRoot, remoteStatus);
  return lastBootInfo;
}

async function ensureDefaultPackageAttached() {
  if (!runtime) return { ok: false, reason: "no_runtime" };
  const result = await ensureDefaultPackageAttachedCore({
    runtime,
    userDataPath: app.getPath("userData"),
  });
  if (!result.ok) {
    console.error("[digitalme] ensureDefaultPackageAttached failed:", result.reason);
  }
  return result;
}

const PACKAGE_BOOTSTRAP_COMMANDS = new Set([
  "subject.createPackage",
  "subject.openPackage",
  "capability.list",
]);

async function ensurePackageBeforeCommand(name) {
  if (PACKAGE_BOOTSTRAP_COMMANDS.has(name)) return;
  if (runtime && typeof runtime.isPackageAttached === "function" && runtime.isPackageAttached()) {
    return;
  }
  const ensured = await ensureDefaultPackageAttached();
  if (!ensured.ok) {
    throw Object.assign(new Error(USER_FACING_ATTACH_FAILED), {
      code: "PACKAGE_ATTACH_FAILED",
    });
  }
}

function loadBuildMeta(appRoot) {
  try {
    return JSON.parse(
      require("node:fs").readFileSync(path.join(appRoot, "build-meta.json"), "utf8"),
    );
  } catch {
    return null;
  }
}

/** 测试窗口允许 Playwright 在页面里 evaluate；产品路径仍用严格 CSP。 */
function rendererIndexUrl() {
  const rendererDir = path.join(__dirname, "renderer");
  const indexPath = path.join(rendererDir, "index.html");
  if (!isElectronTestHarness()) {
    return pathToFileURL(indexPath).href;
  }
  let html = fs.readFileSync(indexPath, "utf8");
  html = html.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'");
  html = html.replace(/(href|src)="([^"]+\.(?:css|js))"/g, (_m, attr, file) => {
    return `${attr}="${pathToFileURL(path.join(rendererDir, file)).href}"`;
  });
  const patched = path.join(app.getPath("userData"), "index.electron-test.html");
  fs.writeFileSync(patched, html, "utf8");
  return pathToFileURL(patched).href;
}

function createWindow(bootInfo) {
  mainWindow = new BrowserWindow({
    width: isElectronTestHarness() ? 720 : 1180,
    height: isElectronTestHarness() ? 820 : 820,
    minWidth: isElectronTestHarness() ? 640 : 880,
    minHeight: 640,
    title: DISPLAY_NAME,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const indexHtml = rendererIndexUrl();
  mainWindow.loadURL(indexHtml);
  mainWindow.webContents.setWindowOpenHandler(({ url }) =>
    externalWindowOpenDecision(url, (externalUrl) => shell.openExternal(externalUrl)),
  );
  mainWindow.webContents.on("did-finish-load", () => {
    mainWindow.webContents.send("shell:boot", bootInfo || lastBootInfo);
  });
  mainWindow.webContents.on("context-menu", (_evt, params) => {
    if (!params.isEditable) return;
    const menu = Menu.buildFromTemplate([
      { role: "cut", label: "剪切", enabled: params.editFlags.canCut },
      { role: "copy", label: "复制", enabled: params.editFlags.canCopy },
      { role: "paste", label: "粘贴", enabled: params.editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll", label: "全选", enabled: params.editFlags.canSelectAll },
    ]);
    menu.popup({ window: mainWindow });
  });
  return mainWindow;
}

async function rebootstrapAndNotify() {
  if (unsubscribe) unsubscribe();
  if (runtime) await runtime.stop();
  const boot = await bootstrapRuntime();
  // 重建 Runtime 后必须幂等重新挂载默认 Subject 包。旧 Work Runtime 不再随包启动。
  await ensureDefaultPackageAttached();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("shell:boot", boot);
  }
  return boot;
}

function registerIpc() {
  ipcMain.handle("command:invoke", async (_evt, name, input) => {
    if (!bus || !runtime) {
      throw Object.assign(new Error(USER_FACING_ATTACH_FAILED), { code: "RUNTIME_NOT_READY" });
    }
    if (!COMMAND_NAMES.has(name)) throw new Error(`command not exposed: ${name}`);

    try {
      await ensurePackageBeforeCommand(name);

      if (
        (name === "work.submitTask" ||
          name === "work.retryTask" ||
          name === "work.reviseArtifact") &&
        !(lastBootInfo && lastBootInfo.modelReady) &&
        !isElectronTestHarness()
      ) {
        throw Object.assign(new Error("请先连接模型"), {
          code: "MODEL_NOT_CONFIGURED",
          actionable: "请先在设置中连接真实模型后再开始处理",
        });
      }

      if (name === "artifact.revealInFolder") {
        const artifactId = input && input.artifactId;
        const result = await bus.invoke(name, input || {});
        try {
          const dir = await runtime.getArtifactStorageDir(artifactId);
          const fs = require("node:fs");
          const preferred = ["result.md", "report.md"]
            .map((fileName) => path.join(dir, fileName))
            .find((p) => fs.existsSync(p));
          if (preferred) shell.showItemInFolder(preferred);
          else shell.showItemInFolder(dir);
        } catch {
          /* ignore */
        }
        return result;
      }

      if (name === "artifact.export") {
        const format = input && input.format;
        let targetPath = input && input.targetPath;
        if (!targetPath && isElectronTestHarness()) {
          const ext = format === "docx" ? "docx" : format === "pptx" ? "pptx" : "md";
          targetPath = path.join(
            app.getPath("temp"),
            `digitalme-export-${Date.now()}.${ext}`,
          );
        }
        if (!targetPath) {
          const defaultName =
            format === "docx"
              ? "成果.docx"
              : format === "pptx"
                ? "成果.pptx"
                : format === "md"
                  ? "成果.md"
                  : "成果";
          const picked = await dialog.showSaveDialog(mainWindow, {
            defaultPath: defaultName,
            filters:
              format === "docx"
                ? [{ name: "Word", extensions: ["docx"] }]
                : format === "pptx"
                  ? [{ name: "PowerPoint", extensions: ["pptx"] }]
                  : [{ name: "Markdown", extensions: ["md"] }],
          });
          if (picked.canceled || !picked.filePath) {
            throw new Error("已取消导出");
          }
          targetPath = picked.filePath;
        }
        const delayMs = Number(process.env.DIGITALME_V2_EXPORT_DELAY_MS || "");
        if (Number.isFinite(delayMs) && delayMs > 0) {
          await new Promise((r) => setTimeout(r, delayMs));
        }
        return bus.invoke(name, { ...input, targetPath });
      }

      if (name === "work.converse") {
        const requestId = input && input.requestId ? String(input.requestId) : "";
        const ac = new AbortController();
        if (requestId) workConverseAborts.set(requestId, ac);
        if (runtime && typeof runtime.setConverseAbortSignal === "function") {
          runtime.setConverseAbortSignal(ac.signal);
        }
        const delayMs = Number(process.env.DIGITALME_V2_CONVERSE_DELAY_MS || "");
        try {
          if (Number.isFinite(delayMs) && delayMs > 0) {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(resolve, delayMs);
              ac.signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(timer);
                  reject(Object.assign(new Error("request aborted by caller"), { kind: "aborted" }));
                },
                { once: true },
              );
            });
          }
          return await bus.invoke(name, input || {});
        } finally {
          if (runtime && typeof runtime.setConverseAbortSignal === "function") {
            runtime.setConverseAbortSignal(null);
          }
          if (requestId) workConverseAborts.delete(requestId);
        }
      }

      if (name === "talk" && runtime && typeof runtime.setTalkAbortSignal === "function") {
        const ac = new AbortController();
        activeTalkAborts.add(ac);
        const requestId = input && input.requestId ? String(input.requestId) : "";
        const previousProgressRequestId = activeTalkProgressRequestId;
        activeTalkProgressRequestId = requestId;
        runtime.setTalkAbortSignal(ac.signal);
        try {
          const result = await bus.invoke(name, input || {});
          if (input && input.paymentAction && result.paymentCheckout) {
            const checkout = result.paymentCheckout;
            if (input.paymentAction.kind === "confirm" && checkout.approvalUrl) {
              const url = new URL(checkout.approvalUrl);
              if (url.protocol !== "https:" || url.hostname !== "www.sandbox.paypal.com" ||
                  url.username || url.password || url.hash) throw new Error("payment_contract:checkout_rejected");
              await shell.openExternal(url.href);
            }
            return { ...result, paymentCheckout: { status: checkout.status } };
          }
          return result;
        } finally {
          activeTalkAborts.delete(ac);
          if (activeTalkProgressRequestId === requestId) activeTalkProgressRequestId = previousProgressRequestId;
          if (runtime && typeof runtime.setTalkAbortSignal === "function") {
            runtime.setTalkAbortSignal(activeTalkAborts.size ? [...activeTalkAborts].at(-1).signal : null);
          }
        }
      }

      return bus.invoke(name, input || {});
    } catch (err) {
      throw sanitizeCommandError(err);
    }
  });

  ipcMain.handle("shell:pickOpenFiles", async () => {
    if (isElectronTestHarness() && process.env.DIGITALME_V2_TEST_IMPORT_FILES) {
      return String(process.env.DIGITALME_V2_TEST_IMPORT_FILES)
        .split(path.delimiter)
        .map((p) => p.trim())
        .filter(Boolean);
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openFile", "multiSelections"],
    });
    if (result.canceled) return [];
    return result.filePaths;
  });

  ipcMain.handle("shell:pickOpenDirectory", async () => {
    if (isElectronTestHarness() && process.env.DIGITALME_V2_TEST_IMPORT_DIR) {
      return String(process.env.DIGITALME_V2_TEST_IMPORT_DIR);
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  ipcMain.handle("shell:inspectSoftwareProject", async (_e, input) => {
    const folderPath = input && input.path ? String(input.path) : "";
    if (!folderPath) {
      return {
        path: "",
        projectName: "",
        isSoftwareProject: false,
        markersHit: [],
        userFacingHint: "",
      };
    }
    try {
      const { inspectSoftwareProject } = require("../dist/work-runtime/work-intent");
      return await inspectSoftwareProject(folderPath);
    } catch (err) {
      return {
        path: folderPath,
        projectName: path.basename(folderPath),
        isSoftwareProject: false,
        markersHit: [],
        userFacingHint: "",
      };
    }
  });

  /** 在 Documents/Digital Me Projects 下创建唯一新项目目录（成果工作目录）。 */
  ipcMain.handle("shell:prepareSoftwareProject", async (_e, input) => {
    const goal = input && input.goal ? String(input.goal) : "新项目";
    const parentOverride =
      input && input.parentDir ? path.resolve(String(input.parentDir)) : "";
    try {
      const {
        allocateUniqueProjectDir,
        deriveProjectFolderName,
        displayProjectsRelativePath,
        resolveDigitalMeProjectsRoot,
      } = require("../dist/execution/project-location");
      const documentsPath = app.getPath("documents");
      const projectsRoot = parentOverride
        ? parentOverride
        : resolveDigitalMeProjectsRoot(documentsPath);
      const allocated = await allocateUniqueProjectDir(projectsRoot, goal, {
        reuseEmptySameName: true,
      });
      const displayPath = parentOverride
        ? allocated.absolutePath
        : displayProjectsRelativePath(documentsPath, allocated.absolutePath);
      return {
        ok: true,
        path: allocated.absolutePath,
        folderName: allocated.folderName,
        displayPath,
        documentsPath,
        projectsRoot,
        derivedName: deriveProjectFolderName(goal),
        created: !!allocated.created,
        reused: !!allocated.reused,
      };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? String(err.message) : String(err),
      };
    }
  });

  /** 试运行探测（派生）。 */
  ipcMain.handle("shell:detectProjectRun", async (_e, input) => {
    const folderPath = input && input.path ? String(input.path) : "";
    if (!folderPath) return { runnable: false, reason: "缺少项目目录" };
    try {
      const { detectProjectRunInfo } = require("../dist/execution/run-detection");
      return await detectProjectRunInfo(folderPath, {
        knownCommands: Array.isArray(input && input.knownCommands)
          ? input.knownCommands.map(String)
          : [],
      });
    } catch (err) {
      return {
        runnable: false,
        reason: err && err.message ? String(err.message) : "探测失败",
      };
    }
  });

  /**
   * 发起试运行：仅在可可靠打开时执行；HTML 用系统默认打开；脚本类打开项目目录并返回命令。
   * 不得假报成功。
   */
  ipcMain.handle("shell:tryRunProject", async (_e, input) => {
    const folderPath = input && input.path ? String(input.path) : "";
    if (!folderPath) {
      return { ok: false, message: "缺少项目目录" };
    }
    try {
      const { detectProjectRunInfo } = require("../dist/execution/run-detection");
      const info = await detectProjectRunInfo(folderPath, {
        knownCommands: Array.isArray(input && input.knownCommands)
          ? input.knownCommands.map(String)
          : [],
      });
      if (!info.runnable) {
        return {
          ok: false,
          runnable: false,
          message:
            "代码已经生成，但 Digital Me 还不能直接替你打开这个程序。你可以先运行检查，或者继续让 Digital Me 完善它。",
          runInfo: info,
        };
      }
      if (info.kind === "html" && info.entryPath) {
        const openErr = await shell.openPath(info.entryPath);
        if (openErr) {
          return { ok: false, runnable: true, message: openErr, runInfo: info };
        }
        return {
          ok: true,
          runnable: true,
          message: "已在本机打开页面，请查看效果。",
          runInfo: info,
        };
      }
      await shell.openPath(folderPath);
      return {
        ok: true,
        runnable: true,
        message: info.command
          ? `已打开项目文件夹。请在本机终端运行：${info.command}`
          : "已打开项目文件夹，请在本机试运行。",
        runInfo: info,
      };
    } catch (err) {
      return {
        ok: false,
        message: err && err.message ? String(err.message) : String(err),
      };
    }
  });

  /** 将修订截图保存到当前主体包 materials（现有材料链，非第二 Store）。 */
  ipcMain.handle("shell:saveRevisionImage", async (_e, input) => {
    try {
      const dataUrl = input && input.dataUrl ? String(input.dataUrl) : "";
      const m = /^data:(image\/(png|jpeg|jpg|webp));base64,(.+)$/i.exec(dataUrl);
      if (!m) return { ok: false, error: "不支持的图片格式" };
      const ext = m[2].toLowerCase() === "jpeg" ? "jpg" : m[2].toLowerCase();
      const buf = Buffer.from(m[3], "base64");
      if (buf.length > 8 * 1024 * 1024) return { ok: false, error: "图片过大" };
      const { resolveDefaultSubjectDir } = require("./default-package.cjs");
      const userDataPath = app.getPath("userData");
      const pkgDir = resolveDefaultSubjectDir(userDataPath);
      const dir = path.join(pkgDir, "materials", "revision-shots");
      fs.mkdirSync(dir, { recursive: true });
      const name = `shot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const filePath = path.join(dir, name);
      fs.writeFileSync(filePath, buf);
      return { ok: true, path: filePath };
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? String(err.message) : String(err),
      };
    }
  });

  ipcMain.handle("shell:pickSaveDirectory", async () => {
    if (isElectronTestHarness() && process.env.DIGITALME_V2_TEST_SAVE_DIR) {
      return path.resolve(String(process.env.DIGITALME_V2_TEST_SAVE_DIR));
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });

  ipcMain.handle("shell:pickDigitalSelfExportPath", async () => {
    if (isElectronTestHarness() && process.env.DIGITALME_V2_TEST_SAVE_FILE) {
      return path.resolve(String(process.env.DIGITALME_V2_TEST_SAVE_FILE));
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "保存数字之我数据包",
      defaultPath: path.join(app.getPath("downloads"), `兔机米-数字之我-${stamp}.json`),
      buttonLabel: "保存",
      filters: [{ name: "数字之我数据包", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return null;
    return /\.json$/i.test(result.filePath) ? result.filePath : `${result.filePath}.json`;
  });

  /** 默认主体包目录(userData/subjects/default)，首次无需用户选择文件夹。 */
  ipcMain.handle("shell:getDefaultSubjectDir", async () => {
    const { resolveDefaultSubjectDir, defaultPackageExists } = require("./default-package.cjs");
    const userDataPath = app.getPath("userData");
    const dir = resolveDefaultSubjectDir(userDataPath);
    require("node:fs").mkdirSync(path.dirname(dir), { recursive: true });
    return { dir, exists: defaultPackageExists(userDataPath) };
  });

  ipcMain.handle("shell:getModelStatus", async () => {
    const base = lastBootInfo || { modelReady: false, needsCredentialSetup: true, status: null };
    return {
      ...base,
      legacyWorkRuntimeAttached: !!(
        runtime &&
        typeof runtime.isWorkRuntimeAttached === "function" &&
        runtime.isWorkRuntimeAttached()
      ),
    };
  });

  ipcMain.handle("shell:saveModelCredential", async (_evt, input) => {
    const { publicModelConnectionError, publicStatus } = require("./bootstrap-secrets.cjs");
    if (!saveCredential) {
      return { ok: false, error: { kind: "storage", message: "本机安全存储不可用，暂时无法保存密钥" } };
    }
    const apiKey = String((input && input.apiKey) || "").trim();
    const baseUrl = String((input && input.baseUrl) || "").trim();
    const model = String((input && input.model) || "").trim();
    const providerPreset = String((input && input.providerPreset) || "openai-compatible").trim();
    if (!baseUrl || !model) {
      return { ok: false, error: { kind: "validation", message: "请填写服务地址与模型名称" } };
    }
    if (!apiKey && !(input && input.allowExistingKey)) {
      return { ok: false, error: { kind: "validation", field: "apiKey", message: "请输入 API Key 后再连接" } };
    }
    try {
      const saved = await saveCredential({
        apiKey,
        baseUrl,
        model,
        providerPreset,
        protocol: input && input.protocol,
      });
      // Personal credential save exits Institution Mode (no mode state machine).
      const { clearMode } = require("./institution-adapter.cjs");
      clearMode(app.getPath("userData"));
      const previousStatus = (lastBootInfo && lastBootInfo.status) || {};
      const status = publicStatus(
        saved,
        true,
        app.isPackaged,
        null,
        !!previousStatus.geminiSearchConfigured,
      );
      void rebootstrapAndNotify().catch((error) => {
        console.error("[digitalme] model activation failed:", error && error.message ? error.message : error);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(
            "shell:model-activation-failed",
            publicModelConnectionError(error),
          );
        }
      });
      return {
        ok: true,
        modelReady: false,
        activationPending: true,
        modelMeta: status.modelMeta,
        status,
      };
    } catch (error) {
      return { ok: false, error: publicModelConnectionError(error) };
    }
  });

  ipcMain.handle("shell:getInstitutionStatus", async () => {
    const { readMode } = require("./institution-adapter.cjs");
    const mode = readMode(app.getPath("userData"));
    const boot = lastBootInfo || {};
    let overview = null;
    let overviewAvailable = false;
    if (mode.enabled && mode.backendBaseUrl && mode.institutionUserId) {
      try {
        const { createInstitutionAdapter } = require("./institution-adapter.cjs");
        overview = await createInstitutionAdapter({ backendBaseUrl: mode.backendBaseUrl }).getOverview({
          institutionUserId: mode.institutionUserId,
        });
        overviewAvailable = true;
      } catch {
        // A failed refresh does not mean the locally recorded connection disappeared.
      }
    }
    return {
      enabled: Boolean(mode.enabled),
      organizationName: mode.organizationName || null,
      institutionUserId: mode.institutionUserId || null,
      modelReady: !!boot.modelReady,
      gatewayHost: boot.institution ? boot.institution.gatewayHost : null,
      overview,
      overviewAvailable,
    };
  });

  ipcMain.handle("shell:connectInstitution", async (_evt, input) => {
    if (!saveCredential) throw new Error("本机安全存储不可用，暂时无法保存机构凭证");
    const defaults = (RUNTIME_BRAND && RUNTIME_BRAND.institutionDefaults) || {};
    const backendBaseUrl = String(
      (input && input.backendBaseUrl) ||
        process.env.DIGITALME_INSTITUTION_BACKEND_URL ||
        defaults.backendBaseUrl ||
        "http://127.0.0.1:4100",
    )
      .trim()
      .replace(/\/+$/, "");
    const institutionUserId = String((input && input.institutionUserId) || "").trim();
    const assertion = String((input && input.assertion) || "mock").trim() || "mock";
    const organizationName =
      String(
        (input && input.organizationName) || defaults.organizationName || "Demo Telecom",
      ).trim() || "Demo Telecom";
    if (!institutionUserId) throw new Error("请选择机构用户");

    const {
      createInstitutionAdapter,
      writeMode,
      mapInstitutionError,
    } = require("./institution-adapter.cjs");
    const adapter = createInstitutionAdapter({ backendBaseUrl });
    let session;
    try {
      session = await adapter.exchange({ institutionUserId, assertion });
    } catch (err) {
      const mapped = mapInstitutionError(err);
      throw new Error(mapped || ((err && err.message) || "机构连接失败"));
    }
    await adapter.applyToCredentialStore(saveCredential, session);
    writeMode(app.getPath("userData"), {
      enabled: true,
      backendBaseUrl,
      institutionUserId: session.institutionUserId,
      organizationId: session.organizationId,
      organizationName,
      assertion,
      model: session.model,
      gatewayBaseUrl: session.gatewayBaseUrl,
    });
    const boot = await rebootstrapAndNotify();
    return {
      ok: true,
      modelReady: boot.modelReady,
      institution: boot.institution,
      // never return credential / master key to renderer
    };
  });

  ipcMain.handle("shell:disconnectInstitution", async () => {
    const { clearMode } = require("./institution-adapter.cjs");
    clearMode(app.getPath("userData"));
    if (deleteCredential) {
      await deleteCredential({ providerId: "openai-compatible" });
    }
    const boot = await rebootstrapAndNotify();
    return {
      ok: true,
      modelReady: boot.modelReady,
      institution: boot.institution,
    };
  });

  ipcMain.handle("shell:testModelConnection", async (_evt, input) => {
    if (aiCapabilityState.path === "managed" && managedAiRuntime.ready) {
      const appRoot = resolveAppRoot();
      const { createManagedAiChatComplete } = require(path.join(
        appRoot,
        "dist",
        "capability",
        "managed-ai-client",
      ));
      const complete = createManagedAiChatComplete({
        gatewayUrl: managedAiRuntime.gatewayUrl,
        installToken: managedAiRuntime.installToken,
      });
      const result = await complete({
        baseUrl: managedAiRuntime.gatewayUrl,
        model: "managed-ai",
        messages: [{ role: "user", content: "请只回复一个字：好" }],
        maxTokens: 64,
        temperature: 0,
        timeoutMs: 45_000,
      });
      const text = String(result.text || "").trim();
      if (!text) throw new Error("模型未返回有效内容");
      return { ok: true, model: "兔机米提供", previewChars: text.length };
    }
    const { publicModelConnectionError } = require("./bootstrap-secrets.cjs");
    if (!testConnection) {
      return { ok: false, error: { kind: "storage", message: "凭证存储不可用，请确认系统安全存储已启用" } };
    }
    try {
      return await testConnection(input || {});
    } catch (error) {
      return { ok: false, error: publicModelConnectionError(error) };
    }
  });

  ipcMain.handle("shell:deleteModelCredential", async (_evt, input) => {
    if (!deleteCredential) throw new Error("凭证存储不可用，请确认系统安全存储已启用");
    await deleteCredential(input || {});
    const boot = await rebootstrapAndNotify();
    return {
      ok: true,
      modelReady: boot.modelReady,
      modelMeta: boot.modelMeta,
      status: boot.status,
    };
  });

  ipcMain.handle("shell:saveGeminiSearchCredential", async (_evt, input) => {
    if (!saveGeminiSearchCredential) throw new Error("本机安全存储不可用，暂时无法保存密钥");
    const geminiApiKey = String((input && (input.geminiApiKey || input.apiKey)) || "").trim();
    if (!geminiApiKey) throw new Error("请输入联网搜索密钥后再保存");
    await saveGeminiSearchCredential({ geminiApiKey });
    const boot = await rebootstrapAndNotify();
    return {
      ok: true,
      modelReady: boot.modelReady,
      modelMeta: boot.modelMeta,
      status: boot.status,
    };
  });

  ipcMain.handle("shell:deleteGeminiSearchCredential", async () => {
    if (!deleteGeminiSearchCredential) throw new Error("凭证存储不可用，请确认系统安全存储已启用");
    await deleteGeminiSearchCredential();
    const boot = await rebootstrapAndNotify();
    return {
      ok: true,
      modelReady: boot.modelReady,
      modelMeta: boot.modelMeta,
      status: boot.status,
    };
  });

  ipcMain.handle("shell:saveWebDiscoverySettings", async (_evt, input) => {
    const appRoot = resolveAppRoot();
    const { writeWebDiscoveryPreference } = require(path.join(
      appRoot,
      "dist",
      "capability",
      "web-discovery-preference",
    ));
    webDiscoveryState = await writeWebDiscoveryPreference(app.getPath("userData"), {
      enabled: input && input.enabled === false ? false : true,
      path: input && input.path === "byok" ? "byok" : "managed",
    });
    const boot = await rebootstrapAndNotify();
    return {
      ok: true,
      modelReady: boot.modelReady,
      modelMeta: boot.modelMeta,
      status: boot.status,
    };
  });

  ipcMain.handle("shell:saveAiCapabilitySettings", async (_evt, input) => {
    const appRoot = resolveAppRoot();
    const { writeAiCapabilityPreference } = require(path.join(
      appRoot,
      "dist",
      "capability",
      "ai-capability-preference",
    ));
    aiCapabilityState = await writeAiCapabilityPreference(app.getPath("userData"), {
      path: input && input.path === "byok" ? "byok" : "managed",
    });
    const boot = await rebootstrapAndNotify();
    return {
      ok: true,
      modelReady: boot.modelReady,
      modelMeta: boot.modelMeta,
      status: boot.status,
    };
  });

  ipcMain.handle("shell:getAiAllowance", async () => {
    if (!managedAiRuntime.ready || !managedAiRuntime.gatewayUrl || !managedAiRuntime.installToken) {
      return { ok: false };
    }
    const appRoot = resolveAppRoot();
    const { fetchManagedAiAllowance } = require(path.join(
      appRoot,
      "dist",
      "capability",
      "managed-ai-client",
    ));
    const view = await fetchManagedAiAllowance({
      gatewayUrl: managedAiRuntime.gatewayUrl,
      installToken: managedAiRuntime.installToken,
    });
    if (!view) return { ok: false };
    return { ok: true, ...view };
  });

  ipcMain.handle("shell:getRemoteCapabilityStatus", async () => {
    const {
      readRemoteCapabilityConfig,
      resolveResearchBaseUrl,
      publicRemoteCapabilityStatus,
    } = require(path.join(__dirname, "bootstrap-remote-capability.cjs"));
    const userDataPath = app.getPath("userData");
    const saved = readRemoteCapabilityConfig(userDataPath);
    const resolved = resolveResearchBaseUrl(userDataPath);
    const registered = !!(lastBootInfo && lastBootInfo.remoteCapability && lastBootInfo.remoteCapability.registered);
    let connectionState =
      (lastBootInfo && lastBootInfo.remoteCapability && lastBootInfo.remoteCapability.connectionState) ||
      (saved.enabled ? "configured_unverified" : "disconnected");
    if (remoteReachabilityVerified) connectionState = "connected";
    return publicRemoteCapabilityStatus({
      saved,
      resolved,
      registered,
      connectionState,
      reachabilityVerified: remoteReachabilityVerified,
    });
  });

  ipcMain.handle("shell:testRemoteCapability", async (_evt, input) => {
    const {
      validateResearchEndpoint,
      normalizeBaseUrl,
      userFacingConnectError,
      publicRemoteCapabilityStatus,
      readRemoteCapabilityConfig,
      resolveResearchBaseUrl,
    } = require(path.join(__dirname, "bootstrap-remote-capability.cjs"));
    const baseUrl = normalizeBaseUrl((input && input.baseUrl) || "");
    try {
      const result = await validateResearchEndpoint(baseUrl, resolveAppRoot());
      remoteReachabilityVerified = true;
      const userDataPath = app.getPath("userData");
      const status = publicRemoteCapabilityStatus({
        saved: readRemoteCapabilityConfig(userDataPath),
        resolved: resolveResearchBaseUrl(userDataPath),
        registered: !!(lastBootInfo && lastBootInfo.remoteCapability && lastBootInfo.remoteCapability.registered),
        connectionState: "connected",
        reachabilityVerified: true,
      });
      if (lastBootInfo) lastBootInfo.remoteCapability = status;
      return {
        ok: true,
        message: "连接正常，可以使用研究分析能力。",
        remoteCapability: status,
        diagnostic: result.probe
          ? {
              stage: "ok",
              normalizedBaseUrl: result.probe.diagnostic.normalizedBaseUrl,
              agentCardUrl: result.probe.diagnostic.agentCardUrl,
              interfaceUrl: result.probe.diagnostic.interfaceUrl,
              jsonRpcMethod: result.probe.diagnostic.jsonRpcMethod,
              httpStatus: result.probe.diagnostic.httpStatus,
            }
          : undefined,
      };
    } catch (err) {
      remoteReachabilityVerified = false;
      console.warn("[digitalme] testRemoteCapability failed:", {
        action: "shell:testRemoteCapability",
        diagnostic: err && err.diagnostic,
        message: err && err.message,
      });
      return {
        ok: false,
        message: (err && err.userMessage) || userFacingConnectError(err),
      };
    }
  });

  ipcMain.handle("shell:saveRemoteCapability", async (_evt, input) => {
    const {
      validateResearchEndpoint,
      writeRemoteCapabilityConfig,
      normalizeBaseUrl,
      userFacingConnectError,
      publicRemoteCapabilityStatus,
      readRemoteCapabilityConfig,
      resolveResearchBaseUrl,
    } = require(path.join(__dirname, "bootstrap-remote-capability.cjs"));
    const baseUrl = normalizeBaseUrl((input && input.baseUrl) || "");
    try {
      await validateResearchEndpoint(baseUrl, resolveAppRoot());
    } catch (err) {
      remoteReachabilityVerified = false;
      const message =
        (err && err.userMessage) ||
        userFacingConnectError(err) ||
        "无法连接研究分析能力，请确认服务正在运行并检查地址。";
      console.warn("[digitalme] saveRemoteCapability failed:", {
        action: "shell:saveRemoteCapability",
        diagnostic: err && err.diagnostic,
        message: err && err.message,
        cause: err && err.cause && err.cause.message,
      });
      return { ok: false, message };
    }
    writeRemoteCapabilityConfig(app.getPath("userData"), {
      enabled: true,
      baseUrl,
    });
    remoteReachabilityVerified = true;
    const boot = await rebootstrapAndNotify();
    // rebootstrap 会清验证标记；保存前已探测成功，恢复为可用
    remoteReachabilityVerified = true;
    const userDataPath = app.getPath("userData");
    const status = publicRemoteCapabilityStatus({
      saved: readRemoteCapabilityConfig(userDataPath),
      resolved: resolveResearchBaseUrl(userDataPath),
      registered: !!(boot.remoteCapability && boot.remoteCapability.registered),
      connectionState: "connected",
      reachabilityVerified: true,
    });
    boot.remoteCapability = status;
    lastBootInfo = boot;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("shell:boot-info", boot);
    }
    return {
      ok: true,
      remoteCapability: status,
      message: "研究分析能力已可用。",
    };
  });

  ipcMain.handle("shell:disableRemoteCapability", async () => {
    const {
      disableRemoteCapabilityConfig,
    } = require(path.join(__dirname, "bootstrap-remote-capability.cjs"));
    disableRemoteCapabilityConfig(app.getPath("userData"));
    remoteReachabilityVerified = false;
    const boot = await rebootstrapAndNotify();
    return {
      ok: true,
      remoteCapability: boot.remoteCapability,
      message: "已停用外部专业能力。",
    };
  });

  ipcMain.handle("shell:listFilesystemGrants", async () => {
    if (!runtime || typeof runtime.listFilesystemGrants !== "function") {
      return { ok: false, grants: [] };
    }
    return runtime.listFilesystemGrants();
  });

  ipcMain.handle("shell:revokeFilesystemGrant", async (_evt, input) => {
    if (!runtime || typeof runtime.revokeFilesystemGrant !== "function") {
      return { ok: false };
    }
    return runtime.revokeFilesystemGrant(input && input.id);
  });

  ipcMain.handle("shell:revealPath", async (_evt, targetPath) => {
    const p = String(targetPath || "").trim();
    if (!p) return { opened: false };
    try {
      shell.showItemInFolder(p);
      return { opened: true };
    } catch {
      return { opened: false };
    }
  });

  ipcMain.handle("shell:openPath", async (_evt, targetPath) => {
    const p = String(targetPath || "").trim();
    if (!p) return { opened: false };
    try {
      const openErr = await shell.openPath(p);
      return { opened: !openErr, error: openErr || undefined };
    } catch {
      return { opened: false };
    }
  });

  /**
   * 轻量对话 transcript（壳层辅助面）。
   * 落在 SubjectPackage/ui/conversation.ndjson。
   * 成长捕获由主进程在回复完成后调度；状态以追加行记录，不改写历史消息。
   */
  function conversationFilePath() {
    if (runtime && typeof runtime.getConversationTranscriptPath === "function") {
      return runtime.getConversationTranscriptPath();
    }
    if (!runtime || !runtime.subject) throw new Error("runtime not ready");
    const pkg = runtime.subject.getActive();
    if (!pkg) throw new Error("请先建立数字之我");
    return path.join(pkg.rootDir, "ui", "conversation.ndjson");
  }

  /** 清空对话时递增；仅内存，用于丢弃迟到回复。不落盘、不新增对话库。 */
  let conversationGeneration = 0;
  let conversationAbort = null;
  const workConverseAborts = new Map();

  function isGrowthCaptureStatusRow(row) {
    return !!(row && row.kind === "growth_capture_status" && typeof row.turnId === "string");
  }

  function isConversationTurnRow(row) {
    if (!row || isGrowthCaptureStatusRow(row)) return false;
    return (
      typeof row.id === "string" &&
      (row.role === "user" || row.role === "assistant" || row.role === "system") &&
      typeof row.text === "string"
    );
  }

  function findLatestUserTurnId(file) {
    const fs = require("node:fs");
    if (!fs.existsSync(file)) return null;
    let lastUser = null;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (isConversationTurnRow(row) && row.role === "user") lastUser = row;
      } catch {
        /* skip */
      }
    }
    return lastUser;
  }

  ipcMain.handle("shell:conversationList", async () => {
    if (runtime && typeof runtime.listConversationTurns === "function") {
      return runtime.listConversationTurns();
    }
    const fs = require("node:fs");
    const file = conversationFilePath();
    if (!fs.existsSync(file)) return { turns: [] };
    const text = fs.readFileSync(file, "utf8");
    const turns = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (isConversationTurnRow(row)) turns.push(row);
      } catch {
        /* skip corrupt */
      }
    }
    return { turns };
  });

  ipcMain.handle("shell:conversationListSessions", async () => {
    if (runtime && typeof runtime.listConversationSessions === "function") {
      return runtime.listConversationSessions();
    }
    return { currentId: "", sessions: [] };
  });

  ipcMain.handle("shell:conversationManage", async (_evt, input) => {
    if (!runtime || typeof runtime.manageConversation !== "function") {
      throw new Error("请先建立数字之我");
    }
    // 删除或归档的对话如果正在回复，让它的回复不再落到别的对话上。
    if (input && (input.op === "delete" || input.op === "archive")) {
      const listed = typeof runtime.listConversationSessions === "function" ? runtime.listConversationSessions() : null;
      if (listed && listed.currentId === String(input.id || "")) conversationGeneration += 1;
    }
    return runtime.manageConversation(input || {});
  });

  ipcMain.handle("shell:conversationCreateSession", async () => {
    if (!runtime || typeof runtime.createConversationSession !== "function") {
      throw new Error("请先建立数字之我");
    }
    conversationGeneration += 1;
    return runtime.createConversationSession();
  });

  ipcMain.handle("shell:conversationOpenSession", async (_evt, input) => {
    const id = String((input && input.id) || "").trim();
    if (!id) throw new Error("找不到这场对话");
    if (!runtime || typeof runtime.openConversationSession !== "function") {
      throw new Error("请先建立数字之我");
    }
    conversationGeneration += 1;
    return runtime.openConversationSession(id);
  });

  ipcMain.handle("shell:conversationAppend", async (_evt, input) => {
    const fs = require("node:fs");
    const role = String((input && input.role) || "").trim();
    const text = String((input && input.text) || "").trim();
    if (!role || !text) throw new Error("对话内容不能为空");
    if (role !== "user" && role !== "assistant" && role !== "system") {
      throw new Error("无效的对话角色");
    }
    const skipGrowthCapture = !!(input && input.skipGrowthCapture);
    const guideDimension = String((input && input.guideDimension) || "").trim();
    const file = conversationFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const turn = {
      id: `turn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      role,
      text,
      at: new Date().toISOString(),
    };
    fs.appendFileSync(file, `${JSON.stringify(turn)}\n`, "utf8");
    if (runtime && typeof runtime.touchConversationSession === "function" && role === "user") {
      try {
        runtime.touchConversationSession({ titleFromUserText: text });
      } catch {
        /* 会话索引失败不得影响对话落盘 */
      }
    }
    if (
      role === "user" &&
      skipGrowthCapture &&
      runtime &&
      typeof runtime.scheduleConversationGrowthCapture === "function"
    ) {
      try {
        runtime.scheduleConversationGrowthCapture({
          turnId: turn.id,
          userText: text,
          skipGrowthCapture: true,
          ...(guideDimension ? { dimensionKey: guideDimension } : {}),
        });
      } catch {
        /* 成长阻断不得影响对话落盘 */
      }
    }
    return { turn };
  });

  /** 清空对话 transcript；不删除已确认主体内容。 */
  ipcMain.handle("shell:conversationClear", async () => {
    conversationGeneration += 1;
    const fs = require("node:fs");
    const file = conversationFilePath();
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch (err) {
      const code = err && err.code;
      if (code !== "ENOENT") throw err;
    }
    return { cleared: true };
  });

  ipcMain.handle("shell:conversationGrowthHint", async (_evt, input) => {
    const turnId = String((input && input.turnId) || "").trim();
    if (!turnId || !runtime || typeof runtime.conversationGrowthHint !== "function") {
      return { message: null };
    }
    try {
      const hint = await runtime.conversationGrowthHint(turnId);
      return { message: hint && hint.message ? hint.message : null };
    } catch {
      return { message: null };
    }
  });

  /**
   * 真实对话回复：读取 transcript 上下文后调用已配置模型。
   * 回复完成后由主进程调度成长捕获（不阻塞回复；renderer 不再旁路提交）。
   */
  ipcMain.handle("shell:conversationReply", async (_evt, input) => {
    conversationGeneration += 1;
    const replyGeneration = conversationGeneration;
    if (conversationAbort) {
      try {
        conversationAbort.abort();
      } catch {
        /* ignore */
      }
    }
    conversationAbort = new AbortController();
    const thisAbort = conversationAbort;
    const requestId = input && input.requestId ? String(input.requestId) : "";
    const userText = String((input && input.text) || "").trim();
    if (!userText) {
      throw Object.assign(new Error("请先写一句话"), {
        actionable: "请输入内容后再发送",
      });
    }
    if (!lastBootInfo || !lastBootInfo.modelReady) {
      if (!isElectronTestHarness()) {
        throw Object.assign(new Error("请先连接模型"), {
          actionable: "打开设置，配置并测试模型连接后再对话",
        });
      }
    }

    const appRoot = resolveAppRoot();
    const { resolveModelConfig } = require(path.join(__dirname, "bootstrap-secrets.cjs"));
    const { providerCredentialKey } = require(path.join(
      appRoot,
      "dist",
      "infrastructure",
      "secret-store",
    ));
    const { chatComplete, ModelHttpError, DEFAULT_CHAT_MAX_TOKENS } = require(path.join(
      appRoot,
      "dist",
      "infrastructure",
      "model-http",
    ));

    const model = await resolveModelConfig({
      safeStorage,
      userDataPath: app.getPath("userData"),
      isPackaged: app.isPackaged,
      allowDevRuntimeFile: process.env.DIGITALME_V2_ALLOW_DEV_CREDENTIAL === "1",
    });
    const harnessWithoutModel = isElectronTestHarness() && !(model.ok && model.openaiCompatible && model.secrets);
    if (!harnessWithoutModel && (!model.ok || !model.openaiCompatible || !model.secrets)) {
      throw Object.assign(new Error("请先连接模型"), {
        actionable: "打开设置，配置并测试模型连接后再对话",
      });
    }

    const providerId =
      (model.openaiCompatible && model.openaiCompatible.providerId) || "openai-compatible";
    const apiKey =
      model.secrets && typeof model.secrets.get === "function"
        ? await model.secrets.get(providerCredentialKey(providerId))
        : null;
    if (!apiKey && !isElectronTestHarness()) {
      throw Object.assign(new Error("请先连接模型"), {
        actionable: "打开设置，配置并测试模型连接后再对话",
      });
    }

    const fs = require("node:fs");
    const file = conversationFilePath();
    /** @type {{ role: string, text: string }[]} */
    const turns = [];
    if (fs.existsSync(file)) {
      for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (isConversationTurnRow(row) && (row.role === "user" || row.role === "assistant") && row.text) {
            turns.push({ role: row.role, text: String(row.text) });
          }
        } catch {
          /* skip */
        }
      }
    }

    // 取最近若干轮，保证末条是当前用户消息
    const recent = turns.slice(-12);
    if (
      !recent.length ||
      recent[recent.length - 1].role !== "user" ||
      recent[recent.length - 1].text !== userText
    ) {
      recent.push({ role: "user", text: userText });
    }

    // 主体上下文装配：normal 与 growth_guided 共用同一事实来源（runtime 领域层）。
    // 仅含已确认、当前有效的本人信息；候选 / 失效 / 任务临时材料 / 内部字段名与事件 ID 不进入。
    let subjectContext = "";
    /** @type {string[]} 01B：与页面「已经了解」逐项相等的事实列表（每条自包含具体值）。 */
    let subjectFacts = [];
    let subjectContextOk = true;
    try {
      if (runtime && typeof runtime.buildConversationSubjectContext === "function") {
        const built = await runtime.buildConversationSubjectContext();
        if (built && built.ok === false) {
          subjectContextOk = false;
        } else if (built && typeof built.text === "string") {
          subjectContext = built.text;
          subjectFacts = Array.isArray(built.items)
            ? built.items.map((i) => String(i.text || "").trim()).filter(Boolean)
            : [];
        }
      }
    } catch {
      subjectContextOk = false;
    }
    if (!subjectContextOk) {
      // 读取数字之我信息失败：不得转成空主体继续调用模型，也不得声称“还不了解你”。
      throw Object.assign(new Error("本次未能读取数字之我信息，请重试。"), {
        actionable: "重新发送即可",
        subjectContextReadFailed: true,
      });
    }

    let growthGuide = "";
    const guideMode = String((input && input.guideMode) || "normal");
    // 成长引导指令只在 growth_guided 时存在；normal 模式不得携带强制追问指令。
    if (guideMode === "growth_guided") {
      try {
        if (runtime && typeof runtime.getOverview === "function") {
          const overview = await runtime.getOverview({});
          const question = overview && overview.growth && overview.growth.guidedQuestion;
          if (question && question.text) {
            growthGuide =
              `若用户愿意被了解，一次只问一个问题。当前最值得了解的是：${String(question.text)} ` +
              "用户可以换一个问题或稍后再聊。如果用户明确说不要记住这段或不要长期记录，不要假装已经把它变成长期了解。不要连续追问健康、财务、家庭等敏感信息。不要伪造用户说过的话。";
          }
        }
      } catch {
        growthGuide = "";
      }
    }

    /** @type {string[]} */
    let materialSnippets = [];
    try {
      if (runtime && typeof runtime.retrieveConversationMaterialSnippets === "function") {
        const retrieved = await runtime.retrieveConversationMaterialSnippets(userText);
        if (Array.isArray(retrieved)) materialSnippets = retrieved.filter(Boolean);
      }
    } catch {
      materialSnippets = [];
    }

    const systemContent =
      runtime && typeof runtime.buildConversationSystemContent === "function"
        ? runtime.buildConversationSystemContent({
            subjectFacts,
            growthGuide,
            ...(materialSnippets && materialSnippets.length ? { materialSnippets } : {}),
          })
        : "你是用户的 Digital Me / 全能助手。根据对话上下文直接、具体地回答最终答复正文。不要用「已记下」代替回答；不要假装已完成任务；不要输出分析过程、推理提纲或内部标签。" +
          (growthGuide ? ` ${growthGuide}` : "");

    const messages = [
      { role: "system", content: systemContent },
      ...recent.map((t) => ({
        role: t.role === "assistant" ? "assistant" : "user",
        content: t.text,
      })),
    ];

    // 测试/验收可覆盖：DIGITALME_CHAT_MAX_TOKENS；人为截断可用较小值
    const maxTokensEnv = Number(process.env.DIGITALME_CHAT_MAX_TOKENS || "");
    const maxTokens =
      Number.isFinite(maxTokensEnv) && maxTokensEnv > 0
        ? Math.floor(maxTokensEnv)
        : DEFAULT_CHAT_MAX_TOKENS;

    const skipGrowthCapture = !!(input && input.skipGrowthCapture);
    const userTurn = findLatestUserTurnId(file);

    // 01C/01D：主体事实查询 + 本人推断查询 → 受控回复（直接由 userVisibleFacts 生成），
    // 不调用模型、不做推断、不添加动机/性格/职业/价值/使用场景解释。
    const isFactQuery =
      !!runtime && typeof runtime.isSubjectFactQuery === "function" && runtime.isSubjectFactQuery(userText);
    const isInferenceQuery =
      !!runtime && typeof runtime.isPersonalInferenceQuery === "function" && runtime.isPersonalInferenceQuery(userText);
    if (isFactQuery || isInferenceQuery) {
      const controlled =
        typeof runtime.buildControlledFactualReply === "function"
          ? runtime.buildControlledFactualReply(subjectFacts)
          : `我目前确认的是：${subjectFacts.join("；")}。除此之外，我还不确定。`;
      // 01D：unsupported inference 检测器仅限「本人推断查询」路径执行（普通回复不检测）；
      // 检测异常仍保持 fail closed，不得返回空命中放行。
      if (isInferenceQuery) {
        try {
          if (runtime && typeof runtime.checkUnsupportedInference === "function") {
            const hits = await runtime.checkUnsupportedInference(controlled);
            if (Array.isArray(hits) && hits.length > 0) {
              return {
                text: "",
                status: "failed",
                finishReason: "unsupported_inference",
                unsupportedInference: hits.map((h) => h && h.category).filter(Boolean),
                ...(userTurn ? { userTurnId: userTurn.id } : {}),
              };
            }
          }
        } catch {
          return {
            text: "",
            status: "failed",
            finishReason: "inference_detection_failed",
            ...(userTurn ? { userTurnId: userTurn.id } : {}),
          };
        }
      }
      return {
        text: controlled,
        status: "complete",
        finishReason: "controlled_factual_reply",
        ...(userTurn ? { userTurnId: userTurn.id } : {}),
      };
    }

    if (runtime && typeof runtime.tryMaterialGroundedReply === "function") {
      try {
        const grounded = await runtime.tryMaterialGroundedReply(userText);
        if (grounded && typeof grounded.text === "string" && grounded.text.trim()) {
          return {
            text: String(grounded.text).trim(),
            status: "complete",
            finishReason: "material_grounded_reply",
            ...(userTurn ? { userTurnId: userTurn.id } : {}),
          };
        }
      } catch {
        /* 资料检索失败时回落到普通对话 */
      }
    }

    if (runtime && typeof runtime.tryProvidedMaterialsLookup === "function") {
      try {
        const looked = await runtime.tryProvidedMaterialsLookup(userText);
        if (looked && typeof looked.text === "string" && looked.text.trim()) {
          return {
            text: String(looked.text).trim(),
            status: "complete",
            finishReason: "readonly_materials_lookup",
            ...(userTurn ? { userTurnId: userTurn.id } : {}),
          };
        }
      } catch {
        /* 资料查询失败时回落到普通对话，不得把协议错误抛到用户面 */
      }
    }

    const scheduleGrowth = (assistantText) => {
      if (replyGeneration !== conversationGeneration) return;
      if (skipGrowthCapture) return;
      if (!runtime || typeof runtime.scheduleConversationGrowthCapture !== "function") return;
      if (!userTurn || userTurn.text !== userText) return;
      try {
        runtime.scheduleConversationGrowthCapture({
          turnId: userTurn.id,
          userText,
          ...(assistantText ? { assistantText: String(assistantText).slice(0, 400) } : {}),
        });
      } catch {
        /* 成长不得阻断回复 */
      }
    };

    if (isElectronTestHarness() && !apiKey) {
      const delayMs = Number(process.env.DIGITALME_V2_CHAT_DELAY_MS || "");
      if (Number.isFinite(delayMs) && delayMs > 0) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          thisAbort.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(Object.assign(new Error("request aborted by caller"), { kind: "aborted" }));
            },
            { once: true },
          );
        }).catch((err) => {
          if (replyGeneration !== conversationGeneration) return;
          throw err;
        });
      }
      if (replyGeneration !== conversationGeneration || thisAbort.signal.aborted) {
        return { text: "", status: "cancelled", finishReason: "cleared" };
      }
      const text = "已收到。";
      scheduleGrowth(text);
      return {
        text,
        status: "complete",
        finishReason: "electron_test",
        ...(userTurn ? { userTurnId: userTurn.id } : {}),
      };
    }

    // 旧 conversation-search / Bing closure 退出默认产品路径。
    // 仅显式 DIGITALME_V2_SEARCH_ENABLED=1 供诊断。
    let searchFailureHonest = false;
    const searchEnabled =
      process.env.DIGITALME_V2_SEARCH_ENABLED === "1" &&
      !!model.openaiCompatible &&
      !isFactQuery &&
      !isInferenceQuery;
    if (searchEnabled) {
      try {
        const { runClosureSearch } = require(path.join(
          appRoot,
          "dist",
          "capability",
          "conversation-search",
        ));
        const { createBingHtmlSearchConnector } = require(path.join(
          appRoot,
          "dist",
          "capability",
          "adapters",
          "bing-html-search",
        ));
        const searchChat = async (chatMessages, chatOpts) => {
          const result = await chatComplete({
            baseUrl: model.openaiCompatible.baseUrl,
            apiKey,
            model: model.openaiCompatible.model,
            ...(model.openaiCompatible.protocol
              ? { protocol: model.openaiCompatible.protocol }
              : {}),
            messages: chatMessages,
            temperature:
              chatOpts && typeof chatOpts.temperature === "number"
                ? chatOpts.temperature
                : 0.4,
            maxTokens:
              chatOpts && Number.isFinite(chatOpts.maxTokens) && chatOpts.maxTokens > 0
                ? chatOpts.maxTokens
                : maxTokens,
            timeoutMs: model.openaiCompatible.timeoutMs || 180_000,
            ...(chatOpts && chatOpts.responseFormat
              ? { responseFormat: { type: chatOpts.responseFormat } }
              : {}),
          });
          return result;
        };
        const connector = createBingHtmlSearchConnector();
        // CAPABILITY-CLOSURE-RUNTIME-02：真实主链经 runClosureSearch 执行闭包分类
        // （专业搜索不可用 → baseline web + 通用模型 → BASELINE；无联网 → LIMITED 诚实回复）。
        const result = await runClosureSearch({
          userText,
          turns: recent
            .slice(0, -1)
            .map((t) => ({ role: t.role === "assistant" ? "assistant" : "user", content: t.text })),
          subjectFacts,
          currentDate: new Date().toISOString().slice(0, 10),
          chat: searchChat,
          connector,
          professionalSearchUsable: false,
          baselineSearchUsable: true,
          modelUsable: !!model.openaiCompatible,
        });
        const reply = result.reply;
        if (reply.mode !== "no_search") {
          scheduleGrowth(reply.text);
          return {
            text: reply.text,
            status: "complete",
            finishReason: reply.mode === "deep_research" ? "deep_research" : "web_search",
            capabilityClosure: result.resolution
              ? {
                  level: result.resolution.level,
                  ...(result.resolution.userNotice
                    ? { notice: result.resolution.userNotice }
                    : {}),
                  choices: result.resolution.userChoices,
                }
              : undefined,
            ...(userTurn ? { userTurnId: userTurn.id } : {}),
          };
        }
      } catch (err) {
        // 诚实失败：不阻断对话，回落到普通对话并要求模型如实说明无法核实。
        searchFailureHonest = true;
      }
    }
    if (searchFailureHonest) {
      messages.push({
        role: "system",
        content:
          "（本次未能获取到最新网络信息。回答时请如实说明无法核实最新信息，仅基于已有知识作答，不要假装实时。）",
      });
    }

    try {
      const delayMs = Number(process.env.DIGITALME_V2_CHAT_DELAY_MS || "");
      if (Number.isFinite(delayMs) && delayMs > 0) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          thisAbort.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(Object.assign(new Error("request aborted by caller"), { kind: "aborted" }));
            },
            { once: true },
          );
        });
      }
      const result = await chatComplete({
        baseUrl: model.openaiCompatible.baseUrl,
        apiKey,
        model: model.openaiCompatible.model,
        ...(model.openaiCompatible.protocol
          ? { protocol: model.openaiCompatible.protocol }
          : {}),
        messages,
        temperature: 0.4,
        maxTokens,
        timeoutMs: model.openaiCompatible.timeoutMs || 180_000,
        signal: thisAbort.signal,
      });
      if (replyGeneration !== conversationGeneration) {
        return { text: "", status: "cancelled", finishReason: "cleared" };
      }
      const text = String(result.text || "").trim();
      // 01D：普通回复不执行 unsupported inference 检测（检测仅限本人推断查询路径）。
      if (result.truncated === true || result.finishReason === "length") {
        scheduleGrowth(text);
        return {
          text,
          status: "incomplete",
          finishReason: result.finishReason || "length",
          ...(userTurn ? { userTurnId: userTurn.id } : {}),
        };
      }
      if (!text) {
        scheduleGrowth("");
        return {
          text: "",
          status: "failed",
          finishReason: result.finishReason || null,
          ...(userTurn ? { userTurnId: userTurn.id } : {}),
        };
      }
      scheduleGrowth(text);
      return {
        text,
        status: "complete",
        finishReason: result.finishReason || "stop",
        ...(userTurn ? { userTurnId: userTurn.id } : {}),
      };
    } catch (err) {
      if (replyGeneration !== conversationGeneration) {
        return { text: "", status: "cancelled", finishReason: "cleared" };
      }
      // 回复失败仍调度用户句捕获（用户表达已持久化）
      scheduleGrowth("");
      if (err instanceof ModelHttpError || (err && err.name === "ModelHttpError")) {
        const kind = err.kind || "";
        if (kind === "aborted") {
          return { text: "", status: "cancelled", finishReason: "cleared" };
        }
        if (kind === "timeout" || kind === "network") {
          const errObj = new Error(
            kind === "timeout"
              ? "请求超时，模型在限定时间内没有返回。可重试"
              : "网络连接失败，暂时无法联系模型。可重试",
          );
          errObj.code = "CHAT_INCOMPLETE";
          errObj.kind = kind;
          throw errObj;
        }
        let actionable = "请稍后重试";
        if (kind === "unauthorized") actionable = "请检查模型凭证是否有效";
        else if (kind === "rate_limited" || kind === "server_error") {
          actionable = "模型服务当前繁忙，请稍后重试";
        }
        throw new Error(`${String(err.message || "模型调用失败").slice(0, 300)}。${actionable}`);
      }
      if (err && typeof err.message === "string" && /请重试|请检查|请稍后|请先|可重试/.test(err.message)) {
        throw err;
      }
      throw new Error(
        `${String((err && err.message) || err || "模型调用失败").slice(0, 300)}。请稍后重试，或到设置中测试模型连接`,
      );
    }
  });

  ipcMain.handle("shell:conversationCancel", async () => {
    conversationGeneration += 1;
    if (conversationAbort) {
      try {
        conversationAbort.abort();
      } catch {
        /* ignore */
      }
      conversationAbort = null;
    }
    const err = new Error("已取消。");
    err.name = "TalkCancelled";
    for (const ac of activeTalkAborts) {
      try {
        if (!ac.signal.aborted) ac.abort(err);
      } catch {
        /* ignore */
      }
    }
    dismissFolderAccess();
    return { ok: true };
  });

  ipcMain.on("shell:folder-access-reply", (_evt, payload) => {
    const id = payload && payload.id ? String(payload.id) : "";
    const finish = pendingFolderAccess.get(id);
    if (!finish) return;
    finish(payload.allowed === true, false);
  });

  ipcMain.handle("shell:cancelWorkRequest", async (_evt, input) => {
    const requestId = input && input.requestId ? String(input.requestId) : "";
    if (requestId && workConverseAborts.has(requestId)) {
      const ac = workConverseAborts.get(requestId);
      try {
        ac.abort();
      } catch {
        /* ignore */
      }
      workConverseAborts.delete(requestId);
    } else {
      for (const ac of workConverseAborts.values()) {
        try {
          ac.abort();
        } catch {
          /* ignore */
        }
      }
      workConverseAborts.clear();
    }
    return { ok: true };
  });
}

app.whenReady().then(async () => {
  installApplicationMenu({
    brand: RUNTIME_BRAND,
    openHelp: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("shell:open-help", { sectionId: "help-growth" });
      }
    },
  });
  registerIpc();

  if (process.env.DIGITALME_V2_PACKAGED_SMOKE === "1") {
    try {
      const smoke = require(path.join(__dirname, "packaged-smoke.cjs"));
      const code = await smoke.run({
        bootstrapRuntime,
        getRuntime: () => runtime,
        getBus: () => bus,
        createWindow,
        app,
      });
      app.exit(code);
    } catch (err) {
      console.error(
        JSON.stringify({
          ok: false,
          error: String(err && err.message ? err.message : err),
        }),
      );
      app.exit(1);
    }
    return;
  }

  if (Number(process.env.DIGITALME_V2_DISCOVER_ACCEPTANCE_FEED_PAGES || 0) > 0) {
    const pageCount = Math.min(20, Math.max(1, Number(process.env.DIGITALME_V2_DISCOVER_ACCEPTANCE_FEED_PAGES || 10)));
    const startedAt = Date.now();
    try {
      await bootstrapRuntime();
      const attached = await ensureDefaultPackageAttached();
      if (!attached.ok) throw new Error(`default_package_attach_failed:${attached.reason || "unknown"}`);
      let result = await bus.invoke("content", { action: "discover", searchGenerationId: `feed_acceptance_${Date.now()}` });
      let view = result && result.view ? result.view : {};
      const generationId = String(view.searchGenerationId || "");
      const initialCount = Array.isArray(view.cards) ? view.cards.length : 0;
      const pages = [];
      for (let index = 0; index < pageCount; index += 1) {
        const pageStartedAt = Date.now();
        let polls = 0;
        result = await bus.invoke("content", { action: "more", searchGenerationId: generationId });
        view = result && result.view ? result.view : {};
        while (
          view.replenishing === true &&
          (!Array.isArray(view.cards) || view.cards.length === 0) &&
          Date.now() - pageStartedAt < 20000
        ) {
          polls += 1;
          await new Promise((resolve) => setTimeout(resolve, 800));
          result = await bus.invoke("content", { action: "more", searchGenerationId: generationId });
          view = result && result.view ? result.view : {};
        }
        pages.push({
          page: index + 1,
          elapsedMs: Date.now() - pageStartedAt,
          polls,
          cardCount: Array.isArray(view.cards) ? view.cards.length : 0,
          replenishing: view.replenishing === true,
          notice: view.notice || null,
        });
      }
      console.log(JSON.stringify({
        ok: true,
        elapsedMs: Date.now() - startedAt,
        initialCount,
        pages,
      }));
      app.exit(0);
    } catch (err) {
      console.error(JSON.stringify({
        ok: false,
        elapsedMs: Date.now() - startedAt,
        error: String(err && err.message ? err.message : err),
      }));
      app.exit(1);
    }
    return;
  }

  if (String(process.env.DIGITALME_V2_DISCOVER_ACCEPTANCE_QUERY || "").trim()) {
    const query = String(process.env.DIGITALME_V2_DISCOVER_ACCEPTANCE_QUERY || "").trim();
    const startedAt = Date.now();
    try {
      await bootstrapRuntime();
      const attached = await ensureDefaultPackageAttached();
      if (!attached.ok) throw new Error(`default_package_attach_failed:${attached.reason || "unknown"}`);
      const searchGenerationId = `owner_acceptance_${Date.now()}`;
      let result = await bus.invoke("content", {
        action: "seek",
        text: query,
        searchGenerationId,
      });
      let view = result && result.view ? result.view : {};
      let replenishRounds = 0;
      while (view.replenishing === true && replenishRounds < 2 && Date.now() - startedAt < 90000) {
        replenishRounds += 1;
        result = await bus.invoke("content", {
          action: "replenish",
          searchGenerationId,
        });
        view = result && result.view ? result.view : {};
      }
      const sanitizeCards = (cards) => Array.isArray(cards)
        ? cards.map((card) => ({
            title: card.title || null,
            url: card.sourceUrl || card.openUrl || card.url || null,
            source: card.sourceLabel || card.sourceHost || null,
          }))
        : [];
      console.log(JSON.stringify({
        ok: true,
        query,
        elapsedMs: Date.now() - startedAt,
        replenishRounds,
        headline: view.headline || null,
        notice: view.notice || null,
        responseText: view.responseText || null,
        replenishing: view.replenishing === true,
        cards: sanitizeCards(view.cards),
        relatedCards: sanitizeCards(view.relatedCards),
        unjudgedCards: sanitizeCards(view.unjudgedCards),
      }));
      app.exit(0);
    } catch (err) {
      console.error(JSON.stringify({
        ok: false,
        query,
        elapsedMs: Date.now() - startedAt,
        error: String(err && err.message ? err.message : err),
      }));
      app.exit(1);
    }
    return;
  }

  const bootInfo = await bootstrapRuntime();
  await ensureDefaultPackageAttached();
  createWindow(bootInfo);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(bootInfo);
  });
});

app.on("window-all-closed", async () => {
  if (unsubscribe) unsubscribe();
  if (runtime) await runtime.stop();
  if (process.platform !== "darwin") app.quit();
});

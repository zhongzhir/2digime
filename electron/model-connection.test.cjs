"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  connectorById,
  inferConnectorId,
  publicConnectorCatalog,
  resolveConnector,
} = require("./model-connectors.cjs");
const {
  createCredentialOps,
  publicModelConnectionError,
  readModelConfig,
  writeModelConfig,
} = require("./bootstrap-secrets.cjs");
const { providerCredentialKey } = require("../dist/infrastructure/secret-store");

function memoryStore() {
  const values = new Map();
  return {
    values,
    async get(key) { return values.get(key) || null; },
    async put(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
  };
}

test("连接器目录同时提供 OpenAI 与 Anthropic 协议且可按地址推断", () => {
  const catalog = publicConnectorCatalog();
  assert.ok(catalog.some((item) => item.id === "zhipu" && item.protocol === "openai-chat-completions"));
  assert.ok(catalog.some((item) => item.id === "anthropic" && item.protocol === "anthropic-messages"));
  assert.equal(inferConnectorId("https://api.anthropic.com/v1"), "anthropic");
  assert.equal(resolveConnector({ providerPreset: "anthropic" }).providerId, "anthropic-compatible");
  assert.equal(connectorById("missing").id, "openai-compatible");
});

test("连接错误按结构化类型给出可行动信息", () => {
  assert.deepEqual(publicModelConnectionError({ kind: "unauthorized", status: 401 }), {
    kind: "unauthorized", status: 401, message: "API Key 无效或无权使用该服务", field: "apiKey",
  });
  assert.match(publicModelConnectionError({ kind: "bad_request", status: 404 }).message, /协议与服务地址不匹配/);
  assert.match(publicModelConnectionError({ kind: "rate_limited", status: 429 }).message, /额度不足/);
  assert.match(publicModelConnectionError({ kind: "server_error", status: 503 }).message, /暂时不可用/);
  assert.match(publicModelConnectionError({ kind: "network" }).message, /检查网络和服务地址/);
  assert.match(publicModelConnectionError({ kind: "timeout" }).message, /连接超时/);
  assert.match(publicModelConnectionError({ kind: "bad_response" }).message, /返回格式/);
});

test("候选连接失败时不覆盖当前密钥和当前配置", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "digitalme-model-save-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = memoryStore();
  const keyName = providerCredentialKey("openai-compatible");
  await store.put(keyName, "old-key");
  writeModelConfig(dir, {
    providerPreset: "deepseek", providerId: "openai-compatible", protocol: "openai-chat-completions",
    baseUrl: "https://old.example/v1", model: "old-model",
  });
  const ops = createCredentialOps(store, dir, {
    chatComplete: async () => { throw Object.assign(new Error("authentication failed"), { kind: "unauthorized", status: 401 }); },
  });
  await assert.rejects(() => ops.saveCredential({
    providerPreset: "zhipu", apiKey: "new-key",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-5.3-flash",
  }));
  assert.equal(await store.get(keyName), "old-key");
  assert.equal(readModelConfig(dir).baseUrl, "https://old.example/v1");
  assert.equal(readModelConfig(dir).model, "old-model");
});

test("Anthropic 候选连接成功后才保存对应协议与凭证槽位", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "digitalme-anthropic-save-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = memoryStore();
  let received = null;
  const ops = createCredentialOps(store, dir, {
    chatComplete: async (options) => { received = options; return { text: "好" }; },
  });
  const result = await ops.saveCredential({
    providerPreset: "anthropic", apiKey: "anthropic-key",
    baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-5",
  });
  assert.equal(result.ok, true);
  assert.equal(received.protocol, "anthropic-messages");
  assert.equal(await store.get(providerCredentialKey("anthropic-compatible")), "anthropic-key");
  assert.equal(readModelConfig(dir).protocol, "anthropic-messages");
  assert.equal(readModelConfig(dir).providerPreset, "anthropic");
});

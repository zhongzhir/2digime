"use strict";

/** AI 连接器唯一目录。Renderer 只投影，不按品牌分支。 */
const MODEL_CONNECTORS = Object.freeze({
  deepseek: Object.freeze({
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai-chat-completions",
    providerId: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-v4-flash",
    models: Object.freeze(["deepseek-v4-flash"]),
    custom: false,
  }),
  zhipu: Object.freeze({
    id: "zhipu",
    label: "智谱 AI（标准 API）",
    protocol: "openai-chat-completions",
    providerId: "openai-compatible",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-5.3-flash",
    models: Object.freeze(["glm-5.3-flash", "glm-5.4"]),
    custom: false,
  }),
  anthropic: Object.freeze({
    id: "anthropic",
    label: "Anthropic",
    protocol: "anthropic-messages",
    providerId: "anthropic-compatible",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-5",
    models: Object.freeze(["claude-sonnet-5", "claude-opus-5", "claude-haiku-4-5-20251001"]),
    custom: false,
  }),
  "openai-compatible": Object.freeze({
    id: "openai-compatible",
    label: "其他 OpenAI 兼容服务",
    protocol: "openai-chat-completions",
    providerId: "openai-compatible",
    baseUrl: "",
    model: "",
    models: Object.freeze([]),
    custom: true,
  }),
  "anthropic-compatible": Object.freeze({
    id: "anthropic-compatible",
    label: "其他 Anthropic 兼容服务",
    protocol: "anthropic-messages",
    providerId: "anthropic-compatible",
    baseUrl: "",
    model: "",
    models: Object.freeze([]),
    custom: true,
  }),
});

function normalizeBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function connectorById(id) {
  return MODEL_CONNECTORS[id] || MODEL_CONNECTORS["openai-compatible"];
}

function inferConnectorId(baseUrl, protocol) {
  const normalized = normalizeBaseUrl(baseUrl).toLowerCase();
  for (const connector of Object.values(MODEL_CONNECTORS)) {
    if (connector.custom || !connector.baseUrl) continue;
    if (normalizeBaseUrl(connector.baseUrl).toLowerCase() === normalized) return connector.id;
  }
  return protocol === "anthropic-messages" ? "anthropic-compatible" : "openai-compatible";
}

function resolveConnector(input = {}) {
  const selected = connectorById(String(input.providerPreset || ""));
  const protocol =
    input.protocol === "anthropic-messages" || input.protocol === "openai-chat-completions"
      ? input.protocol
      : selected.protocol;
  return {
    providerPreset: selected.id,
    providerId: selected.providerId,
    protocol,
    baseUrl: normalizeBaseUrl(input.baseUrl || selected.baseUrl),
    model: String(input.model || selected.model || "").trim(),
  };
}

function publicConnectorCatalog() {
  return Object.values(MODEL_CONNECTORS).map((connector) => ({
    id: connector.id,
    label: connector.label,
    protocol: connector.protocol,
    providerId: connector.providerId,
    baseUrl: connector.baseUrl,
    model: connector.model,
    models: [...connector.models],
    custom: connector.custom,
  }));
}

module.exports = {
  MODEL_CONNECTORS,
  connectorById,
  inferConnectorId,
  normalizeBaseUrl,
  publicConnectorCatalog,
  resolveConnector,
};

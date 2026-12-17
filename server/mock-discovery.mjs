import { presets } from "./mock-data.mjs";

// Deterministic Mock of POST /api/v1/config/providers/models (PMC-1 §5). No network access, no upstream text in messages.
const blank = {
  display_name: null, kind: null, kind_source: null, unsupported_reason: null, context_window: null, max_output: null,
  input_modalities: [], output_modalities: [], supports_tools: null, supports_reasoning: null, supports_structured_output: null,
  default_dimension: null, supported_dimensions: [], max_dimension: null, dimension_param: null, owned_by: null,
  created_unix_ms: null, deprecated: null, metadata_source: null,
};
const entry = (remote_name, extra) => ({ ...blank, remote_name, ...extra });
const chat = (remote_name, extra = {}) => entry(remote_name, { kind: "chat", kind_source: "provider", metadata_source: "provider", ...extra });
const embed = (remote_name, extra = {}) => entry(remote_name, {
  kind: "embedding", kind_source: "registry", metadata_source: "merged", ...extra,
});

// Facts mirror the built-in registry of PMC-1 §5.3.
const registry = [
  [["openai", "openai_responses", "azure_openai"], embed("text-embedding-3-small", { default_dimension: 1536, max_dimension: 1536, dimension_param: true, owned_by: "system" })],
  [["openai", "openai_responses", "azure_openai"], embed("text-embedding-3-large", { default_dimension: 3072, max_dimension: 3072, dimension_param: true, owned_by: "system" })],
  [["openai", "openai_responses", "azure_openai"], embed("text-embedding-ada-002", { default_dimension: 1536, dimension_param: false, owned_by: "openai-internal" })],
  [["gemini"], embed("gemini-embedding-001", { default_dimension: 3072, supported_dimensions: [3072, 1536, 768], dimension_param: true })],
  [["dashscope"], embed("text-embedding-v4", { default_dimension: 1024, supported_dimensions: [2048, 1536, 1024, 768, 512, 256, 128, 64], dimension_param: true })],
  [["dashscope"], embed("text-embedding-v3", { default_dimension: 1024, dimension_param: true })],
  [["zhipu"], embed("embedding-3", { default_dimension: 2048, supported_dimensions: [2048, 1024, 512, 256], dimension_param: true })],
  [["mistral"], embed("mistral-embed", { default_dimension: 1024, dimension_param: false })],
  [["siliconflow"], embed("BAAI/bge-m3", { default_dimension: 1024, dimension_param: false })],
  [["dashscope"], embed("qwen3-vl-embedding", { input_modalities: ["text", "image", "video"], default_dimension: 2560, dimension_param: true, supported_dimensions: [2560, 2048, 1536, 1024, 768, 512, 256] })],
  [["typesafe_jev"], entry("jev-latest", { kind: "judge", kind_source: "registry", metadata_source: "registry" })],
];
const fromRegistry = (id) => registry.filter(([ids]) => ids.includes(id)).map(([, row]) => row);

const live = {
  openai: [
    chat("gpt-4.1", { context_window: 1047576, max_output: 32768, input_modalities: ["text", "image"], output_modalities: ["text"],
      supports_tools: true, supports_structured_output: true, owned_by: "system", created_unix_ms: 1744588800000 }),
    chat("gpt-4o", { context_window: 128000, max_output: 16384, input_modalities: ["text", "image"], output_modalities: ["text"],
      supports_tools: true, supports_structured_output: true, owned_by: "system", created_unix_ms: 1715558400000 }),
    chat("gpt-4o-mini", { context_window: 128000, max_output: 16384, input_modalities: ["text", "image"], output_modalities: ["text"],
      supports_tools: true, supports_structured_output: true, owned_by: "system", created_unix_ms: 1721260800000 }),
    ...fromRegistry("openai").filter((row) => row.remote_name !== "text-embedding-ada-002"),
    entry("whisper-1", { kind_source: "heuristic", unsupported_reason: "audio", owned_by: "openai-internal" }),
  ],
  anthropic: [
    chat("claude-haiku-4-5", { display_name: "Claude Haiku 4.5", context_window: 200000, max_output: 64000, input_modalities: ["text", "image"],
      supports_reasoning: true, supports_structured_output: true }),
    chat("claude-opus-4-1", { display_name: "Claude Opus 4.1", context_window: 200000, max_output: 32000, input_modalities: ["text", "image"],
      supports_reasoning: true, supports_structured_output: true }),
    chat("claude-sonnet-4-5", { display_name: "Claude Sonnet 4.5", context_window: 200000, max_output: 64000, input_modalities: ["text", "image"],
      supports_reasoning: true, supports_structured_output: true }),
  ],
  gemini: [
    chat("gemini-2.5-flash", { display_name: "Gemini 2.5 Flash", context_window: 1048576, max_output: 65536, supports_reasoning: true }),
    chat("gemini-2.5-pro", { display_name: "Gemini 2.5 Pro", context_window: 1048576, max_output: 65536, supports_reasoning: true }),
    ...fromRegistry("gemini"),
    entry("imagen-4.0-generate", { kind_source: "heuristic", unsupported_reason: "image" }),
  ],
  siliconflow: [
    chat("Qwen/Qwen3-32B", { context_window: 131072 }),
    ...fromRegistry("siliconflow"),
  ],
  ollama: [
    entry("llama3.2:3b", { kind: "chat", kind_source: "heuristic", metadata_source: "heuristic" }),
    entry("nomic-embed-text", { kind: "embedding", kind_source: "heuristic", metadata_source: "heuristic" }),
  ],
  mock: [
    entry("mock-chat", { kind: "chat", kind_source: "provider", metadata_source: "provider" }),
    entry("mock-embed", { kind: "embedding", kind_source: "provider", metadata_source: "provider", default_dimension: 1536, dimension_param: true }),
    entry("mock-judge", { kind: "judge", kind_source: "provider", metadata_source: "provider" }),
  ],
};

const protocolStyle = { open_ai_compat: "openai", anthropic: "anthropic", gemini: "gemini", typesafe_jev: "typesafe", mock: "mock" };

function sorted(models) {
  const unique = [...new Map(models.map((row) => [row.remote_name, row])).values()];
  return unique.sort((a, b) => Number(a.deprecated === true) - Number(b.deprecated === true) || (a.remote_name < b.remote_name ? -1 : a.remote_name > b.remote_name ? 1 : 0));
}

export function discoverModels(spec) {
  const preset = presets.find((row) => row.id === spec.preset);
  const protocol = spec.protocol ?? preset?.protocol ?? "open_ai_compat";
  const style = preset?.model_listing ?? protocolStyle[protocol] ?? "none";
  const endpoint = spec.endpoint ?? preset?.default_endpoint ?? "";
  const key = spec.preset ?? protocol;
  if (style === "none") {
    return { ok: true, mode: "catalog", source: "registry", latency_ms: 0, truncated: false,
      message: "该供应商不提供模型列表，请手动填写模型名（Azure 使用部署名）", models: sorted(fromRegistry(key)) };
  }
  if (style === "mock") {
    return { ok: true, mode: "mock", source: "provider", latency_ms: 0, truncated: false, message: "已获取 3 个模型", models: sorted(live.mock) };
  }
  if (/unreachable/i.test(endpoint)) {
    return { ok: false, mode: "live", source: "registry", latency_ms: 0, truncated: false,
      message: "无法连接供应商（超时或网络错误），已列出内置目录", models: sorted(fromRegistry(key)) };
  }
  const models = sorted(live[key] ?? (style === "typesafe" ? fromRegistry("typesafe_jev") : style === "openai"
    ? [chat(key + "-chat", { context_window: 65536 }), chat(key + "-reasoner", { context_window: 65536, supports_reasoning: true })]
    : []));
  return { ok: true, mode: "mock", source: "provider", latency_ms: 0, truncated: false, message: "已获取 " + models.length + " 个模型", models };
}

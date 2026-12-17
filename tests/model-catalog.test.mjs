import assert from "node:assert/strict";
import test from "node:test";
import {
  buildModelSpec, countByKind, detectPreset, effectiveKind, embeddingFit, fallbackSchema, formatTokens, kindSummary,
  hasMetadata, metadataChanges, modalityTags, modelFitsRole, modelIdFromRemoteName, providerImpact, providerProtocol, roleAccepts, stripCandidates, uniqueId, updateMetadata,
} from "../src/model-catalog.ts";

test("effectiveKind mirrors the backend inference order", () => {
  assert.equal(effectiveKind({ kind: "embedding", capabilities: ["text"] }, "typesafe_jev"), "embedding");
  assert.equal(effectiveKind({ capabilities: ["system_one"] }, "typesafe_jev"), "judge");
  assert.equal(effectiveKind({ capabilities: ["embedding"] }, "open_ai_compat"), "embedding");
  assert.equal(effectiveKind({ capabilities: ["embedding", "text"] }, "open_ai_compat"), "chat");
  assert.equal(effectiveKind({}, "anthropic"), "chat");
  assert.equal(effectiveKind({ kind: "bogus", capabilities: ["embedding"] }), "embedding");
});

test("roleAccepts follows the schema and treats custom roles as unconstrained", () => {
  assert.equal(roleAccepts(fallbackSchema, "attention_judge", "judge"), true);
  assert.equal(roleAccepts(fallbackSchema, "attention_judge", "chat"), true);
  assert.equal(roleAccepts(fallbackSchema, "attention_judge", "embedding"), false);
  assert.equal(roleAccepts(fallbackSchema, "language_speaker", "judge"), false);
  assert.equal(roleAccepts(fallbackSchema, "memory_embedder", "embedding"), true);
  assert.equal(roleAccepts(fallbackSchema, "memory_embedder", "chat"), false);
  assert.equal(roleAccepts(fallbackSchema, "my_custom_role", "embedding"), true);
  const narrowed = { ...fallbackSchema, roles: [{ role: "language_speaker", accepts: ["judge"] }] };
  assert.equal(roleAccepts(narrowed, "language_speaker", "chat"), false);
});

test("modelFitsRole keeps the legacy embedding clause and rejects id-less or protocol-less rows", () => {
  const legacy = { id: "old", capabilities: ["text", "embedding"] };
  assert.equal(modelFitsRole(fallbackSchema, "memory_embedder", legacy, "open_ai_compat"), true);
  assert.equal(modelFitsRole(fallbackSchema, "memory_embedder", { ...legacy, kind: "chat" }, "open_ai_compat"), false);
  assert.equal(modelFitsRole(fallbackSchema, "language_speaker", { id: "x", kind: "embedding" }, "open_ai_compat"), false);
  assert.equal(modelFitsRole(fallbackSchema, "language_speaker", { id: " " }, "open_ai_compat"), false);
  assert.equal(modelFitsRole(fallbackSchema, "language_speaker", { id: "x" }, undefined), false);
});

test("modelIdFromRemoteName normalizes and avoids collisions", () => {
  assert.equal(modelIdFromRemoteName("text-embedding-3-small", []), "text_embedding_3_small");
  assert.equal(modelIdFromRemoteName("BAAI/bge-m3", []), "baai_bge_m3");
  assert.equal(modelIdFromRemoteName("  --A..B--  ", []), "a_b");
  assert.equal(modelIdFromRemoteName("__", []), "model");
  assert.equal(modelIdFromRemoteName("", []), "model");
  assert.equal(modelIdFromRemoteName("gpt-4o", ["gpt_4o"]), "gpt_4o_2");
  assert.equal(modelIdFromRemoteName("gpt-4o", new Set(["gpt_4o", "gpt_4o_2"])), "gpt_4o_3");
  assert.equal(uniqueId("openai", ["openai", "openai_2"]), "openai_3");
});

test("embeddingFit classifies discovered models against the locked dimension", () => {
  assert.equal(embeddingFit({ default_dimension: 1536, max_dimension: 1536, dimension_param: true }, 1536), "native");
  assert.equal(embeddingFit({ default_dimension: 3072, max_dimension: 3072, dimension_param: true }, 1536), "reducible");
  assert.equal(embeddingFit({ default_dimension: 3072, supported_dimensions: [3072, 1536, 768], dimension_param: true }, 1536), "reducible");
  assert.equal(embeddingFit({ default_dimension: 1024, dimension_param: false }, 1536), "incompatible");
  assert.equal(embeddingFit({ default_dimension: 1024, max_dimension: 1024, dimension_param: true }, 1536), "incompatible");
  assert.equal(embeddingFit({ default_dimension: 3072, max_dimension: 3072, dimension_param: false }, 1536), "incompatible");
  assert.equal(embeddingFit({ default_dimension: 3072, max_dimension: 3072, dimension_param: null }, 1536), "unknown");
  assert.equal(embeddingFit({}, 1536), "unknown");
  assert.equal(embeddingFit({ default_dimension: 1024 }, null), "native");
  assert.equal(embeddingFit({}, undefined), "unknown");
});

test("formatTokens abbreviates thousands and millions", () => {
  assert.equal(formatTokens(512), "512");
  assert.equal(formatTokens(8192), "8K");
  assert.equal(formatTokens(128000), "128K");
  assert.equal(formatTokens(200000), "200K");
  assert.equal(formatTokens(1000000), "1M");
  assert.equal(formatTokens(1048576), "1M");
  assert.equal(formatTokens(1500000), "1.5M");
  assert.equal(formatTokens(-1), "");
});

test("buildModelSpec writes an explicit kind, snapshot, dimension and request flag", () => {
  const options = { id: "m", provider: "p", lockedDimension: 1536, now: 1764720000000 };
  const reducible = buildModelSpec({ remote_name: "text-embedding-3-large", kind: "embedding", default_dimension: 3072,
    max_dimension: 3072, dimension_param: true, metadata_source: "merged" }, options);
  assert.deepEqual(reducible, { id: "m", provider: "p", remote_name: "text-embedding-3-large", kind: "embedding", dimension: 1536,
    request_dimension: true, metadata: { max_dimension: 3072, source: "provider", fetched_at_unix_ms: 1764720000000 } });
  const native = buildModelSpec({ remote_name: "text-embedding-3-small", kind: "embedding", default_dimension: 1536,
    max_dimension: 1536, dimension_param: true, metadata_source: "registry" }, options);
  assert.equal(native.request_dimension, undefined);
  assert.equal(native.dimension, 1536);
  const chat = buildModelSpec({ remote_name: "claude-x", display_name: "Claude X", kind: "chat", context_window: 200000,
    max_output: 64000, input_modalities: ["text", "image"], output_modalities: [], supports_tools: true, supports_reasoning: false,
    metadata_source: "provider" }, { ...options, protocol: "anthropic" });
  assert.deepEqual(chat, { id: "m", provider: "p", remote_name: "claude-x", kind: "chat", display_name: "Claude X",
    metadata: { context_window: 200000, max_output: 64000, input_modalities: ["text", "image"], supports_tools: true,
      supports_reasoning: false, source: "provider", fetched_at_unix_ms: 1764720000000 }, capabilities: ["prompt_cache_breakpoint"] });
  const same = buildModelSpec({ remote_name: "same", display_name: "same", kind: "chat" }, options);
  assert.deepEqual(same, { id: "m", provider: "p", remote_name: "same", kind: "chat" });
  assert.equal(buildModelSpec({ remote_name: "h", kind: "chat", metadata_source: "heuristic" }, options).metadata.source, "heuristic");
});

test("provider deletion impact lists models and the route candidates that disappear", () => {
  const models = [{ id: "a", provider: "p1" }, { id: "b", provider: "p2" }, { id: "c", provider: "p1" }];
  const routes = { x: { models: ["a", "b"], temperature: 0.5 }, y: { models: ["c"] }, z: { models: ["b"] } };
  const impact = providerImpact("p1", models, routes);
  assert.deepEqual(impact.removedModels, ["a", "c"]);
  assert.deepEqual(impact.touchedRoutes, [{ role: "x", models: ["a"] }, { role: "y", models: ["c"] }]);
  assert.deepEqual(stripCandidates(routes, impact.removedModels), { x: { models: ["b"], temperature: 0.5 }, y: { models: [] }, z: { models: ["b"] } });
});

test("supplementing metadata preserves explicit false, runtime settings, manual values and local identity", () => {
  const provider = { id: "p", protocol: "anthropic" };
  const model = { id: "local", display_name: "Custom", provider: "p", remote_name: "chat-v1",
    temperature: 0.6, max_output_tokens: 500, capabilities: ["structured_json"],
    metadata: { source: "manual", supports_tools: false, max_output: 2048, input_modalities: ["text"], fetched_at_unix_ms: 1 } };
  const item = { remote_name: "chat-v1", display_name: "New", kind: "chat", metadata_source: "merged",
    context_window: 32000, max_output: null, input_modalities: [], supports_tools: true, supports_reasoning: false };
  const diff = metadataChanges(model.metadata, item);
  assert.deepEqual(diff.map(d => [d.key, d.conflict]), [["context_window", false], ["supports_tools", true], ["supports_reasoning", false]]);
  const picked = new Set(diff.filter(d => !d.conflict).map(d => d.key));
  const updated = updateMetadata(model, provider, item, picked, 10);
  assert.deepEqual(updated, { ...model, metadata: { ...model.metadata, context_window: 32000, supports_reasoning: false, fetched_at_unix_ms: 10 } });
  assert.equal(model.metadata.context_window, undefined);
  assert.equal(updateMetadata(updated, provider, item, picked, 20), updated);
  assert.equal(updateMetadata(updated, provider, item, new Set(["supports_tools"]), 30).metadata.supports_tools, true);
});

test("a metadata refresh is a no-op for another identity, another kind or a name-only listing", () => {
  const provider = { id: "p", protocol: "open_ai_compat" };
  const model = { id: "embed", provider: "p", remote_name: "e", capabilities: ["embedding"], dimension: 1536, request_dimension: false };
  const item = { remote_name: "e", kind: "embedding", max_dimension: 3072, default_dimension: 3072, metadata_source: "registry" };
  const selected = new Set(["max_dimension", "dimension", "request_dimension"]);
  assert.equal(updateMetadata(model, { ...provider, id: "other" }, item, selected, 3), model);
  for (const row of [{ ...item, remote_name: "E" }, { ...item, kind: "chat" }, { ...item, kind: null }, { ...item, max_dimension: undefined }]) {
    assert.equal(updateMetadata(model, provider, row, selected, 3), model);
  }
  assert.equal(updateMetadata(model, provider, item, new Set(), 3), model);
  assert.deepEqual(updateMetadata(model, provider, item, selected, 3), {
    ...model, metadata: { max_dimension: 3072, source: "registry", fetched_at_unix_ms: 3 },
  });
  assert.equal(hasMetadata({ source: "provider", fetched_at_unix_ms: 3 }), false);
  assert.equal(hasMetadata({ supports_tools: false }), true);
});

test("modality tags commit only complete entries and normalize Chinese punctuation, case and duplicates", () => {
  assert.deepEqual(modalityTags(" Text,image， AUDIO\ntext,, "), ["text", "image", "audio"]);
  assert.deepEqual(modalityTags("，, "), []);
});

test("detectPreset matches endpoint origins and prefers the same protocol", () => {
  const presets = [
    { id: "openai", protocol: "open_ai_compat", default_endpoint: "https://api.openai.com/v1" },
    { id: "moonshot", protocol: "open_ai_compat", default_endpoint: "https://api.moonshot.cn/v1",
      endpoint_variants: [{ endpoint: "https://api.moonshot.cn/v1" }, { endpoint: "https://api.moonshot.ai/v1" }] },
    { id: "azure", protocol: "open_ai_compat", default_endpoint: "" },
  ];
  assert.equal(detectPreset("https://api.moonshot.ai/v1/chat", presets)?.id, "moonshot");
  assert.equal(detectPreset("https://api.openai.com", presets)?.id, "openai");
  assert.equal(detectPreset("not a url", presets), undefined);
  assert.equal(detectPreset("", presets), undefined);
  assert.equal(detectPreset("https://example.test/v1", presets), undefined);
});

test("provider protocol resolution and per-kind counts", () => {
  const presets = [{ id: "anthropic", protocol: "anthropic" }];
  assert.equal(providerProtocol({ id: "a", preset: "anthropic" }, presets), "anthropic");
  assert.equal(providerProtocol({ id: "a", preset: "anthropic", protocol: "gemini" }, presets), "gemini");
  assert.equal(providerProtocol({ id: "a" }, presets, "mock"), "mock");
  const counts = countByKind([{ kind: "chat" }, { capabilities: ["text"] }, { capabilities: ["embedding"] }], "open_ai_compat");
  assert.deepEqual(counts, { chat: 2, embedding: 1, judge: 0 });
  assert.equal(kindSummary(counts), "对话 2 · 嵌入 1");
});

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { streamSSE } from "hono/streaming";
import { parse, stringify } from "smol-toml";
import { createUsage } from "./mock-usage.mjs";
import { createMemory, drives, embeddingSpace, groupLabel, initialConfig, lockedFields, modelSchema, presets, privateLabel, publicLabel, roleAccepts } from "./mock-data.mjs";
import { discoverModels } from "./mock-discovery.mjs";

export const MOCK_BEARER = "pcs-demo";
const targets = new Set(["runtime", "models", "persona", "seeds"]);
const identities = new Set(["PrincipalVerified", "TrustedPeer", "UntrustedExternal"]);
const integrityRank = { UntrustedExternal: 0, TrustedPeer: 1, PrincipalVerified: 2 };
const disclosureTiers = ["shareable", "discretionary", "sealed"];
const initialTasks = [
  { task_id: "019b6000-1000-7000-8000-000000000001", arena_key: "public", action_id: "speak", track_id: "speech", label: publicLabel, started_mono_ms: 31000 },
  { task_id: "019b6000-1000-7000-8000-000000000002", arena_key: "group", action_id: "introspection", track_id: null, label: groupLabel, started_mono_ms: 38000 },
];

function exactObject(value, keys) {
  return value && typeof value === "object" && Object.keys(value).length === keys.length &&
    keys.every((key) => typeof value[key] === "string");
}

function canRead(label, clearance) {
  if (label === "Public" || clearance === "PrincipalPrivate") return true;
  return label?.ArenaScoped !== undefined && label.ArenaScoped === clearance?.ArenaScoped;
}

function scopeKey(scope) {
  if (scope === "Public" || scope === "PrincipalPrivate") return scope;
  if (exactObject(scope, ["ArenaScoped"]) && scope.ArenaScoped.trim()) return "ArenaScoped:" + scope.ArenaScoped;
}

function projectEntity(entity, scope) {
  const scoped_facets = entity.scoped_facets.filter((facet) => canRead(facet.confidentiality, scope));
  const applicable = scoped_facets.find((facet) => scopeKey(facet.confidentiality) === scopeKey(scope)) ??
    scoped_facets.find((facet) => facet.confidentiality === "Public");
  return { ...entity, trust: applicable?.trust ?? null, warmth: applicable?.warmth ?? null, scoped_facets };
}

// MC-1 §5: how one live episode reaches a recall in an arena with clearance C for a viewer with integrity I.
function releaseOf(hit, clearance, agent, viewer, related) {
  if (canRead(hit.label.confidentiality, clearance)) return "native";
  if (!agent) return null;
  if (hit.disclosure === "shareable") return "shareable";
  const trusted = integrityRank[viewer] >= integrityRank.TrustedPeer;
  if (hit.disclosure === "discretionary" && clearance !== "Public" && trusted) return "discretionary";
  return trusted && related(hit) ? "pointer" : null;
}

function validAttachments(parts) {
  return !(!Array.isArray(parts) || parts.length > 16 || parts.some(p => typeof p?.data_base64 !== "string" ||
        !p.data_base64 || !/^image\/[a-z0-9.+-]{1,64}$/.test(p.media_type) ||
        Buffer.from(p.data_base64, "base64").toString("base64") !== p.data_base64) ||
        parts.reduce((n, p) => n + Buffer.byteLength(p.data_base64, "base64"), 0) > 10 * 1024 * 1024);
}

function recallMemory(memory, arena, body) {
  // The mock has no visual embedding model. An empty text must not match every memory.
  if (!body.query.trim()) return { arena_key: arena.arena_key, clearance: arena.clearance, query: "", hits: [], entities: [], activated_entities: [] };
  const normalized = body.query.trim().toLowerCase();
  const terms = normalized.split(/\s+/u);
  const matches = (text) => terms.every((term) => text.toLowerCase().includes(term));
  const named = (id) => memory.entities.some((entity) => entity.entity_id === id && [entity.canonical_name, ...entity.aliases].some(matches));
  const related = (hit) => matches(hit.content) || hit.entity_ids.some(named);
  const agent = body.as_agent === true;
  const viewer = body.viewer_integrity ?? "TrustedPeer";
  const visible = memory.hits.filter((hit) => canRead(hit.label.confidentiality, arena.clearance));
  const now = Date.now();
  const current = memory.hits.filter((hit) => hit.valid_from_unix_ms <= now && hit.valid_until_unix_ms === null);
  const releases = new Map(current.map((hit) => [hit, releaseOf(hit, arena.clearance, agent, viewer, related)]));
  const live = current.filter((hit) => releases.get(hit) === "native");
  const released = current.filter((hit) => ["shareable", "discretionary"].includes(releases.get(hit)));
  // Use only the arena's visible, live edges for personalized diffusion.
  const edges = new Map();
  function link(from, to) {
    if (!edges.has(from)) edges.set(from, []);
    edges.get(from).push(to);
  }
  for (const hit of live) {
    edges.set(hit.episode_id, []);
    for (const id of hit.entity_ids) {
      link(hit.episode_id, "entity:" + id);
      link("entity:" + id, hit.episode_id);
    }
  }
  const seeds = live.filter((hit) => matches(hit.content)).map((hit) => hit.episode_id);
  for (const entity of memory.entities) {
    const key = "entity:" + entity.entity_id;
    if (edges.has(key) && [entity.canonical_name, ...entity.aliases].some(matches)) seeds.push(key);
  }
  const restart = new Map(seeds.map((key) => [key, 1 / seeds.length]));
  let scores = restart;
  for (let iteration = 0; iteration < 24 && restart.size; iteration++) {
    const next = new Map([...restart].map(([key, weight]) => [key, 0.2 * weight]));
    for (const [from, weight] of scores) {
      const neighbors = edges.get(from);
      for (const to of neighbors.length ? neighbors : [from]) {
        next.set(to, (next.get(to) ?? 0) + 0.8 * weight / Math.max(neighbors.length, 1));
      }
    }
    scores = next;
  }
  // A released copy carries the viewer's clearance and keeps the original in `released_from`.
  const project = (hit, release) => {
    const label = release === "native" ? hit.label : { ...hit.label, confidentiality: arena.clearance };
    return { ...hit, label, ...label, release, released_from: release === "native" ? null : hit.label.confidentiality,
      linked_entities: hit.entity_ids, invalidated_at: hit.valid_until_unix_ms };
  };
  const history = body.include_invalidated ? visible.filter((hit) => hit.valid_until_unix_ms !== null && matches(hit.content)) : [];
  const limit = Math.min(100, Math.max(1, Number.isInteger(body.limit) ? body.limit : 12));
  const ranked = [...live, ...released, ...history].map((hit) => {
    const ppr_score = scores.get(hit.episode_id) ?? 0;
    return { ...project(hit, releases.get(hit) ?? "native"), ppr_score, score: ppr_score * 0.4 + (matches(hit.content) ? 0.6 : 0) };
  }).filter((hit) => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
  // Pointers reveal existence only: no content, only entities visible here, outside ranking, at most two.
  const entityVisible = (id) => memory.entities.some((entity) => entity.entity_id === id &&
    entity.scoped_facets.some((facet) => canRead(facet.confidentiality, arena.clearance)));
  const pointers = current.filter((hit) => releases.get(hit) === "pointer").slice(0, 2).map((hit) => {
    const entity_ids = hit.entity_ids.filter(entityVisible);
    return { ...project(hit, "pointer"), content: "", entity_ids, linked_entities: entity_ids, ppr_score: 0, score: 0 };
  });
  const hits = [...ranked, ...pointers];
  const activated_entities = memory.entities.map(({ entity_id, canonical_name }) =>
    ({ entity_id, canonical_name, ppr_score: scores.get("entity:" + entity_id) ?? 0 }),
  ).filter((entity) => entity.ppr_score > 0).sort((a, b) => b.ppr_score - a.ppr_score);
  const ids = new Set([...hits.flatMap((hit) => hit.entity_ids), ...activated_entities.map((entity) => entity.entity_id)]);
  const entities = memory.entities.filter((entity) => ids.has(entity.entity_id)).map((entity) => projectEntity(entity, arena.clearance));
  return { arena_key: arena.arena_key, clearance: arena.clearance, query: body.query, hits, entities, activated_entities };
}

const kindProtocols = Object.fromEntries(modelSchema.kinds.map(({ kind, protocols }) => [kind, protocols]));

function providerProtocol(provider) {
  return provider?.protocol ?? presets.find((item) => item.id === provider?.preset)?.protocol ?? "open_ai_compat";
}

// Mirrors `ModelSpec::effective_kind` (PMC-1 §1.3).
function effectiveKind(model, protocol) {
  if (model.kind) return model.kind;
  if (protocol === "typesafe_jev") return "judge";
  const caps = Array.isArray(model.capabilities) ? model.capabilities : [];
  return caps.includes("embedding") && !caps.includes("text") ? "embedding" : "chat";
}

// Mirrors compile_routing_config's kind, metadata and role checks (PMC-1 §2) with the backend's error wording.
function checkModels(value, fail) {
  const errors = [];
  const protocols = new Map(value.providers.map((provider) => [provider.id, providerProtocol(provider)]));
  const kinds = new Map();
  for (const model of value.models) {
    const id = model?.id;
    const protocol = protocols.get(model?.provider);
    const kind = effectiveKind(model ?? {}, protocol);
    kinds.set(id, { kind, legacyEmbedding: !model?.kind && Array.isArray(model?.capabilities) && model.capabilities.includes("embedding") });
    const caps = Array.isArray(model?.capabilities) ? model.capabilities : [];
    const where = "models." + id;
    if (model?.kind) {
      if (!Object.hasOwn(kindProtocols, model.kind)) { errors.push(fail(where + ".kind", "model '" + id + "' has unknown kind '" + model.kind + "'")); continue; }
      if (protocol && !kindProtocols[model.kind].includes(protocol)) {
        errors.push(fail(where + ".kind", "model '" + id + "' kind '" + model.kind + "' is not supported by " + protocol + " provider '" + model.provider + "'"));
      }
      if (model.kind === "embedding") {
        if (!Number.isInteger(model.dimension) || model.dimension < 1) errors.push(fail(where + ".dimension", "model '" + id + "' kind 'embedding' requires a positive dimension"));
        if (caps.includes("text") || caps.includes("system_one")) errors.push(fail(where + ".capabilities", "model '" + id + "' kind 'embedding' must not declare text or system_one capabilities"));
      } else {
        if (model.dimension !== undefined) errors.push(fail(where + ".dimension", "model '" + id + "' kind '" + model.kind + "' must not set dimension"));
        if (model.request_dimension === true) errors.push(fail(where + ".request_dimension", "model '" + id + "' kind '" + model.kind + "' must not set request_dimension"));
        if (caps.includes("embedding")) errors.push(fail(where + ".capabilities", "model '" + id + "' kind '" + model.kind + "' must not declare the embedding capability"));
      }
    }
    if (model?.request_dimension === true && kind !== "embedding") errors.push(fail(where + ".request_dimension", "model '" + id + "' sets request_dimension but is not an embedding model"));
    if (typeof model?.display_name === "string" && [...model.display_name].length > 200) errors.push(fail(where + ".display_name", "model '" + id + "' display_name exceeds 200 characters"));
    for (const field of ["context_window", "max_output", "max_dimension"]) {
      const number = model?.metadata?.[field];
      if (number !== undefined && !(Number.isFinite(number) && number > 0)) errors.push(fail(where + ".metadata." + field, "model '" + id + "' metadata." + field + " must be positive"));
    }
  }
  for (const [role, route] of Object.entries(value.routes)) {
    if (!Array.isArray(route?.models) || new Set(route.models).size !== route.models.length ||
        route.models.some((id) => !kinds.has(id))) {
      errors.push(fail("routes." + role + ".models", "候选必须是已配置且不重复的模型"));
      continue;
    }
    const accepted = roleAccepts[role];
    for (const id of route.models) {
      const { kind, legacyEmbedding } = kinds.get(id);
      if (accepted && !accepted.includes(kind) && !(role === "memory_embedder" && legacyEmbedding)) {
        errors.push(fail("routes." + role + ".models", "route '" + role + "' accepts " + accepted.join("/") + ", model '" + id + "' is " + kind));
      }
    }
    if (role === "memory_embedder" && route.models.some((id) => value.models.find((model) => model.id === id)?.dimension !== embeddingSpace.dimension)) {
      errors.push(fail("routes.memory_embedder.dimension", "当前向量维度锁定为 " + embeddingSpace.dimension));
    }
  }
  return errors;
}

function modelStatus(config) {
  return config.models.providers.map((provider) => {
    const preset = presets.find((item) => item.id === provider.preset);
    const env = provider.api_key_env ?? preset?.default_api_key_env ?? "";
    const auth_required = provider.auth_required ?? preset?.auth_required ?? true;
    const env_present = ["PCS_LLM_API_KEY", "ANTHROPIC_API_KEY"].includes(env);
    const credential_configured = Boolean(provider.api_key);
    return { id: provider.id, preset: provider.preset ?? null,
      protocol: provider.protocol ?? preset?.protocol ?? "open_ai_compat",
      endpoint: provider.endpoint ?? preset?.default_endpoint ?? "", api_key_env: env, auth_required,
      env_present, credential_configured, auth_source: env_present ? "env" : credential_configured ? "inline" : "none",
      credential_ready: !auth_required || env_present || credential_configured };
  });
}

function checkConfig(target, value, current) {
  const fail = (path, message) => ({ path, message });
  const errors = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return [fail(target, "配置需要 TOML 表")];
  function checkKeys(item, path) {
    if (!item || typeof item !== "object") return;
    for (const [key, child] of Object.entries(item)) {
      const location = path + "." + key;
      if (key === "api_key" && /^models\.providers\.\d+$/.test(path) && typeof child === "string" && child.trim() && child !== "[redacted]") continue;
      if (/^(api_key|access_token|secret|password|authorization|x-api-key|x-goog-api-key|api-key)$/i.test(key)) {
        errors.push(fail(location, "凭证请使用环境变量引用"));
      } else checkKeys(child, location);
    }
  }
  checkKeys(value, target);
  if (target === "runtime") {
    const qos = value.qos;
    if (!Number.isInteger(qos?.max_concurrent_requests) || qos.max_concurrent_requests < 1 ||
        !Number.isInteger(qos.realtime_reserved_slots) || qos.realtime_reserved_slots < 0 ||
        qos.realtime_reserved_slots > qos.max_concurrent_requests) errors.push(fail("qos", "并发槽位与前台预留不匹配"));
    for (const field of ["sqlite_path", "control_plane.bind_addr", "control_plane.auth_token_env"]) {
      const read = (object) => field.split(".").reduce((node, key) => node?.[key], object);
      if (read(value) !== read(current)) errors.push(fail(field, "当前字段需要重启才能修改"));
    }
  } else if (target === "models") {
    if (!Array.isArray(value.providers) || !Array.isArray(value.models) || !value.routes || typeof value.routes !== "object") {
      return [...errors, fail(target, "缺少供应商、模型或任务路由表")];
    }
    for (const key of ["providers", "models"]) {
      const ids = value[key].map((item) => item?.id);
      if (ids.some((id) => typeof id !== "string" || !id.trim()) || new Set(ids).size !== ids.length) errors.push(fail(key, "标识不能为空或重复"));
    }
    if (!errors.length) errors.push(...checkModels(value, fail));
  } else if (target === "persona" && (!value.display_name?.trim?.() || !value.persona_id?.trim?.())) {
    errors.push(fail("display_name", "人格名称与标识不能为空"));
  } else if (target === "seeds" && (!Array.isArray(value.seed_entities) || !Array.isArray(value.seed_episodes))) {
    errors.push(fail(target, "先验实体和先验情景记忆须为数组"));
  }
  return errors;
}

function redactModels(value) {
  if (!Array.isArray(value?.providers)) return value;
  return { ...value, providers: value.providers.map((provider) => provider.api_key ? { ...provider, api_key: "[redacted]" } : provider) };
}

function validate(target, body, current) {
  const fail = (errors) => ({ report: { valid: false, errors, normalized_toml: null, diff_toml: null } });
  try {
    if (!targets.has(target) || (typeof body?.toml !== "string" && !body?.structured) ||
        (typeof body?.toml === "string" && body.structured !== undefined)) {
      return fail([{ path: target, message: "请指定配置目标与一份 TOML 或结构化草稿" }]);
    }
    let value;
    try { value = typeof body.toml === "string" ? parse(body.toml) : body.structured; }
    catch { return fail([{ path: target, message: "TOML 语法无效" }]); }
    if (target === "models" && Array.isArray(value?.providers)) {
      value = { ...value, providers: value.providers.map((provider) => {
        const { credential_configured, ...spec } = provider;
        if (spec.api_key !== "[redacted]") return spec;
        const previous = current?.providers?.find((p) => p.id === spec.id);
        return { ...spec, api_key: previous?.api_key ?? "[redacted]" };
      }) };
      // `effective_kind` is a read-only projection and never part of the stored document.
      if (Array.isArray(value.models)) value = { ...value, models: value.models.map(({ effective_kind, ...model }) => model) };
    }
    const errors = checkConfig(target, value, current);
    if (errors.length) return fail(errors);
    const before = stringify(target === "models" ? redactModels(current) : current);
    const after = stringify(target === "models" ? redactModels(value) : value);
    const diff = before === after ? "" : "--- 当前配置\n+++ 待保存配置\n" +
      before.trimEnd().split("\n").map((line) => "-" + line).join("\n") + "\n" +
      after.trimEnd().split("\n").map((line) => "+" + line).join("\n");
    return { value, report: { valid: true, errors: [], normalized_toml: after,
      diff_toml: diff || (target === "models" && JSON.stringify(value) !== JSON.stringify(current) ? "凭证已修改 · 内容已隐藏" : "") } };
  } catch {
    return fail([{ path: target, message: "无法校验此配置文档" }]);
  }
}

import { createPluginMock } from "./mock-plugins.mjs";
import { createTraceMock } from "./mock-traces.mjs";
import { createMemoryMock } from "./mock-memory.mjs";
import { createBillingMock } from "./mock-billing.mjs";

export function createMock() {
  const now = Date.now();
  const config = initialConfig();
  const memory = createMemory(now, config.persona.display_name);
  const usage = createUsage();
  const billingMock = createBillingMock(usage, () => config.models);
  const traceMock = createTraceMock(hours => billingMock.retention(hours));
  const pluginMock = createPluginMock(() => config.models);
  // PMC-1 §5.4: live embedder identity next to the boot-time embedding space.
  const embedderOf = () => {
    const model = config.models.models.find((row) => row.id === config.models.routes.memory_embedder?.models?.[0]);
    return { id: model?.id ?? null, remote: model?.remote_name ?? null, provider: model?.provider ?? null };
  };
  const startupEmbedder = embedderOf();
  const embeddingView = () => {
    const current = embedderOf();
    return { ...embeddingSpace, current_model_id: current.id, current_remote_name: current.remote, current_provider_id: current.provider,
      identity_drift: current.provider !== startupEmbedder.provider || current.remote !== startupEmbedder.remote };
  };
  let version = 7;
  let waveNumber = 12;
  let tasks = initialTasks.slice();
  const prediction = { exposed: 0, reported: 0, welcomed: 0, brier: null };
  const attempts = [{
    task_id: randomUUID(), action: "speak", arena: "public", label: publicLabel, sender: "peer:alice", trigger_seq: 42,
    issued_at: now - 90000, observed_at: now - 85000, delivered_segments: 2, complete: true, prediction, revision: 1,
    assessment: { id: randomUUID(), at: now - 81000, source: "interpretation", reception: "welcome", defer_until: null },
  }];
  const demoGoalId = randomUUID();
  const concernId = randomUUID();
  const adoptedWave = randomUUID();
  const trialTask = randomUUID();
  const exampleRoute = "ext.route.data.23b87da89bf64a3590b703b8f9d7fca1";
  const exampleGeneration = randomUUID();
  const arenas = [
    { arena_key: "public", arena_seq: 42, turns: 36, clearance: "Public", recent_turns: [
      { arena_seq: 41, role: "User", content: "今天的运行怎么样？", label: publicLabel, unix_ts: now - 90000 },
      { arena_seq: 42, role: "Assistant", content: "还挺平稳的。我正在整理刚才的观察笔记。", label: publicLabel, unix_ts: now - 85000 },
    ] },
    { arena_key: "group", arena_seq: 18, turns: 18, clearance: { ArenaScoped: "group" }, recent_turns: [
      { arena_seq: 18, role: "User", content: "示例联系人 B 发来了一组新的测量数据。", label: groupLabel, unix_ts: now - 60000 },
    ] },
    { arena_key: "private", arena_seq: 7, turns: 7, clearance: "PrincipalPrivate", recent_turns: [
      { arena_seq: 6, role: "Summary", content: "记录一次离线联调的约定。", label: privateLabel, unix_ts: now - 70000 },
      // MC-1 §1.4: an idle DMN stimulus keeps the arena sequence but never enters dialogue history.
      { arena_seq: 7, role: "User", content: "静下来核对一件尚未确认的事；没有需要处理的就安静结束，不必开口。", label: privateLabel, unix_ts: now - 55000, internal: true },
    ] },
  ];
  const memoryMock = createMemoryMock(memory, arenas, canRead);
  const listeners = new Set();
  const visibleEvent = (name, data, principal) => {
    if (principal) return data;
    if (name === "SystemReloaded") return data;
    if (data.confidentiality !== "Public" || name === "AgencyDecision" || name === "GoalEvidenceApplied" || name === "ModelCallTrace" || name === "MindTick") return null;
    const { summary_preview: _privateSummary, ...publicData } = data;
    return publicData;
  };
  const mono = () => Date.now() - now + 46000;
  const publish = (name, data) => {
    if (name === "ModelCallTrace") {
      billingMock.record(data);
      usage.record(data);
    }
    traceMock.record(name, data);
    for (const listener of listeners) {
      const view = visibleEvent(name, data, listener.principal);
      if (!view) continue;
      if (listener.pending.length === 32) listener.pending.shift();
      listener.pending.push([name, view]);
      listener.wake?.();
    }
  };
  const tickDrives = () => ({
    ...drives, energy: +(drives.energy + Math.sin((Date.now() - now) / 36000) * 0.05).toFixed(3),
    certainty: +(drives.certainty + Math.sin((Date.now() - now) / 21000) * 0.032).toFixed(3),
  });
  const scopeOf = (arena) => arenas.find((item) => item.arena_key === arena)?.clearance;
  const story = (arena, key, seq, integrity = "PrincipalVerified") => [
    ["PerceptStamped", { arena_key: arena, arena_seq: seq, origin_class: "External", integrity, confidentiality: scopeOf(arena) }],
    ["AttentionAssessed", { arena_key: arena, trigger_seq: seq, gear: "Gear2", salience: 0.61, passed: true, confidentiality: scopeOf(arena) }],
    ["ConsciousWaveBroadcast", { wave_id: key, arena_key: arena, gear: "Gear2", trigger_seq: seq, action_ids: ["speak"], confidentiality: scopeOf(arena) }],
    ["ModelCallTrace", { wave_id: key, arena_key: arena, task_role: "executive_planner", provider_id: "anthropic_main", model_id: "claude_sonnet", protocol: "anthropic", qos: "realtime", usage_tokens: 72, fallback_index: 0, latency_ms: 164, ok: true }],
    ["TaskStateChanged", { wave_id: key, arena_key: arena, task_id: initialTasks[0].task_id, action_id: "speak", phase: "started", duration_ms: null, confidentiality: scopeOf(arena) }],
    ["OutcomeVerified", { wave_id: key, arena_key: arena, task_id: initialTasks[0].task_id, succeeded: true, interrupted: false, delivered_chars: 28, confidentiality: scopeOf(arena) }],
  ];
  const firstWave = randomUUID(), updateWave = randomUUID();
  const choice = (trigger_seq, source, disposition, wave_id, concern_revision, goal_id = null) => ["AgencyDecision", {
    arena_key:"private", trigger_seq, wave_id, source, disposition, concern_id:concernId, concern_revision,
    ...(disposition === "offered" ? { competition:{value:0.24,alternative:0.13,candidates:3,effort:0.04,switching:0.02} } : {}),
    goal_id, goal_revision:goal_id ? 1 : null, proposed:disposition === "adopted", action_count:0,
  }];
  const initialEvents = [
    ...story("public", "wave-12", 42),
    ...usage.traces.map((trace) => ["ModelCallTrace", trace]),
    ["PerceptStamped", { arena_key: "private", arena_seq: 7, origin_class: "InternalDmn", confidentiality: "PrincipalPrivate" }],
    ["ConsciousWaveBroadcast", { wave_id: "wave-11", arena_key: "private", gear: "Gear3", trigger_seq: 7, confidentiality: "PrincipalPrivate" }],
    ["AttentionAssessed", { arena_key: "group", trigger_seq: 18, gear: "Gear0", salience: 0.15, confidentiality: scopeOf("group") }],
    ["ConsciousWaveBroadcast", { wave_id: "wave-09", arena_key: "public", gear: "Gear1", trigger_seq: 41, confidentiality: "Public" }],
  ];

  // Keep synthetic decision text only in the authorized state. History stores identifiers and enums.
  const decisions = [
    choice(3, "observation", "recorded", firstWave, 2),
    choice(4, "concern", "offered", null, 2),
    choice(4, "concern", "declined", randomUUID(), 2),
    choice(5, "observation", "recorded", updateWave, 3),
    choice(6, "concern", "offered", null, 3),
    ["PlanningMemory", { arena_key:"private", trigger_seq:6, wave_id:adoptedWave, recalled:[], compiled:[], pointers:[] }],
    ["ConsciousWaveBroadcast", { arena_key:"private", trigger_seq:6, wave_id:adoptedWave, action_ids:[], gear:"Gear3" }],
    choice(6, "concern", "adopted", adoptedWave, 3, demoGoalId),
  ];
  traceMock.seed([...decisions, ...initialEvents]);

  function mockStream(c, principal) {
    return streamSSE(c, async (stream) => {
      const send = (event, data) => stream.writeSSE({ event: event === "lagged" ? event : "telemetry", data: JSON.stringify(event === "lagged" ? data : { [event]: data }) });
      const pending = [...decisions, ...initialEvents].flatMap(([name, data]) => {
        const view = visibleEvent(name, data, principal);
        return view ? [[name, view]] : [];
      });
      const listener = { principal, pending, wake: undefined };
      listeners.add(listener);
      stream.onAbort(() => listener.wake?.());
      let tick = 0;
      let nextTick = Date.now();
      try {
        await send("SubscriberHighWater", { subscriber: "attention", queued: 12 });
        while (!stream.aborted) {
          for (const [event, data] of pending.splice(0)) await send(event, data);
          if (Date.now() >= nextTick) {
            if (principal && tick > 0 && tick % 6 === 0) await send("lagged", { skipped: 4 });
            else if (tick > 0 && tick % 3 === 0) await send("SubscriberOverloaded", { subscriber: "actuation", cap: 256 });
            if (principal) await send("MindTick", { root_drives: tickDrives(), updated_mono_ms: mono() });
            nextTick = Date.now() + 1100;
            tick++;
          }
          if (pending.length || stream.aborted) continue;
          await new Promise((resolve) => {
            const timer = setTimeout(() => listener.wake(), Math.max(0, nextTick - Date.now()));
            timer.unref();
            listener.wake = () => {
              clearTimeout(timer);
              listener.wake = undefined;
              resolve();
            };
          });
        }
      } finally {
        listeners.delete(listener);
      }
    });
  }

  function appendTurn(arena, turn) {
    arena.turns++;
    arena.recent_turns = [...arena.recent_turns, { ...turn, unix_ts: Date.now() }].slice(-12);
  }

  async function reply(arena, turn, task, wave_id) {
    const issued_at = Date.now();
    const { arena_key, task_id, action_id, started_mono_ms } = task;
    const { arena_seq } = turn;
    const confidentiality = turn.label.confidentiality;
    const event = { wave_id, arena_key, task_id, arena_seq, confidentiality };
    publish("TaskStateChanged", { ...event, action_id, phase: "started", duration_ms: null });
    const segments = ["收到这条测试感知。", "我正在模拟逐句交付。", "本次回复已完成。"];
    const delivered = [];
    for (const [segment_index, text] of segments.entries()) {
      await delay(300);
      if (!tasks.includes(task)) break;
      publish("SpeechSegmentDelivered", { arena_key, task_id, arena_seq, segment_index, text, confidentiality });
      delivered.push(text);
    }
    await delay(180);
    const interrupted = !tasks.includes(task);
    const content = delivered.join("");
    if (content) appendTurn(arena, { arena_seq, role: "Assistant", content, label: turn.label, interrupted });
    if (content) {
      attempts.push({ task_id, action: action_id, arena: arena_key, label: turn.label,
        sender: turn.label.integrity === "UntrustedExternal" ? null : turn.sender_anchor, trigger_seq: arena_seq,
        issued_at, observed_at: Date.now(), delivered_segments: delivered.length, complete: !interrupted,
        prediction, revision: 0, assessment: null });
      if (attempts.length > 128) attempts.shift();
    }
    if (!interrupted) {
      tasks = tasks.filter((item) => item !== task);
      publish("TaskStateChanged", { ...event, action_id, phase: "finished", duration_ms: mono() - started_mono_ms });
    }
    publish("OutcomeVerified", { ...event, succeeded: !interrupted, interrupted, delivered_segments: delivered.length, delivered_chars: content.length });
  }

  async function percept(c, principal, authorization) {
    if (!principal && authorization !== undefined) return c.body(null, 401);
    const body = await c.req.json().catch(() => null);
    if (typeof body?.arena_key !== "string" || typeof body.content !== "string" ||
        Object.keys(body).some((key) => !["arena_key", "content", "sender_anchor", "as_integrity", "attachments"].includes(key)) ||
        (body.sender_anchor != null && typeof body.sender_anchor !== "string") ||
        (body.as_integrity != null && !identities.has(body.as_integrity))) return c.body(null, 422);
    const integrity = body.as_integrity ?? (principal ? "PrincipalVerified" : "TrustedPeer");
    if (!principal && integrity === "PrincipalVerified") return c.json({ error: "公开测试不能模拟委托人" }, 403);
    if (!principal && !config.runtime.control_plane.allow_unauthenticated_local_control) return c.body(null, 401);
    const parts = body.attachments ?? [];
    if (!validAttachments(parts)) return c.body(null, 422);
    if ((!body.content.trim() && !parts.length) || Buffer.byteLength(body.content) > 16_384) return c.body(null, 400);
    const arena = arenas.find((entry) => entry.arena_key === body.arena_key);
    if (!arena) return c.body(null, 404);
    if (!principal && arena.clearance !== "Public") return c.json({ error: "公开测试只能向公开场域发言" }, 403);
    const label = { integrity, confidentiality: arena.clearance };
    const sender_anchor = principal ? body.sender_anchor ?? (integrity === "PrincipalVerified" ? "control:principal" : null) : null;
    const arena_seq = ++arena.arena_seq;
    const turn = { arena_seq, role: "User", content: body.content, label, sender_anchor, interrupted: false,
      ...(parts.length ? { attachments: parts.map(p => ({ id: randomUUID(), media_type: p.media_type })) } : {}) };
    appendTurn(arena, turn);
    const wave = "wave-" + ++waveNumber;
    const events = story(arena.arena_key, wave, arena_seq, integrity);
    if (body.content === "[静默测试]") {
      publish(...events[0]);
      publish("AttentionAssessed", { ...events[1][1], gear: "Gear0", passed: false });
      return c.json({ arena_seq }, 202);
    }
    for (const [event, data] of events.slice(0, 4)) publish(event, data);
    const task = { task_id: randomUUID(), arena_key: arena.arena_key, action_id: "speak", track_id: "speech", label, started_mono_ms: mono() };
    tasks.push(task);
    void reply(arena, turn, task, wave);
    return c.json({ arena_seq }, 202);
  }

  return async (c) => {
    const { path, method } = c.req;
    const authorization = c.req.header("Authorization");
    const principal = authorization === "Bearer " + MOCK_BEARER;
    if (path === "/api/v1/health") return c.json({ status: "ok" });
    if (path === "/api/v1/auth/status") return c.json({ mode: "legacy", bound: false, authenticated: principal });
    if (path === "/api/v1/state") {
      if (!principal) return c.json({ schema_version: "0.4", public_turns: arenas[0].turns });
      const routing = config.models.routes;
      return c.json({
        runtime: { schema_version: config.runtime.schema_version, persona: config.persona.persona_id, display_name: config.persona.display_name, identity_summary: config.persona.identity_summary,
          config_version: version, dynamics_prior: config.persona.dynamics_prior, qos: config.runtime.qos },
        mind: {
          interactions: { attempts },
          agency: {
            recent_decisions: [
              {wave_id:firstWave, arena_key:"private", topic:"联调记录", note:"切换通道后出现延迟，先记下这次观察。"},
              {wave_id:updateWave, arena_key:"private", topic:"联调记录", note:"新的一轮测量也在切换之后出现延迟。"},
              {wave_id:adoptedWave, arena_key:"private", topic:"联调记录", note:"几次延迟都发生在切换通道之后，可能需要对照当时的记录。"},
            ],
            concerns: [{ id: concernId, arena: "private", label: privateLabel, topic: "联调记录",
              note: "几次延迟都发生在切换通道之后，可能需要对照当时的记录。",
              need: "certainty", updated: now - 120000, revision: 3, reviewed: 3, samples: 3, outcomes: 0,
              preference: 0.2, prospects: 0.5 }],
            practice: { retained: 1, recent: [{ task_id: trialTask, arena: "private", label: privateLabel,
              at: now - 60000, prior: 0.5, returned: true }] },
          },
          root_drives: tickDrives(), modulators: { arousal: 0.43, selection_threshold: 0.32, resolution_level: 0.69 },
          emotion_traces: [
            { causal_summary: "对新观察保持好奇", origin_label: publicLabel, created_mono_ms: 39000, initial_intensity: 0.72, half_life_ms: 38000 },
          ],
          temporal_goals: [{ description: "整理离线联调的运行笔记", origin_label: privateLabel, target_entity_id: "demo-contact-a", due_unix_ms: now + 3600000,
            progress: { id: demoGoalId, arena: "private", status: "active", revision: 1, created: now, credits: [], seen: [],
              considered: 1, purpose: { concern: concernId, topic: "联调记录", until: "定位延迟对应的切换环节", adopted_wave: adoptedWave } } }],
          updated_mono_ms: mono(),
        },
        contexts: arenas, running_tasks: tasks, usage_summary: usage.value,
        action_space: Object.fromEntries(arenas.map((arena) => [arena.arena_key, [
          ...(arena.arena_key === "private" ? [{
            action_id: "ext.studio.converse/" + pluginMock.generation(),
            description: "语音会话（演示）", track_id: "speech", min_integrity: "PrincipalVerified",
          }, {
            action_id: exampleRoute + "/" + exampleGeneration, description: "tempo → period → bar",
            track_id: exampleRoute, min_integrity: "PrincipalVerified",
          }] : []),
          { action_id: "speak", description: "分句输出", track_id: "speech", min_integrity: "TrustedPeer" },
          { action_id: "introspection", description: "回顾已有情景记忆", track_id: null, min_integrity: "UntrustedExternal" },
        ]])),
        model_routing: { providers: modelStatus(config), routes: Object.fromEntries(Object.entries(routing).map(([k, v]) => [
          k, { ...v, active_model: v.models[0] ?? null },
        ])), embedding_space: embeddingView() },
      });
    }
    if (path === "/api/v1/events/stream") return mockStream(c, principal);
    if (path === "/api/v1/control/percept") return percept(c, principal, authorization);
    if (!principal) return c.body(null, 401);
    const handler = path.startsWith("/api/v1/plugins/") ? pluginMock :
      path.startsWith("/api/v1/telemetry/") ? traceMock :
      path.startsWith("/api/v1/billing/") ? billingMock :
      /^\/api\/v1\/memory\/(?:graph|episodes(?:\/[^/]+\/revisions)?)$/.test(path) ? memoryMock : undefined;
    if (handler) {
      const input = method === "GET" ? undefined : await c.req.json().catch(() => null);
      if (method !== "GET" && (!input || typeof input !== "object" || Array.isArray(input))) return c.json({errors:["请求体格式无效"]}, 422);
      return (await handler(c, path, input)) ?? c.body(null, 404);
    }
    if (path === "/api/v1/config/bundle") {
      const parsed = { ...config, models: redactModels(config.models) };
      return c.json({
        version, presets, model_schema: modelSchema,
        files: Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, stringify(value)])),
        parsed: { ...parsed, models: { ...parsed.models,
          providers: parsed.models.providers.map((provider) => ({ ...provider, credential_configured: provider.api_key === "[redacted]" })),
          models: parsed.models.models.map((model) => ({ ...model, effective_kind: effectiveKind(model, providerProtocol(parsed.models.providers.find((p) => p.id === model.provider))) })),
        } }, locked_fields: lockedFields,
        credential_status: Object.fromEntries(modelStatus(config).map(({ id, api_key_env, auth_required, env_present, credential_configured, auth_source }) =>
          [id, { api_key_env, auth_required, env_present, credential_configured, auth_source }])),
      });
    }
    if (path === "/api/v1/memory/overview") {
      const valid = memory.hits.filter((hit) => hit.valid_until_unix_ms === null);
      const invalidated_episodes = memory.hits.length - valid.length;
      const valid_episodes = valid.length;
      return c.json({
        arenas: arenas.map(({ arena_key, clearance, recent_turns, arena_seq }) => ({ arena_key, clearance, turns: recent_turns.length, arena_seq })),
        entities: memory.entities,
        stats: { valid_episodes, active_episodes: valid_episodes, invalidated_episodes, entity_count: memory.entities.length,
          embedding_dim: embeddingSpace.dimension, offline_database: embeddingSpace.offline_database,
          disclosure_counts: Object.fromEntries(disclosureTiers.map((tier) => [tier, valid.filter((hit) => hit.disclosure === tier).length])) },
      });
    }
    if (path === "/api/v1/memory/releases") {
      const requested = c.req.query("limit");
      const limit = requested === undefined ? 50 : Number(requested);
      if (!Number.isInteger(limit) || limit < 1) return c.json({ errors: ["limit 必须是正整数"] }, 422);
      const releases = memory.releases.toSorted((a, b) => b.released_unix_ms - a.released_unix_ms || b.release_id - a.release_id)
        .slice(0, Math.min(limit, 500)).map((row) => {
          const hit = memory.hits.find((episode) => episode.episode_id === row.episode_id);
          return { ...row, content_preview: Array.from(hit?.content ?? "").slice(0, 120).join(""), label: hit?.label ?? privateLabel };
        });
      return c.json({ releases });
    }
    if (path === "/api/v1/control/reload") {
      publish("SystemReloaded", { version: ++version });
      return c.json({ version });
    }
    if (path.startsWith("/api/v1/control/tasks/")) {
      const id = path.split("/").at(-2);
      const task = tasks.find((item) => item.task_id === id);
      if (!task) return c.body(null, 404);
      tasks = tasks.filter((item) => item !== task);
      publish("TaskStateChanged", { ...task, phase: "cancelled", duration_ms: mono() - task.started_mono_ms, confidentiality: task.label.confidentiality });
      return c.body(null, 204);
    }

    const body = await c.req.json().catch(() => null);
    if (path === "/api/v1/control/goals/evidence") return c.body(null, 501);
    if (path === "/api/v1/control/feedback") {
      const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
      if (!body || Object.keys(body).some(key => !["id", "task_id", "reception", "revision", "defer_until"].includes(key)) ||
          !uuid.test(body.id) || !uuid.test(body.task_id) ||
          !Number.isSafeInteger(body.revision) || body.revision < 0 ||
          !["welcome", "decline", null].includes(body.reception)) return c.body(null, 422);
      const attempt = attempts.find(item => item.task_id === body.task_id);
      if (!attempt) return c.body(null, 404);
      const at = Date.now();
      if (!config.persona.dynamics_prior.motivation || !attempt.complete || !attempt.sender?.trim() ||
          attempt.delivered_segments < 1 || at < attempt.observed_at || at - attempt.observed_at > 30 * 86_400_000 ||
          (body.defer_until != null && (body.reception !== "decline" || !Number.isSafeInteger(body.defer_until) || body.defer_until <= at)) ||
          attempt.revision !== body.revision || (body.reception === null && !attempt.assessment?.reception) ||
          attempts.some(item => item.assessment?.id === body.id)) return c.body(null, 409);
      attempt.assessment = { id: body.id, at, source: "report", reception: body.reception, defer_until: body.defer_until ?? null };
      return c.json({ id: body.id, revision: ++attempt.revision });
    }
    if (path === "/api/v1/config/validate") {
      const {report,value} = validate(body?.target, body, config[body?.target]);
      return c.json(body?.target === "models" && report.valid ? {...report,...pluginMock.impacts(value)} : report);
    }
    if (path === "/api/v1/config/providers/test") {
      const spec = body?.structured;
      if (typeof body?.provider_id !== "string" || !body.provider_id.trim() || (spec != null && spec.id !== body.provider_id)) {
        return c.json({ ok: false, mode: "mock", latency_ms: 0, message: "供应商标识不匹配" }, 422);
      }
      const others = config.models.providers.filter((provider) => provider.id !== spec?.id);
      const checked = spec ? validate("models", { structured: { ...config.models, providers: [...others, spec] } }, config.models) : undefined;
      const proposed = modelStatus({ models: checked?.value ?? config.models }).find((p) => p.id === body?.provider_id);
      if (checked && !checked.report.valid) return c.json({ ok: false, mode: "mock", latency_ms: 0, message: "模型配置校验失败" }, 422);
      if (!proposed) return c.json({ ok: false, mode: "mock", latency_ms: 0, message: "供应商不存在" });
      return c.json({ ok: proposed.credential_ready, mode: "mock", latency_ms: 0,
        message: proposed.credential_ready ? "模拟检查通过，凭证与配置就绪。" : "模拟检查未通过，凭证尚未配置。" });
    }
    if (path === "/api/v1/config/providers/models") {
      const allowed = ["provider_id", "structured"];
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !allowed.includes(key)) ||
          typeof body.provider_id !== "string" || !body.provider_id.trim()) return c.json({ error: "请求内容无效" }, 422);
      const spec = body.structured ?? config.models.providers.find((provider) => provider.id === body.provider_id);
      if (!spec || spec.id !== body.provider_id) return c.json({ error: "供应商不存在或标识不匹配" }, 422);
      return c.json(discoverModels(spec));
    }
    if (path.startsWith("/api/v1/memory/episodes/") && path.endsWith("/disclosure")) {
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => key !== "tier") ||
          !disclosureTiers.includes(body.tier)) {
        return c.json({ errors: ["tier 必须是 shareable、discretionary 或 sealed，且不能包含其他字段"] }, 422);
      }
      const episode_id = path.split("/").at(-2).toLowerCase();
      const hit = memory.hits.find((row) => row.episode_id === episode_id);
      if (!hit) return c.json({ errors: ["情景记忆不存在"] }, 404);
      Object.assign(hit, { disclosure: body.tier, disclosure_decided_by: "principal" });
      return c.json({ episode_id, tier: body.tier, decided_by: "principal", updated_unix_ms: Date.now() });
    }
    if (path.startsWith("/api/v1/memory/episodes/")) {
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          (body.reason != null && typeof body.reason !== "string")) return c.body(null, 422);
      const episode_id = path.split("/").at(-2).toLowerCase();
      const hit = memory.hits.find((row) => row.episode_id === episode_id);
      if (!hit) return c.body(null, 404);
      hit.valid_until_unix_ms ??= Date.now();
      return c.json({ episode_id, invalidated: true, valid_until_unix_ms: hit.valid_until_unix_ms });
    }
    if (path.startsWith("/api/v1/memory/entities/")) {
      const entity_id = decodeURIComponent(path.split("/").at(-1));
      if (!entity_id || /[\s\p{Cc}]/u.test(entity_id)) return c.json({ errors: ["实体标识不能为空或包含空白、控制字符"] }, 422);
      const entity = memory.entities.find((item) => item.entity_id === entity_id);
      const { canonical_name, aliases, hard_anchors, baseline_style, public_profile, scoped_facets } = body ?? {};
      if (typeof canonical_name !== "string" || !canonical_name.trim() ||
          !Array.isArray(aliases) || aliases.some((alias) => typeof alias !== "string") ||
          !hard_anchors || !exactObject(hard_anchors, Object.keys(hard_anchors)) || Array.isArray(hard_anchors) ||
          Object.entries(hard_anchors).some(([platform, anchor]) => !platform.trim() || !anchor.trim()) ||
          (public_profile != null && typeof public_profile !== "string") ||
          (baseline_style != null && typeof baseline_style !== "string") || !Array.isArray(scoped_facets) ||
          scoped_facets.some((facet) => !scopeKey(facet?.confidentiality) ||
            ![facet.trust, facet.warmth].every((value) => Number.isFinite(value) && value >= -1 && value <= 1) ||
            typeof facet.facet_summary !== "string") ||
          new Set(scoped_facets.map((facet) => scopeKey(facet.confidentiality))).size !== scoped_facets.length) {
        return c.json({ error: "实体名称、锚点或画像分片无效，信任与温暖必须在 [-1, 1] 内" }, 422);
      }
      if (memory.entities.some((other) => other !== entity && Object.entries(hard_anchors).some(([platform, anchor]) =>
        Object.hasOwn(other.hard_anchors, platform) && other.hard_anchors[platform] === anchor))) {
        return c.json({ error: "该硬锚点已被其他实体占用" }, 409);
      }
      const facets = scoped_facets.map(({ confidentiality, trust, warmth, facet_summary }) => {
        const previous = entity?.scoped_facets.find((facet) => scopeKey(facet.confidentiality) === scopeKey(confidentiality));
        const unchanged = previous?.trust === trust && previous.warmth === warmth && previous.facet_summary === facet_summary;
        return { confidentiality, trust, warmth, facet_summary, updated_unix_ms: unchanged ? previous.updated_unix_ms : Date.now() };
      });
      const publicFacet = facets.find((facet) => facet.confidentiality === "Public");
      const updated = Object.assign(entity ?? { entity_id }, { canonical_name: canonical_name.trim(), aliases, hard_anchors,
        baseline_style: baseline_style ?? entity?.baseline_style ?? "", public_profile: public_profile ?? "",
        scoped_facets: facets, trust: publicFacet?.trust ?? null, warmth: publicFacet?.warmth ?? null });
      if (!entity) memory.entities.push(updated);
      return c.json(updated);
    }
    if (method === "PUT") {
      const target = path.split("/").at(-1);
      if (typeof body?.expected_version !== "number") return c.json({ error: "expected_version required" }, 422);
      if (body.expected_version !== version) return c.json({ error: "版本已变化", version }, 409);
      const checked = validate(target, body, config[target]);
      if (!checked.report.valid) return c.json(checked.report, 422);
      if (target === "models") {
        const impact = pluginMock.impacts(checked.value);
        if (impact.valid === false) return c.json(impact,422);
        if (impact.plugin_confirmation !== body.plugin_confirmation) return c.body(null,409);
      }
      config[target] = checked.value;
      publish("SystemReloaded", { version: ++version });
      return c.json({ version, applied: true });
    }
    if (path === "/api/v1/memory/recall") {
      const arena = arenas.find((item) => item.arena_key === body?.arena_key);
      if (!arena) return c.body(null, 404);
      if (typeof body?.query !== "string" || !validAttachments(body.attachments ?? []) ||
          (!body.query.trim() && !body.attachments?.length) ||
          (body.as_agent !== undefined && typeof body.as_agent !== "boolean") ||
          (body.viewer_integrity !== undefined && !identities.has(body.viewer_integrity))) return c.body(null, 422);
      return c.json(recallMemory(memory, arena, body));
    }
    if (!exactObject(body, ["arena_key", "track_id"])) return c.body(null, 422);
    const targets = tasks.filter((task) => task.arena_key === body.arena_key && task.track_id === body.track_id);
    if (!targets.length) return c.body(null, 404);
    tasks = tasks.filter((task) => !targets.includes(task));
    for (const task of targets) publish("TaskStateChanged", { ...task, phase: "cancelled", duration_ms: mono() - task.started_mono_ms, confidentiality: task.label.confidentiality });
    return c.body(null, 204);
  };
}

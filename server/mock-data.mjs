import { readFileSync } from "node:fs";

export const publicLabel = { integrity: "PrincipalVerified", confidentiality: "Public" };
export const privateLabel = { integrity: "PrincipalVerified", confidentiality: "PrincipalPrivate" };
export const groupLabel = { integrity: "TrustedPeer", confidentiality: { ArenaScoped: "group" } };
export const drives = { energy: 0.78, certainty: 0.65, competence: 0.72, affiliation: 0.55 };
export const embeddingSpace = { model_id: null, dimension: 1536, offline_database: true, dimension_locked: true };
const roleModels = {
  attention_judge: ["jev_latest", "gpt4o_mini"],
  executive_planner: ["claude_sonnet", "gpt4o"],
  language_speaker: ["gpt4o", "claude_sonnet"],
  skill_planner: ["gpt4o_mini"],
  memory_retention_judge: ["jev_latest", "gpt4o_mini"],
  memory_compactor: ["gemini_flash", "gpt4o_mini"],
  memory_embedder: ["openai_embed_small"],
  introspection_reviewer: ["claude_sonnet", "gemini_flash"],
};

// The Rust `preset_metadata()` projection is asserted equal to this file, so the Mock never drifts from the backend.
export const presets = JSON.parse(readFileSync(new URL("./preset-catalog.json", import.meta.url), "utf8"));

const kindProtocols = [
  { kind: "chat", protocols: ["open_ai_compat", "anthropic", "gemini", "mock"] },
  { kind: "embedding", protocols: ["open_ai_compat", "gemini", "mock"] },
  { kind: "judge", protocols: ["typesafe_jev", "mock"] },
];
export const roleAccepts = {
  attention_judge: ["judge", "chat"], executive_planner: ["chat"], language_speaker: ["chat"], skill_planner: ["chat"],
  memory_retention_judge: ["judge", "chat"], memory_compactor: ["chat"], memory_embedder: ["embedding"], introspection_reviewer: ["chat"],
};
export const modelSchema = {
  kinds: kindProtocols,
  roles: Object.entries(roleAccepts).map(([role, accepts]) => ({ role, accepts, shared_dimension: role === "memory_embedder" })),
  embedding_dimension: embeddingSpace.dimension,
};
const modelSpecs = [
  ["gpt4o", "openai_main", "gpt-4o"], ["gpt4o_mini", "openai_main", "gpt-4o-mini"],
  ["claude_sonnet", "anthropic_main", "claude-sonnet"], ["gemini_flash", "gemini_main", "gemini-flash"],
  ["jev_latest", "jev_main", "jev-latest"],
];

// Same names as the backend's `locked_fields` (not prefixed with the config target).
export const lockedFields = [
  "sqlite_path", "control_plane.bind_addr", "control_plane.auth_token_env", "memory_embedder.dimension",
];

export function initialConfig() {
  return {
    runtime: {
      schema_version: "0.4", active_persona: "personas/default.toml", seed_lore_file: "personas/default_seeds.toml",
      sqlite_path: "./data/pcs_memory.sqlite3", config_debounce_ms: 100, models_file: "models.toml",
      control_plane: { enabled: true, bind_addr: "127.0.0.1:8787", auth_token_env: "PCS_CONTROL_TOKEN", allow_unauthenticated_local_control: true },
      qos: { max_concurrent_requests: 4, realtime_reserved_slots: 2, preempt_wait_ms: 80 },
      system_one: { confidence_low: 0.35, confidence_high: 0.8 },
    },
    models: {
      providers: [
        { id: "openai_main", preset: "openai" }, { id: "anthropic_main", preset: "anthropic" },
        { id: "gemini_main", preset: "gemini" }, { id: "jev_main", preset: "typesafe_jev" },
      ],
      models: [
        ...modelSpecs.map(([id, provider, remote_name]) => ({
          id, provider, remote_name, kind: id === "jev_latest" ? "judge" : "chat",
          capabilities: id === "jev_latest" ? ["system_one"] : ["text", "streaming", "structured_json"],
        })),
        { id: "openai_embed_small", provider: "openai_main", remote_name: "text-embedding-3-small", kind: "embedding",
          capabilities: ["embedding"], dimension: 1536, request_dimension: true },
      ],
      routes: Object.fromEntries(Object.entries(roleModels).map(([role, models]) => [role, {
        models: models.slice(), fallback_to_offline: true,
        ...(role === "language_speaker" ? { temperature: 0.6, max_output_tokens: 512 } : {}),
      }])),
    },
    persona: {
      persona_id: "demo-persona", display_name: "Demo Agent",
      identity_summary: "用于验证 PCS 控制面和遥测接口的示例配置。",
      core_values: ["不硬编答案", "尊重彼此的边界"], speaking_style: "简短、自然，有一点冷幽默。",
      dialogue_examples: [{ context: "朋友发来一段报错", reply: "先看看最上面的报错，别急着全重装。" }],
      dynamics_prior: {
        setpoints: { ...drives }, recovery_rates: { energy: 0.015, certainty: 0.008, competence: 0.012, affiliation: 0.006 },
        eps_min: 0.02, eps_max: 0.98, gamma_0: 0.35, alpha_cbf: 0.05, dmn_idle_threshold_ms: 180000, dmn_private_only: true,
        external_energy_floor: 0.3, stress_sensitivity: 0.4, metabolic_token_cost_scale: 0.00002, external_metabolic_cap_per_min: 0.08,
        motivation: {
          drift_offsets: [0, -0.05, 0, -0.1], half_life_seconds: [46.209812037329684, 7200, 3600, 14400],
          slow_fatigue_weight: 0, slow_half_life_seconds: 1800, assess_reception: true, activity_cost: 0.001,
          weights: [1, 2, 4, 4], peak_hour: 15, rhythm_amplitude: 0.3,
        },
      },
    },
    seeds: {
      seed_entities: [{ seed_id: "demo_entity", canonical_name: "示例联系人 A", aliases: ["联系人 A"], hard_anchors: { cli: "local_principal" },
        trust: 0.86, warmth: 0.74, baseline_style: "言语直接", public_impression: "熟悉运行调试的搭档。" }],
      seed_episodes: [{ seed_id: "demo_episode", content: "示例联系人 A 整理了第一版运行笔记。",
        linked_seed_entities: ["demo_entity"], confidentiality: "Public", salience: 0.79 }],
    },
  };
}

export function createMemory(now, displayName) {
  return {
    entities: [
      { entity_id: "demo-contact-a", canonical_name: "示例联系人 A", aliases: ["联系人 A"], public_profile: "经常一起调试系统的搭档。",
        hard_anchors: { cli: "local_principal" }, baseline_style: "言语直接",
        trust: 0.86, warmth: 0.74, scoped_facets: [
          { confidentiality: "Public", updated_unix_ms: now, trust: 0.86, warmth: 0.74, facet_summary: "讨论技术时直截了当。" },
          { confidentiality: "PrincipalPrivate", updated_unix_ms: now, trust: 0.91, warmth: 0.82, facet_summary: "遇到问题时愿意一起慢慢查。" },
        ] },
      { entity_id: "demo-contact-b", canonical_name: "示例联系人 B", aliases: [], public_profile: "喜欢整理现场观察。",
        hard_anchors: { demo: "demo:contact-b" }, baseline_style: "",
        trust: null, warmth: null, scoped_facets: [{ confidentiality: { ArenaScoped: "group" }, updated_unix_ms: now, trust: 0.72, warmth: 0.83, facet_summary: "乐于分享测量结果。" }] },
    ],
    // MC-1 §3: every episode carries its source arena and disclosure tier with the deciding party.
    hits: [
      { episode_id: "019b6000-2000-7000-8000-000000000001", content: "示例联系人 A 与 " + displayName + " 一起整理了运行笔记，记录了队列积压量与离线复现步骤。", label: publicLabel,
        entity_ids: ["demo-contact-a"], created_unix_ms: now - 3600000, valid_from_unix_ms: now - 3500000, valid_until_unix_ms: null, source_type: "seed_lore", access_count: 4,
        arena_key: null, disclosure: "shareable", disclosure_decided_by: "seed" },
      { episode_id: "019b6000-2000-7000-8000-000000000002", content: "示例联系人 B 在群组里分享了旧测量结果，后来用新的测量数据替代。", label: groupLabel,
        entity_ids: ["demo-contact-b"], created_unix_ms: now - 7200000, valid_from_unix_ms: now - 7100000, valid_until_unix_ms: now - 300000, source_type: "verified_turn", access_count: 2,
        arena_key: "group", disclosure: "discretionary", disclosure_decided_by: "default" },
      { episode_id: "019b6000-2000-7000-8000-000000000003", content: "示例联系人 A 与 " + displayName + " 约定在发布前留出时间做最后一次联调。", label: privateLabel,
        entity_ids: ["demo-contact-a"], created_unix_ms: now - 650000, valid_from_unix_ms: now - 640000, valid_until_unix_ms: null, source_type: "self_inferred", access_count: 1,
        arena_key: "private", disclosure: "sealed", disclosure_decided_by: "default" },
      { episode_id: "019b6000-2000-7000-8000-000000000004", content: "示例联系人 B 更新了公开调试记录中的离线测量图表。", label: publicLabel,
        entity_ids: ["demo-contact-b"], created_unix_ms: now - 320000, valid_from_unix_ms: now - 320000, valid_until_unix_ms: null, source_type: "verified_turn", access_count: 3,
        arena_key: "public", disclosure: "shareable", disclosure_decided_by: "default" },
      { episode_id: "019b6000-2000-7000-8000-000000000005", content: "示例联系人 A 说联调那周家里有事，晚上回消息会慢一些。", label: privateLabel,
        entity_ids: ["demo-contact-a"], created_unix_ms: now - 400000, valid_from_unix_ms: now - 400000, valid_until_unix_ms: null, source_type: "verified_turn", access_count: 1,
        arena_key: "private", disclosure: "discretionary", disclosure_decided_by: "judge" },
      { episode_id: "019b6000-2000-7000-8000-000000000006", content: "示例联系人 B 说新的测量图表可以转给其他场合的朋友参考。", label: groupLabel,
        entity_ids: ["demo-contact-b"], created_unix_ms: now - 240000, valid_from_unix_ms: now - 240000, valid_until_unix_ms: null, source_type: "verified_turn", access_count: 0,
        arena_key: "group", disclosure: "shareable", disclosure_decided_by: "judge" },
    ],
    // MC-1 §3.2 `memory_release_log`: released into a lower scope by dialogue recall; inspection never adds rows.
    releases: [
      { release_id: 1, episode_id: "019b6000-2000-7000-8000-000000000006", viewer_arena_key: "public", release: "shareable", released_unix_ms: now - 200000 },
      { release_id: 2, episode_id: "019b6000-2000-7000-8000-000000000005", viewer_arena_key: "group", release: "discretionary", released_unix_ms: now - 150000 },
      { release_id: 3, episode_id: "019b6000-2000-7000-8000-000000000003", viewer_arena_key: "group", release: "pointer", released_unix_ms: now - 120000 },
    ],
  };
}

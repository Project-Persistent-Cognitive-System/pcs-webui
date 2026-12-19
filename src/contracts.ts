import { z } from "zod";

// Keep schema parsing compatible with the gateway's script-src policy.
z.config({ jitless: true });

const count = z.number().int().nonnegative();
export const authStatusSchema = z.object({
  mode: z.enum(["totp", "legacy", "local_debug", "public"]),
  bound: z.boolean(),
  authenticated: z.boolean(),
});
export type AuthStatus = z.infer<typeof authStatusSchema>;
const opaqueCredential = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const enrollmentSchema = z.object({
  enrollment_id: opaqueCredential,
  qr: z.array(z.string().regex(/^[01]+$/)).min(21).max(177)
    .refine(rows => rows.every(row => row.length === rows.length)),
});
export const controlSessionSchema = z.object({token: opaqueCredential, expires_in: count.positive()});
export const fields = z.record(z.string(), z.unknown());
export type Fields = z.infer<typeof fields>;
export function record(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
}
export function items(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
export function str(value: unknown, fallback = ""): string { return typeof value === "string" ? value : fallback; }
export function num(value: unknown): number | undefined { return typeof value === "number" && Number.isFinite(value) ? value : undefined; }

const confidentiality = z.union([z.string(), z.object({ ArenaScoped: z.string() })]);
export const labelSchema = z.object({
  integrity: z.union([z.string(), z.number().int()]),
  confidentiality,
});
const task = z.object({
  activity: z.object({ revision: count, committed: count, pending: z.boolean(), phase: z.enum(["running", "yielding", "blocked"]), instruction: z.string(), trigger_seq: count }).nullish(),
  task_id: z.string().uuid(), arena_key: z.string(), action_id: z.string(), track_id: z.string().nullish(),
  label: labelSchema, started_mono_ms: count.optional(),
});
const drives = z.object({ energy: z.number(), certainty: z.number(), competence: z.number(), affiliation: z.number() });
const reception = z.enum(["welcome", "decline"]).nullable();
const interaction = z.object({
  task_id: z.string().uuid(), action: z.string(), arena: z.string(), label: labelSchema, sender: z.string().nullable(),
  trigger_seq: count, issued_at: z.number().int(), observed_at: z.number().int(), delivered_segments: count,
  complete: z.boolean(), revision: count,
  assessment: z.object({
    id: z.string().uuid(), at: z.number().int(), source: z.enum(["interpretation", "report"]), reception,
    defer_until: z.number().int().nullable(),
  }).nullable(),
  prediction: z.object({ exposed: count, reported: count, welcomed: count, brier: z.number().nullable() }),
});
export type Interaction = z.infer<typeof interaction>;
export type Reception = z.infer<typeof reception>;
const probability = z.number().min(0).max(1);
const agency = z.object({
  recent_decisions: z.array(z.object({
    wave_id: z.string().uuid(), arena_key: z.string().min(1), topic: z.string(), note: z.string(),
  })).max(32).optional(),
  concerns: z.array(z.object({
    id: z.string().uuid(), arena: z.string(), label: labelSchema,
    topic: z.string(), note: z.string(), need: z.enum(["energy", "certainty", "competence", "affiliation"]),
    updated: z.number().int(), revision: count, reviewed: count, samples: count, outcomes: count,
    preference: z.number().min(-1).max(1), prospects: probability,
  })),
  practice: z.object({
    retained: count,
    recent: z.array(z.object({
      task_id: z.string().uuid(), arena: z.string(), label: labelSchema, at: z.number().int(),
      prior: probability, returned: z.boolean(),
    })).max(16),
  }),
});
export type Agency = z.infer<typeof agency>;

const goalStatus = z.enum(["active", "waiting", "blocked", "completed", "revoked", "expired"]);
const temporalGoal = z.object({
  description: z.string(), origin_label: labelSchema,
  target_entity_id: z.string().nullish(), due_unix_ms: z.number().nullish(),
  progress: z.object({
    id: z.string(), arena: z.string().nullish(), status: goalStatus, revision: count,
    considered: count.optional(),
    purpose: z.object({
      concern: z.string().uuid(), topic: z.string(), until: z.string(), adopted_wave: z.string().uuid(),
    }).nullish(),
    created: count.nullish(), last_progress: count.nullish(), retry_after: count.nullish(), expires: count.nullish(),
    evidence: z.string().uuid().nullish(), completion: z.string().uuid().nullish(),
    previous: z.tuple([z.string().uuid(), goalStatus, count.nullable()]).nullish(),
    credits: z.array(z.tuple([z.string().uuid(), z.string().uuid()])).optional(),
    seen: z.array(z.string().uuid()).optional(),
  }).optional().catch(undefined),
});
export type TemporalGoal = z.infer<typeof temporalGoal>;
export type GoalResult = "progress" | "fulfilled" | "setback" | "blocked" | "resume" | "revoke" | { wait: number } | { retract: string };
const modulatorSchema = z.object({
  arousal: z.number(), selection_threshold: z.number(), resolution_level: z.number(),
});
const turn = z.object({
  attachments: z.array(z.object({ id: z.string(), media_type: z.string() })).optional(),
  arena_seq: count, role: z.string(), content: z.string(), label: labelSchema, unix_ts: z.number().int(),
  sender_anchor: z.string().nullish(), interrupted: z.boolean().optional(),
  // MC-1 §1.4: produced by an internal stimulus; omitted when false and absent on older backends.
  internal: z.boolean().optional(),
});
const arenaSchema = z.object({
  arena_key: z.string(), arena_seq: count.optional(), turns: count.optional(), clearance: confidentiality.nullish().transform((value) => value ?? undefined),
  recent_turns: z.array(turn).optional(),
});
const action = z.object({
  action_id: z.string(), description: z.string().optional(), track_id: z.string().nullish(),
  min_integrity: z.union([z.string(), z.number()]).optional(),
});
const route = z.object({
  models: z.array(z.string()), active_model: z.string().nullish(), fallback_to_offline: z.boolean().optional(),
  temperature: z.number().nullish(), max_output_tokens: count.nullish(),
});
const usageCounters = z.object({ calls: count, failed_calls: count, tokens: count });
export const usageSummarySchema = z.object({
  reported_calls: count.optional(),
  by_kind: z.record(z.string(), usageCounters.extend({reported_calls: count})).optional(),
  total_calls: count, failed_calls: count, total_tokens: count,
  trusted_tokens: count, external_tokens: count,
  by_role: z.record(z.string(), usageCounters.extend({ total_latency_ms: count, reported_calls: count.optional() })),
  by_model: z.record(z.string(), usageCounters.extend({ provider_id: z.string().nullable(), last_latency_ms: count })),
});
export type UsageSummary = z.infer<typeof usageSummarySchema>;
export const providerTestSchema = z.object({
  ok: z.boolean(), message: z.string().optional(), latency_ms: z.number().optional(), mode: z.string().optional(),
});

export const principalSchema = z.object({
  runtime: z.object({
    schema_version: z.string(), persona: z.string(), config_version: count.optional(), display_name: z.string().nullish(), identity_summary: z.string().nullish(),
    dynamics_prior: z.object({
      setpoints: drives.optional(), external_energy_floor: z.number().optional(),
      eps_min: z.number().optional(), eps_max: z.number().optional(), dmn_idle_threshold_ms: count.optional(),
      dmn_private_only: z.boolean().optional(),
      motivation: z.object({ peak_hour: z.number(), rhythm_amplitude: z.number(), utc_offset_minutes: z.number().nullish(),
        slow_fatigue_weight: z.number().optional(), slow_half_life_seconds: z.number().optional(), assess_reception: z.boolean().optional() }).nullish(),
    }).optional(),
    qos: z.object({
      max_concurrent_requests: count, realtime_reserved_slots: count, preempt_wait_ms: count.optional(),
      in_use: count.optional(), available: count.optional(),
    }).optional(),
  }),
  mind: z.object({
    interactions: z.object({ attempts: z.array(interaction) }).optional().catch(undefined),
    root_drives: drives, modulators: modulatorSchema, updated_mono_ms: count,
    emotion_traces: z.array(z.object({
      causal_summary: z.string(), origin_label: labelSchema,
      evaluation: z.object({ evidence: z.string(), goal_id: z.string().nullish(), valence: z.number(), components: z.array(z.number()).length(4) }).nullish(),
      created_mono_ms: count, initial_intensity: z.number(), half_life_ms: count,
    })).optional(),
    temporal_goals: z.array(temporalGoal).optional(),
    agency: agency.optional(),
  }),
  contexts: z.array(arenaSchema), running_tasks: z.array(task),
  usage_summary: usageSummarySchema.nullish().catch(undefined),
  action_space: z.record(z.string(), z.array(action)).optional(),
  model_routing: z.object({
    providers: z.array(z.object({
      id: z.string(), preset: z.string().nullish(), protocol: z.string(), endpoint: z.string().nullish(),
      api_key_env: z.string().nullish(), auth_required: z.boolean(), credential_ready: z.boolean(),
      auth_source: z.enum(["env", "inline", "none"]).optional(),
    })),
    routes: z.record(z.string(), route),
    embedding_space: z.object({
      model_id: z.string().nullish(), dimension: count, offline_database: z.boolean(), dimension_locked: z.boolean(),
      // Live fields of PMC-1 §5.4; absent on an older backend.
      current_model_id: z.string().nullish(), current_remote_name: z.string().nullish(),
      current_provider_id: z.string().nullish(), identity_drift: z.boolean().optional(),
    }).nullish(),
  }).nullish().transform((value) => value ?? undefined),
});
export const stateSchema = z.union([principalSchema, z.object({ schema_version: z.string(), public_turns: count })]);
export const healthSchema = z.object({ status: z.literal("ok") });
export const runtimeSchema = z.object({ mode: z.enum(["live", "mock"]), upstream: z.string().nullable() });
export const perceptReceipt = z.object({ arena_seq: count });
export const reloadReceipt = z.object({ version: count });
export const laggedEvent = z.object({ skipped: count });
export const speechSegment = z.object({
  arena_key: z.string(), task_id: z.string().uuid(), arena_seq: count,
  segment_index: count, text: z.string(), confidentiality,
});
export type SpeechSegment = z.infer<typeof speechSegment>;
export const perceptIdentities = ["PrincipalVerified", "TrustedPeer", "UntrustedExternal"] as const;
export type PerceptIdentity = typeof perceptIdentities[number];

const file = z.union([
  z.string(),
  z.object({ toml: z.string().optional(), content: z.string().optional() }).transform((object) => object.toml ?? object.content ?? ""),
]);

// PMC-1 §3: rich preset descriptors. Everything beyond `id` is optional so an older backend still parses.
const optionalText = z.string().nullish().catch(undefined);
export const presetSchema = z.object({
  id: z.string().min(1),
  title: optionalText, name: optionalText, description: optionalText, category: optionalText,
  protocol: optionalText, default_endpoint: optionalText, default_api_key_env: optionalText,
  endpoint_placeholder: optionalText, auth_scheme: optionalText, api_version: optionalText,
  auth_required: z.boolean().nullish().catch(undefined),
  timeout_ms: z.number().nullish().catch(undefined),
  endpoint_variants: z.array(z.object({ label: z.string(), endpoint: z.string() })).nullish().catch(undefined),
  dialect: fields.nullish().catch(undefined),
  kinds: z.array(z.string()).nullish().catch(undefined),
  model_listing: optionalText, docs_url: optionalText,
});

// PMC-1 §5.4 `model_schema`: kind/protocol compatibility, role acceptance and the locked embedding dimension.
export const modelSchemaSchema = z.object({
  kinds: z.array(z.object({ kind: z.string(), protocols: z.array(z.string()) })),
  roles: z.array(z.object({ role: z.string(), accepts: z.array(z.string()), shared_dimension: z.boolean().optional() })),
  embedding_dimension: z.number().nullish(),
});

const modelSource = z.enum(["provider", "registry", "heuristic", "merged"]);
const optionalNumber = z.number().nullish();
const optionalFlag = z.boolean().nullish();
// PMC-1 §5.1: one discovered model. Upstream strings are data and must only be rendered as text.
export const discoveredModelSchema = z.object({
  remote_name: z.string(),
  display_name: optionalText,
  kind: z.enum(["chat", "embedding", "judge"]).nullish().catch(undefined),
  kind_source: modelSource.nullish().catch(undefined),
  unsupported_reason: optionalText,
  context_window: optionalNumber, max_output: optionalNumber,
  input_modalities: z.array(z.string()).nullish(), output_modalities: z.array(z.string()).nullish(),
  supports_tools: optionalFlag, supports_reasoning: optionalFlag, supports_structured_output: optionalFlag,
  default_dimension: optionalNumber, supported_dimensions: z.array(z.number()).nullish(), max_dimension: optionalNumber,
  dimension_param: optionalFlag,
  owned_by: optionalText, created_unix_ms: optionalNumber, deprecated: optionalFlag,
  metadata_source: modelSource.nullish().catch(undefined),
});
export type DiscoveredModel = z.infer<typeof discoveredModelSchema>;
export const providerModelsSchema = z.object({
  ok: z.boolean(), mode: z.string().optional(), source: z.string().nullish(), latency_ms: z.number().nullish(),
  message: z.string().optional(), truncated: z.boolean().optional(),
  models: z.array(discoveredModelSchema),
});
export type ProviderModels = z.infer<typeof providerModelsSchema>;

export const configBundleSchema = z.object({
  version: count, files: z.object({ runtime: file, models: file, persona: file, seeds: file }),
  presets: z.union([z.array(z.unknown()), fields]),
  parsed: fields, credential_status: z.union([fields, z.array(z.unknown())]),
  locked_fields: z.union([z.array(z.unknown()), fields]),
  model_schema: modelSchemaSchema.nullish().catch(undefined),
});
export const configValidation = z.object({
  valid: z.boolean(), errors: z.array(z.unknown()),
  normalized_toml: z.string().nullish(), diff_toml: z.string().nullish(),
  plugin_impacts: z.array(z.object({instance:z.string(),field:z.string(),id:z.string(),
    kind:z.enum(["provider","model"]),change:z.enum(["changed","removed"])})).nullish(),
  plugin_confirmation:z.string().nullish(),
});
export const configSaved = z.object({ version: count, applied: z.literal(true) });
// MC-1 §3: one memory with tiered disclosure. Names follow the WebUI wording of §8.
export const disclosureTiers = ["shareable", "discretionary", "sealed"] as const;
export type DisclosureTier = typeof disclosureTiers[number];
export const disclosureNames: Record<DisclosureTier, string> = { shareable: "可公开", discretionary: "酌情", sealed: "仅原场合" };
export const disclosureSources = ["judge", "default", "principal", "seed"] as const;
export type DisclosureSource = typeof disclosureSources[number];
export const disclosureSourceNames: Record<DisclosureSource, string> = { judge: "判别", default: "默认", principal: "委托人", seed: "种子" };
export const recallReleases = ["native", "shareable", "discretionary", "pointer"] as const;
export type RecallRelease = typeof recallReleases[number];
export const releaseNames: Record<RecallRelease, string> = { native: "原生", shareable: "可公开放行", discretionary: "酌情放行", pointer: "仅存在" };
const disclosureTier = z.enum(disclosureTiers);
const disclosureCounts = z.object({ shareable: count, discretionary: count, sealed: count });

const memoryStats = z.object({
  entity_count: count.optional(), valid_episodes: count.optional(), active_episodes: count.optional(),
  invalidated_episodes: count.optional(), embedding_dim: count.optional(), offline_database: z.boolean().optional(),
  disclosure_counts: disclosureCounts.optional().catch(undefined),
}).catchall(z.unknown());
// The MC-1 fields are absent on an older backend; an unrecognized value hides only that badge.
const recallHit = z.object({
  ppr_score: z.number().nullish(), valid_from_unix_ms: count.nullish(), valid_until_unix_ms: count.nullish(),
  source_type: z.string().nullish(), access_count: count.nullish(), entity_ids: z.array(z.string()).nullish(),
  arena_key: z.string().nullish().catch(undefined),
  disclosure: disclosureTier.optional().catch(undefined),
  disclosure_decided_by: z.enum(disclosureSources).optional().catch(undefined),
  release: z.enum(recallReleases).optional().catch(undefined),
  released_from: confidentiality.nullish().catch(undefined),
}).catchall(z.unknown());
export type RecallHit = z.infer<typeof recallHit>;
export const memoryOverview = z.object({ arenas: z.array(arenaSchema), entities: z.array(fields), stats: memoryStats });
export const memoryRecall = z.object({
  arena_key: z.string(), clearance: confidentiality, query: z.string(), hits: z.array(recallHit), entities: z.array(fields),
  activated_entities: z.array(z.object({
    entity_id: z.string(), canonical_name: z.string(), ppr_score: z.number(),
  })).optional(),
});
export type RecallRequest = {
  arena_key: string; query: string; limit: number; include_invalidated: boolean;
  attachments?: { media_type: string; data_base64: string }[];
  // MC-1 §7.1: sent only for the agent view, so a strict request stays byte-identical for older backends.
  as_agent?: true; viewer_integrity?: PerceptIdentity;
};
const episodeInvalidated = z.object({ episode_id: z.string().uuid(), invalidated: z.literal(true), valid_until_unix_ms: count });
export const disclosureReceipt = z.object({
  episode_id: z.string().uuid(), tier: disclosureTier, decided_by: z.literal("principal"), updated_unix_ms: count,
});
export const memoryReleases = z.object({
  releases: z.array(z.object({
    release_id: count, episode_id: z.string().uuid(), viewer_arena_key: z.string(),
    release: z.enum(["shareable", "discretionary", "pointer"]), released_unix_ms: count,
    content_preview: z.string(), label: labelSchema,
  })),
});
export const releaseListLimit = 50;

export type Drives = z.infer<typeof drives>;
export type Label = z.infer<typeof labelSchema>;
export type Clearance = z.infer<typeof confidentiality>;
export type Snapshot = z.infer<typeof stateSchema>;
export type Principal = z.infer<typeof principalSchema>;
export type Arena = z.infer<typeof arenaSchema>;
export type Task = z.infer<typeof task>;
export type Turn = z.infer<typeof turn>;
export type Runtime = z.infer<typeof runtimeSchema>;
export type ConfigBundle = z.infer<typeof configBundleSchema>;
export type Validation = z.infer<typeof configValidation>;
export type ConfigTarget = keyof ConfigBundle["files"];
export type EntityUpdate = {
  canonical_name: string; aliases: string[]; hard_anchors: Record<string, string>;
  public_profile: string; baseline_style: string;
  scoped_facets: { confidentiality: Clearance; trust: number; warmth: number; facet_summary: string }[];
};

export function isPrincipal(snapshot: Snapshot | undefined): snapshot is Principal {
  return snapshot !== undefined && "runtime" in snapshot;
}

export const taskRoles = {
  attention_judge: "注意门控", executive_planner: "执行规划", language_speaker: "语言表达",
  skill_planner: "技能规划", memory_retention_judge: "记忆筛选",
  memory_compactor: "记忆压缩", memory_embedder: "记忆嵌入", introspection_reviewer: "内省复核",
} as const;
export const modelKindNames = { chat: "对话", embedding: "嵌入", judge: "判别" } as const;

export function taskRoleName(role: string) {
  return Object.hasOwn(taskRoles, role) ? taskRoles[role as keyof typeof taskRoles] : role;
}

export const driveLabels = { energy: "精力", certainty: "确定性", competence: "胜任感", affiliation: "归属感" } as const;
export const driveKeys = Object.keys(driveLabels) as (keyof Drives)[];
export const modulatorLabels = {
  arousal: { name: "唤醒度", description: "响应活跃" },
  selection_threshold: { name: "选择阈值", description: "切换门槛" },
  resolution_level: { name: "解析度", description: "推理粒度" },
} as const;

const statusMessages: Record<number, string> = {
  400: "请求内容无效", 401: "需要有效的控制令牌", 403: "PCS 拒绝了当前操作",
  404: "接口或目标当前不可用", 409: "配置版本已变化", 413: "请求内容超出大小限制",
  415: "PCS 要求使用 JSON 请求", 422: "PCS 校验失败", 502: "无法访问 PCS",
  503: "PCS 暂时无法接收操作", 504: "等待 PCS 响应超时",
};

export function extractErrorMessage(detail: unknown): string | undefined {
  const data = record(detail);
  for (const item of [data.error, data.message, ...items(data.errors)]) {
    if (typeof item === "string" && item.trim()) return item.trim();
    const entry = record(item);
    if (typeof entry.message === "string" && entry.message.trim()) {
      return [str(entry.path).trim(), entry.message.trim()].filter(Boolean).join(" · ");
    }
  }
}

export function scrubSecrets(message: string, secrets: string[]) {
  let safe = message;
  for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) {
    for (const value of new Set([secret, JSON.stringify(secret).slice(1, -1)])) safe = safe.split(value).join("[redacted]");
  }
  return safe;
}

export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;

  constructor(status: number, detail: unknown, secrets: string[] = []) {
    const detailText = extractErrorMessage(detail) ?? statusMessages[status] ?? "PCS 请求失败";
    const reason = scrubSecrets(detailText, secrets).replace(/\bBearer\s+[\w.+/~=-]+/gi, "Bearer [redacted]");
    super(reason + "（" + status + "）");
    this.status = status;
    this.detail = detail;
  }
}

export async function api<T>(path: string, options: {
  schema?: z.ZodType<T>;
  token?: string; signal?: AbortSignal; body?: object; method?: "POST" | "PUT" | "DELETE"; expected?: number;
  pendingEvidenceId?: string;
}): Promise<T> {
  const headers = new Headers();
  if (options.token) headers.set("Authorization", "Bearer " + options.token);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");
  const pathname = path.startsWith("/_webui/") ? path : "/api/v1" + path;
  const response = await fetch(pathname, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    headers, signal: options.signal, cache: "no-store", redirect: "error", keepalive: options.method === "DELETE",
  });
  if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null), [options.token ?? ""]);
  if (options.expected !== undefined && response.status !== options.expected) {
    if (response.status === 202 && options.pendingEvidenceId) {
      const body = await response.json().catch(() => null);
      if (body?.id === options.pendingEvidenceId && body.pending === true) {
        throw new ApiError(202, { error: "证据已入队，等待核对", id: body.id });
      }
      throw new Error("待确认回执与提交的证据不一致，请核对最新状态。");
    }
    throw new ApiError(response.status, { error: "PCS 返回了意外的响应状态" });
  }
  if (options.schema) {
    try { return options.schema.parse(await response.json()); }
    catch { throw new Error("PCS 响应与当前接口契约不一致"); }
  }
  return undefined as T;
}

export type EvidenceInput = { task_id: string; reception: Reception; defer_until?: number }
  | { goal: string; result: GoalResult; task_id?: string };

export function submitEvidence(id: string, revision: number, input: EvidenceInput, token: string) {
  return api("goal" in input ? "/control/goals/evidence" : "/control/feedback", {
    method: "PUT", token, expected: 200, pendingEvidenceId: id, body: { id, revision, ...input },
    schema: z.object({ id: z.literal(id), revision: z.literal(revision + 1) }),
  });
}

export function invalidateEpisode(episodeId: string, token: string) {
  return api("/memory/episodes/" + encodeURIComponent(episodeId) + "/invalidate", {
    token, body: {}, schema: episodeInvalidated,
  });
}

export function setEpisodeDisclosure(episodeId: string, tier: DisclosureTier, token: string) {
  return api("/memory/episodes/" + encodeURIComponent(episodeId) + "/disclosure", {
    token, method: "PUT", body: { tier }, schema: disclosureReceipt,
  });
}

export function listMemoryReleases(token: string, signal?: AbortSignal) {
  return api("/memory/releases?limit=" + releaseListLimit, { token, signal, schema: memoryReleases });
}

export function updateMemoryEntity(entityId: string, body: EntityUpdate, token: string) {
  return api("/memory/entities/" + encodeURIComponent(entityId), {
    token, method: "PUT", body, schema: fields,
  });
}

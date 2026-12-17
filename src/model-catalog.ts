// Pure model/provider catalog helpers (PMC-1 §6.1). No React and no runtime imports, so Node tests load this file directly.

export type ModelKind = "chat" | "embedding" | "judge";
export type Row = Record<string, unknown>;
export type KindProtocols = { kind: string; protocols: string[] };
export type RoleRule = { role: string; accepts: string[]; shared_dimension?: boolean };
export type SchemaLike = { kinds: KindProtocols[]; roles: RoleRule[]; embedding_dimension?: number | null };

export const modelKinds: readonly ModelKind[] = ["chat", "embedding", "judge"];
export const kindLabels: Record<ModelKind, string> = { chat: "对话", embedding: "嵌入", judge: "判别" };
export const sourceLabels: Record<string, string> = { provider: "官方", registry: "内置目录", heuristic: "推测", merged: "官方 + 目录", manual: "手动" };

// Local constants equivalent to PMC-1 §1.1 and §1.7. They only apply when an older backend omits `model_schema`.
export const fallbackSchema: SchemaLike = {
  kinds: [
    { kind: "chat", protocols: ["open_ai_compat", "anthropic", "gemini", "mock"] },
    { kind: "embedding", protocols: ["open_ai_compat", "gemini", "mock"] },
    { kind: "judge", protocols: ["typesafe_jev", "mock"] },
  ],
  roles: [
    { role: "attention_judge", accepts: ["judge", "chat"] },
    { role: "executive_planner", accepts: ["chat"] },
    { role: "language_speaker", accepts: ["chat"] },
    { role: "skill_planner", accepts: ["chat"] },
    { role: "memory_retention_judge", accepts: ["judge", "chat"] },
    { role: "memory_compactor", accepts: ["chat"] },
    { role: "memory_embedder", accepts: ["embedding"], shared_dimension: true },
    { role: "introspection_reviewer", accepts: ["chat"] },
  ],
  embedding_dimension: null,
};

const isKind = (value: unknown): value is ModelKind => value === "chat" || value === "embedding" || value === "judge";
const list = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** Mirrors `ModelSpec::effective_kind` (PMC-1 §1.3). */
export function effectiveKind(model: Row, protocol?: string): ModelKind {
  if (isKind(model.kind)) return model.kind;
  if (protocol === "typesafe_jev") return "judge";
  const caps = list(model.capabilities);
  if (caps.includes("embedding") && !caps.includes("text")) return "embedding";
  return "chat";
}

export function kindProtocols(schema: SchemaLike, kind: string): string[] {
  return schema.kinds.find((row) => row.kind === kind)?.protocols ?? [];
}

export function kindSupportsProtocol(schema: SchemaLike, kind: string, protocol: string | undefined): boolean {
  return Boolean(protocol) && kindProtocols(schema, kind).includes(protocol as string);
}

export function providerSupportsKind(schema: SchemaLike, kind: string, provider?: { protocol?: string; presetKinds?: unknown }): boolean {
  const kinds = provider?.presetKinds;
  return kindSupportsProtocol(schema, kind, provider?.protocol) &&
    (!Array.isArray(kinds) || !kinds.length || kinds.includes(kind));
}

export function roleRule(schema: SchemaLike, role: string): RoleRule | undefined {
  return schema.roles.find((row) => row.role === role);
}

/** A role absent from the schema (custom roles) accepts every kind. */
export function roleAccepts(schema: SchemaLike, role: string, kind: string): boolean {
  const rule = roleRule(schema, role);
  return rule ? rule.accepts.includes(kind) : true;
}

/** Role acceptance plus the legacy clause: an implicit-kind model carrying `embedding` may still be a memory embedder. */
export function modelFitsRole(schema: SchemaLike, role: string, model: Row, protocol: string | undefined): boolean {
  if (typeof model.id !== "string" || !model.id.trim() || !protocol) return false;
  if (roleAccepts(schema, role, effectiveKind(model, protocol))) return true;
  return role === "memory_embedder" && !isKind(model.kind) && list(model.capabilities).includes("embedding");
}

export function providerProtocol(provider: Row, presets: { id: string; protocol?: string | null }[], fallback = ""): string {
  const own = typeof provider.protocol === "string" ? provider.protocol : "";
  if (own) return own;
  const preset = presets.find((row) => row.id === provider.preset);
  return preset?.protocol || (typeof provider.preset === "string" ? provider.preset : "") || fallback;
}

/** `Model_ID/Name` -> `model_id_name`; empty -> `model`; collisions get `_2`, `_3`, ... */
export function modelIdFromRemoteName(remote: string, existing: Iterable<string>): string {
  const base = remote.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "") || "model";
  const taken = new Set(existing);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = base + "_" + n;
  return id;
}

/** Same rule for provider ids: append `_2` on conflict. */
export function uniqueId(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = base + "_" + n;
  return id;
}

export type DimensionInfo = {
  default_dimension?: number | null; supported_dimensions?: number[] | null;
  max_dimension?: number | null; dimension_param?: boolean | null;
};
export type EmbeddingFit = "native" | "reducible" | "incompatible" | "unknown";

/**
 * Fit of a discovered embedding model against the locked vector dimension.
 * native: it emits that size by default; reducible: it can be asked for it (needs request_dimension);
 * incompatible: it cannot produce it; unknown: not enough facts. Without a lock, a known default is native.
 */
export function embeddingFit(info: DimensionInfo, locked: number | null | undefined): EmbeddingFit {
  const fallback = info.default_dimension ?? null;
  const supported = info.supported_dimensions ?? [];
  const max = info.max_dimension ?? null;
  if (locked === null || locked === undefined) return fallback !== null || supported.length || max !== null ? "native" : "unknown";
  if (fallback === locked) return "native";
  const reachable = supported.includes(locked) || (max !== null && locked <= max);
  if (reachable) return info.dimension_param === true ? "reducible" : info.dimension_param === false ? "incompatible" : "unknown";
  return fallback === null && !supported.length && max === null ? "unknown" : "incompatible";
}

/** 128000 -> `128K`, 1048576 -> `1M`, 1500000 -> `1.5M`, 512 -> `512`. */
export function formatTokens(count: number): string {
  if (!Number.isFinite(count) || count < 0) return "";
  if (count >= 1_000_000) return (Math.round(count / 100_000) / 10).toString().replace(/\.0$/, "") + "M";
  if (count >= 1_000) return Math.round(count / 1_000) + "K";
  return String(Math.round(count));
}

export type DiscoveredLike = {
  remote_name: string; display_name?: string | null; kind?: string | null;
  context_window?: number | null; max_output?: number | null;
  input_modalities?: string[] | null; output_modalities?: string[] | null;
  supports_tools?: boolean | null; supports_reasoning?: boolean | null; supports_structured_output?: boolean | null;
  default_dimension?: number | null; supported_dimensions?: number[] | null; max_dimension?: number | null;
  dimension_param?: boolean | null; metadata_source?: string | null;
};

const metadataSources: Record<string, string> = { provider: "provider", registry: "registry", heuristic: "heuristic", merged: "provider" };

// Only descriptive fields can be imported into existing models. Keep the allowlist
// separate from the dimension/credential/capability defaults for a *new* model.
export const metadataLabels = {
  context_window: "上下文窗口", max_output: "模型标称输出上限",
  input_modalities: "输入模态", output_modalities: "输出模态",
  supports_tools: "工具调用", supports_reasoning: "推理", supports_structured_output: "结构化输出",
  supported_dimensions: "可选向量维度", max_dimension: "最大向量维度",
};
export type MetadataKey = keyof typeof metadataLabels;
const metadataKeys = Object.keys(metadataLabels) as MetadataKey[];
const known = (value: unknown) => value !== null && value !== undefined && value !== "" && (!Array.isArray(value) || value.length > 0);
export const hasMetadata = (metadata: Row) => metadataKeys.some((key) => known(metadata[key]));

function metadataSnapshot(item: DiscoveredLike, now: number): Row {
  const metadata: Row = {};
  for (const key of metadataKeys) {
    if (known(item[key])) metadata[key] = item[key];
  }
  const source = item.metadata_source ? metadataSources[item.metadata_source] : undefined;
  if (source) { metadata.source = source; metadata.fetched_at_unix_ms = now; }
  return metadata;
}

export function metadataChanges(metadata: Row, item: DiscoveredLike) {
  return metadataKeys.filter((key) => known(item[key]) && JSON.stringify(metadata[key]) !== JSON.stringify(item[key]))
    .map((key) => ({ key, before: metadata[key], after: item[key], conflict: known(metadata[key]) }));
}

/** A change is only valid for the exact local target whose metadata was reviewed. */
export function updateMetadata(model: Row, provider: { id: string; protocol: string }, item: DiscoveredLike,
  selected: ReadonlySet<MetadataKey>, fetchedAt: number): Row {
  if (model.provider !== provider.id || model.remote_name !== item.remote_name || effectiveKind(model, provider.protocol) !== item.kind) return model;
  const previous = (model.metadata ?? {}) as Row;
  const changes = metadataChanges(previous, item).filter(({ key }) => selected.has(key));
  if (!changes.length) return model;
  const metadata = { ...previous };
  const snapshot = metadataSnapshot(item, fetchedAt);
  for (const { key } of changes) metadata[key] = snapshot[key];
  // Metadata has one provenance field. Never label retained manual or mixed
  // values as coming from the provider, even when only filling unknowns.
  const retainsOtherValues = metadataKeys.some(key => known(previous[key]) && !changes.some(c => c.key === key));
  const mixed = retainsOtherValues && previous.source !== snapshot.source;
  metadata.source = mixed ? "manual" : snapshot.source ?? "manual";
  metadata.fetched_at_unix_ms = fetchedAt;
  return { ...model, metadata };
}

/** Commas commit tags, not individual keystrokes; normalize only at a commit boundary. */
export function modalityTags(input: string): string[] {
  return [...new Set(input.split(/[,，、\n]/u).map(s => s.trim().toLowerCase()).filter(Boolean))];
}

/** PMC-1 §6.4: turn a discovered entry into a `ModelSpec` with an explicit kind and a metadata snapshot. */
export function buildModelSpec(item: DiscoveredLike, options: {
  id: string; provider: string; protocol?: string; lockedDimension?: number | null; now: number;
}): Row {
  const kind = isKind(item.kind) ? item.kind : "chat";
  const spec: Row = { id: options.id, provider: options.provider, remote_name: item.remote_name, kind };
  if (item.display_name && item.display_name !== item.remote_name) spec.display_name = item.display_name;
  const metadata = metadataSnapshot(item, options.now);
  if (Object.keys(metadata).length) spec.metadata = metadata;
  if (kind === "embedding") {
    const locked = options.lockedDimension ?? undefined;
    const dimension = locked ?? item.default_dimension ?? item.max_dimension ?? undefined;
    if (dimension !== undefined) spec.dimension = dimension;
    if (embeddingFit(item, locked) === "reducible") spec.request_dimension = true;
  } else if (kind === "chat" && options.protocol === "anthropic") {
    spec.capabilities = ["prompt_cache_breakpoint"];
  }
  return spec;
}

export type Cascade = { removedModels: string[]; touchedRoutes: { role: string; models: string[] }[] };

/** Models that name `providerId`, and the route candidates that would lose them. */
export function providerImpact(providerId: string, models: Row[], routes: Row): Cascade {
  const removedModels = models.filter((model) => model.provider === providerId).map((model) => String(model.id));
  return { removedModels, touchedRoutes: routeImpact(removedModels, routes) };
}

export function routeImpact(modelIds: string[], routes: Row): Cascade["touchedRoutes"] {
  const gone = new Set(modelIds);
  return Object.entries(routes).flatMap(([role, route]) => {
    const used = list((route as Row | undefined)?.models).filter((id) => gone.has(id));
    return used.length ? [{ role, models: used }] : [];
  });
}

/** Remove route candidates that point at `modelIds`; other route fields are preserved. */
export function stripCandidates(routes: Row, modelIds: Iterable<string>): Row {
  const gone = new Set(modelIds);
  const next: Row = {};
  for (const [role, route] of Object.entries(routes)) {
    const row = route as Row;
    next[role] = Array.isArray(row?.models) ? { ...row, models: row.models.filter((id) => !gone.has(id as string)) } : route;
  }
  return next;
}

export type PresetLike = { id: string; protocol?: string | null; default_endpoint?: string | null; endpoint_variants?: { endpoint: string }[] | null };

function originOf(endpoint: string): string | undefined {
  try { return new URL(endpoint).origin; } catch { return undefined; }
}

/** A preset whose default or variant endpoint shares the origin of `endpoint`, preferring `protocol`. */
export function detectPreset<T extends PresetLike>(endpoint: string, presets: T[], protocol?: string): T | undefined {
  const origin = originOf(endpoint.trim());
  if (!origin) return undefined;
  const matches = presets.filter((preset) => [preset.default_endpoint, ...(preset.endpoint_variants ?? []).map((variant) => variant.endpoint)]
    .some((candidate) => candidate && originOf(candidate) === origin));
  return matches.find((preset) => preset.protocol === protocol) ?? matches[0];
}

export function countByKind(models: Row[], protocol: string | undefined): Record<ModelKind, number> {
  const counts: Record<ModelKind, number> = { chat: 0, embedding: 0, judge: 0 };
  for (const model of models) counts[effectiveKind(model, protocol)]++;
  return counts;
}

export function kindSummary(counts: Record<ModelKind, number>): string {
  return modelKinds.filter((kind) => counts[kind] > 0).map((kind) => kindLabels[kind] + " " + counts[kind]).join(" · ");
}

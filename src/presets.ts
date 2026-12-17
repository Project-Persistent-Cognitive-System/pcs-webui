import { presetSchema, record, str, type ConfigBundle, type Fields } from "./contracts";

export type Preset = {
  id: string; title: string; description: string; category: string; protocol: string;
  default_endpoint: string; endpoint_variants: { label: string; endpoint: string }[]; endpoint_placeholder: string;
  default_api_key_env: string; auth_required?: boolean; auth_scheme: string; api_version: string; timeout_ms?: number;
  dialect: Fields | null; kinds: string[]; model_listing: string; docs_url: string;
};

export const presetCategories: readonly (readonly [string, string])[] = [
  ["vendor", "官方厂商"], ["cloud", "云平台"], ["aggregator", "聚合网关"], ["local", "本地推理"], ["system", "系统"],
];

// Fallback only for backends that predate the rich preset projection.
export const protocolAuthScheme: Record<string, string> = {
  open_ai_compat: "bearer", anthropic: "x_api_key", gemini: "x_goog_api_key", typesafe_jev: "bearer", mock: "none",
};
export const protocolNames: Record<string, string> = {
  open_ai_compat: "OpenAI 兼容", openai_compat: "OpenAI 兼容", anthropic: "Anthropic",
  gemini: "Gemini", typesafe_jev: "TypeSafe Jev", mock: "Mock",
};

/** Presets come from the bundle only; nothing about a vendor is hard-coded here beyond its icon. */
export function readPresets(source: ConfigBundle["presets"]): Preset[] {
  const rows = Array.isArray(source) ? source : Object.entries(source).map(([id, row]) => ({ id, ...record(row) }));
  return rows.flatMap((item) => {
    const row = presetSchema.safeParse(typeof item === "string" ? { id: item } : item);
    if (!row.success) return [];
    const data = row.data;
    const protocol = str(data.protocol);
    return [{
      id: data.id, title: str(data.title) || str(data.name) || data.id,
      description: str(data.description) || "使用 PCS 提供的协议默认值",
      category: str(data.category) || (protocol === "mock" ? "system" : "vendor"), protocol,
      default_endpoint: str(data.default_endpoint), endpoint_variants: data.endpoint_variants ?? [],
      endpoint_placeholder: str(data.endpoint_placeholder), default_api_key_env: str(data.default_api_key_env),
      auth_required: data.auth_required ?? undefined, auth_scheme: str(data.auth_scheme), api_version: str(data.api_version),
      timeout_ms: data.timeout_ms ?? undefined, dialect: data.dialect ? record(data.dialect) : null,
      kinds: data.kinds ?? [], model_listing: str(data.model_listing), docs_url: str(data.docs_url),
    }];
  });
}

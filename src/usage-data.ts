import { num, str, type UsageSummary } from "./contracts";
import type { TelemetryEntry } from "./telemetry";

export const format = new Intl.NumberFormat("zh-CN");
export const duration = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
export type UsageRow = { id: string; tokens: number; calls?: number; failed?: number; reported?: number };
export type Trace = { id: number; attempt: string; logical: string; arena: string; trigger?: number; wave: string; task: string; when: number; role: string; model: string; provider: string; protocol: string; tokens?: number; latency?: number; ok?: boolean; fallback?: number };

export function modelName(id: string) { return id === "local_fallback" ? "本地回退" : id || "未标注模型"; }

export function traces(entries: TelemetryEntry[]): Trace[] {
  return entries.filter(({ kind }) => kind === "ModelCallTrace").map(({ id, receivedAt, data }) => ({
    attempt: str(data.attempt_id), logical: str(data.logical_id), arena: str(data.arena_key), trigger: num(data.trigger_seq), wave: str(data.wave_id), task: str(data.task_id),
    id, when: receivedAt, role: str(data.task_role ?? data.role, "未标注认知模块"),
    model: str(data.model_id, data.model_id === null && data.provider_id === null ? "local_fallback" : ""),
    provider: str(data.provider_id), protocol: str(data.protocol), tokens: num(data.usage_tokens ?? data.total_tokens),
    latency: num(data.latency_ms ?? data.elapsed_ms), ok: typeof data.ok === "boolean" ? data.ok : undefined,
    fallback: num(data.fallback_index),
  }));
}

export function rows(value: UsageSummary["by_role"] | UsageSummary["by_model"]): UsageRow[] {
  return Object.entries(value).map(([id, row]) => ({
    id, tokens: row.tokens, calls: row.calls, failed: row.failed_calls, reported: "reported_calls" in row ? num(row.reported_calls) : undefined,
  })).sort((a, b) => b.tokens - a.tokens);
}

export function group(samples: Trace[], key: "role" | "model") {
  const table = new Map<string, UsageRow>();
  for (const trace of samples) {
    if (key === "model" && trace.model === "local_fallback") continue;
    const id = trace[key] || (key === "model" ? "未标注模型" : "未标注认知模块");
    const row = table.get(id) ?? { id, tokens: 0, calls: 0, failed: 0 };
    row.tokens += trace.tokens ?? 0;
    row.reported = (row.reported ?? 0) + (trace.tokens === undefined ? 0 : 1);
    row.calls = (row.calls ?? 0) + 1;
    row.failed = (row.failed ?? 0) + (trace.ok === false ? 1 : 0);
    table.set(id, row);
  }
  return Array.from(table.values()).sort((a, b) => b.tokens - a.tokens);
}

export function stats(summary: UsageSummary | null | undefined, samples: Trace[]) {
  const measured = samples.filter((trace) => trace.latency !== undefined);
  const measuredAvg = measured.length ? measured.reduce((sum, trace) => sum + trace.latency!, 0) / measured.length : undefined;
  const aggregateAvg = summary && summary.total_calls > 0
    ? Object.values(summary.by_role).reduce((total, row) => total + row.total_latency_ms, 0) / summary.total_calls : undefined;
  const known = samples.filter((trace) => trace.tokens !== undefined);
  return {
    calls: summary?.total_calls ?? samples.length,
    failed: summary?.failed_calls ?? samples.filter((trace) => trace.ok === false).length,
    tokens: summary?.reported_calls === 0 ? undefined : summary?.total_tokens ?? (known.length ? known.reduce((sum, trace) => sum + trace.tokens!, 0) : undefined),
    avg: aggregateAvg ?? measuredAvg, avgFromServer: aggregateAvg !== undefined,
  };
}

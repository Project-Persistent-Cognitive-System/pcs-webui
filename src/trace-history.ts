import { z } from "zod";
import { api } from "./contracts";
import { eventNames, type EventKind, type TelemetryEntry } from "./telemetry";
import { withTaskSpans } from "./trace-data";

const count = z.number().int().nonnegative();
const time = count.max(8.64e15);
const id = z.string().min(1);
const summary = z.object({
  event_id: id, run_id: id, kind: id, at_ms: time, started_ms: time.nullable(), duration_ms: count.nullable(),
  arena_key: id.nullable(), trigger_seq: count.nullable(), task_id: id.nullable(), wave_id: id.nullable(),
  logical_id: id.nullable(), attempt_id: id.nullable(), details: z.record(z.string(), z.unknown()),
});
const history = z.object({
  events: z.array(summary).max(500), next_cursor: z.string().nullable(), gaps: z.array(z.string()),
  retention_hours: count.max(720),
});
const retention = z.object({ revision: count, retention_hours: count.max(720) });
export type Retention = z.infer<typeof retention>;
export type TracePage = z.infer<typeof history>;
export type TraceQuery = {
  from_ms?: number; to_ms?: number; arena_key?: string; kind?: string; run_id?: string; task_id?: string;
  concern_id?: string; goal_id?: string; trigger_seq?: number;
  wave_id?: string; logical_id?: string; attempt_id?: string; cursor?: string; limit?: number;
};

export function queryTraces(token: string, input: TraceQuery, signal?: AbortSignal) {
  return api("/telemetry/query", { token, body: input, signal, schema: history });
}

export function getRetention(token: string, signal?: AbortSignal) {
  return api("/telemetry/settings", { token, signal, schema: retention });
}

export function saveRetention(token: string, value: Retention) {
  return api("/telemetry/settings", { token, body: value, method: "PUT", schema: retention });
}

export function flattenHistory(pages: TracePage[]) {
  const entries: TelemetryEntry[] = [], seen = new Set<string>();
  let unknown = 0;
  for (const page of pages) for (const row of page.events) {
    if (!Object.hasOwn(eventNames, row.kind)) { unknown++; continue; }
    const identity = JSON.stringify([row.run_id, row.event_id]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const { details, run_id, event_id, started_ms, at_ms, kind, ...fields } = row;
    const data: Record<string, unknown> = { ...details, ...fields };
    if (kind === "ModelCallTrace" && fields.duration_ms !== null) data.latency_ms = fields.duration_ms;
    entries.push({
      id: -(entries.length + 1), run: run_id, eventId: event_id, occurredAt: at_ms, receivedAt: at_ms,
      startedAt: started_ms ?? undefined, data, kind: kind as EventKind,
    });
  }
  return { entries: withTaskSpans(entries), unknown };
}

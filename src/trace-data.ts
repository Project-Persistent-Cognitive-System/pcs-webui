import type { TelemetryEntry as Entry } from "./telemetry";

export type Pulse = {
  key: string; wave: string; arena: string; gear: string; dmn: boolean; events: Entry[];
  broadcast: boolean; when: number; seq?: number;
};
export type TraceRef = { wave?: string; task?: string; logical?: string };

const text = (value: unknown) => typeof value === "string" ? value : "";
const integer = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const arena = (e: Entry) => text(e.data.arena_key);
const keyOf = (e: Entry, key: string | number) => JSON.stringify([e.run, arena(e), key]);
const sequence = (e: Entry) => integer(e.data.trigger_seq ?? (e.kind === "PerceptStamped" ? e.data.arena_seq : null));

export function activityEvent(kind: Entry["kind"]) {
  return kind === "ConsciousWaveBroadcast" || kind === "PerceptStamped" || kind === "AttentionAssessed" ||
    kind === "TaskStateChanged" || kind === "ModelCallTrace" || kind === "OutcomeVerified" ||
    kind === "SpeechSegmentDelivered" || kind === "GoalEvidenceApplied" || kind === "AgencyDecision" || kind === "PlanningMemory" || kind === "PluginUsage";
}

// Only bind a trigger or task when the process, arena and identity agree uniquely.
// A planner can reserve a wave ID without ultimately broadcasting it.
function waveIndex(entries: Entry[]) {
  const triggers = new Map<string, string>(), tasks = new Map<string, string>();
  function link(index: Map<string, string>, key: string, wave: string) {
    index.set(key, index.has(key) && index.get(key) !== wave ? "" : wave);
  }
  for (const e of entries) {
    const wave = text(e.data.wave_id), task = text(e.data.task_id), seq = sequence(e);
    if (!wave || !arena(e)) continue;
    if (task) link(tasks, keyOf(e, task), wave);
    if (seq !== undefined) link(triggers, keyOf(e, seq), wave);
  }
  return (e: Entry) => {
    // Later goal feedback can cite a task without belonging to its action wave.
    if (e.kind === "GoalEvidenceApplied") return "";
    const wave = text(e.data.wave_id), task = text(e.data.task_id), seq = sequence(e);
    if (wave) return wave;
    if (task) return tasks.get(keyOf(e, task)) ?? "";
    return seq === undefined ? "" : triggers.get(keyOf(e, seq)) ?? "";
  };
}

export function groupPulses(entries: Entry[]) {
  const resolve = waveIndex(entries);
  const pulses = new Map<string, Pulse>();
  for (const e of entries) {
    const wave = resolve(e), seq = sequence(e);
    if (!wave && e.kind !== "AttentionAssessed") continue;
    const key = keyOf(e, wave || "attention:" + e.id);
    const pulse: Pulse = pulses.get(key) ?? {
      key, wave, arena: arena(e), gear: "", dmn: false, events: [], broadcast: false, when: e.receivedAt,
    };
    pulse.seq ??= seq;
    pulse.broadcast ||= e.kind === "ConsciousWaveBroadcast";
    if (!pulse.gear || e.kind === "ConsciousWaveBroadcast")
      pulse.gear = text(e.data.gear) || (integer(e.data.gear) !== undefined ? "Gear" + e.data.gear : pulse.gear);
    pulse.dmn ||= e.data.dmn === true || e.data.origin_class === "InternalDmn";
    pulse.events.push(e);
    pulses.set(key, pulse);
  }
  for (const pulse of pulses.values()) pulse.events.reverse();
  return Array.from(pulses.values());
}

export function scopeEntries(entries: Entry[], ref: TraceRef) {
  if (ref.wave) {
    const resolve = waveIndex(entries);
    return entries.filter(e => resolve(e) === ref.wave);
  }
  if (ref.logical) return entries.filter(e => e.data.logical_id === ref.logical);
  if (ref.task) return entries.filter(e => e.data.task_id === ref.task);
  return entries;
}

export function traceIssue(e: Entry) {
  return e.kind === "lagged" || e.kind === "reconnected" || e.kind === "SubscriberOverloaded" ||
    e.data.ok === false || e.data.succeeded === false || e.data.interrupted === true || e.data.phase === "failed";
}

export function pulseStatus(p: Pulse) {
  const verified = p.events.filter(e => e.kind === "OutcomeVerified");
  if (verified.some(e => e.data.interrupted === true)) return "已中断";
  if (verified.some(e => e.data.succeeded === false)) return "核验未成功";
  if (verified.length) return verified.length + " 项已核验";
  if (p.broadcast) return "已广播";
  if (p.wave) return "未见广播";
  if (p.gear === "Gear0" || p.events.some(e => e.kind === "AttentionAssessed" && e.data.passed === false)) return "门控静默";
  return "注意判别";
}

export function elapsed(e: Entry) {
  if (e.kind === "TaskStateChanged") return integer(e.data.duration_ms);
  if (e.kind === "ModelCallTrace") return integer(e.data.latency_ms ?? e.data.elapsed_ms ?? e.data.duration_ms);
}

// Receipt timestamps may be batched or delayed. Never subtract a model's
// duration from the browser receipt time to manufacture a source interval.
export function span(e: Entry) {
  const end = e.occurredAt ?? e.receivedAt;
  const start = e.occurredAt !== undefined && e.startedAt !== undefined && e.startedAt <= end ? e.startedAt : end;
  return { start, end };
}

// Task completion rows may have only a duration. Pair them with an explicit
// start in this result set, never across runs, waves or reused task IDs.
export function withTaskSpans(events: Entry[]) {
  const starts = new Map<string, number | null>();
  function taskKey(e: Entry) {
    if (e.kind !== "TaskStateChanged" || e.occurredAt === undefined || !e.run || !arena(e) ||
        !text(e.data.wave_id) || !text(e.data.task_id)) return;
    return JSON.stringify([e.run, arena(e), e.data.wave_id, e.data.task_id]);
  }
  for (const e of events) {
    const key = taskKey(e);
    if (key && e.data.phase === "started") starts.set(key, starts.has(key) ? null : e.occurredAt!);
  }
  return events.map(e => {
    const key = taskKey(e);
    if (!key || e.startedAt !== undefined || !["finished", "cancelled", "failed"].includes(text(e.data.phase))) return e;
    const start = starts.get(key);
    if (start == null || start > e.occurredAt!) return e;
    return { ...e, startedAt: start };
  });
}

export function bounds(events: Entry[]) {
  let start = Infinity, end = -Infinity;
  for (const e of events) {
    const range = span(e);
    start = Math.min(start, range.start);
    end = Math.max(end, range.end);
  }
  return events.length ? { start, end: Math.max(start + 1, end) } : { start: 0, end: 1 };
}

export function histogram(events: Entry[], count: number) {
  const { start, end } = bounds(events);
  const bins = Array.from({ length: count }, () => ({ all: 0, issues: 0 }));
  let peak = 1;
  for (const e of events) {
    const index = Math.min(count - 1, Math.floor((span(e).end - start) * count / (end - start)));
    peak = Math.max(peak, ++bins[index].all);
    if (traceIssue(e)) bins[index].issues++;
  }
  return { bins, peak, start, end };
}

// Input is newest first. Retries only share a node with an explicit logical ID.
export function callTree(entries: Entry[]) {
  const resolve = waveIndex(entries);
  type Node = { wave: string; arena: string; calls: Map<string, Entry[]> };
  const roots = new Map<string, Node>();
  for (const entry of entries) {
    if (entry.kind !== "ModelCallTrace") continue;
    const wave = resolve(entry), logical = text(entry.data.logical_id);
    const key = keyOf(entry, wave), id = logical || "entry:" + entry.id;
    const root = roots.get(key) ?? { wave, arena: arena(entry), calls: new Map<string, Entry[]>() };
    const attempts = root.calls.get(id) ?? [];
    attempts.push(entry);
    root.calls.set(id, attempts);
    roots.set(key, root);
  }
  for (const root of roots.values()) for (const attempts of root.calls.values()) attempts.reverse();
  return Array.from(roots.values());
}

export function latencySummary(events: Entry[]) {
  const samples = events.flatMap(e => {
    const ms = elapsed(e);
    return e.kind === "ModelCallTrace" && ms !== undefined ? [ms] : [];
  }).sort((a, b) => a - b);
  const percentile = (percent: number): number | undefined => samples[Math.ceil(samples.length * percent) - 1];
  return { count: samples.length, p50: percentile(.5), p95: percentile(.95) };
}

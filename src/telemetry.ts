import { useEffect, useRef, useState } from "react";
import { laggedEvent, record, speechSegment, str, type Arena, type Fields, type SpeechSegment, type Turn } from "./contracts";
import { readSse } from "./sse";
import { activityEvent } from "./trace-data";

export const eventNames = {
  SubscriberHighWater: "队列积压", SubscriberOverloaded: "过载", lagged: "跳帧", reconnected: "重连",
  PerceptStamped: "感知进入", AttentionAssessed: "注意判别", ConsciousWaveBroadcast: "认知波次",
  TaskStateChanged: "任务状态", OutcomeVerified: "结果核验", ModelCallTrace: "模型调用",
  SpeechSegmentDelivered: "分句交付",
  GoalEvidenceApplied: "目标证据生效", AgencyDecision: "自主决策", PlanningMemory: "规划记忆", PluginUsage: "插件用量",
  MindTick: "稳态采样", SystemReloaded: "配置重载",
} as const;
export type EventKind = keyof typeof eventNames;
export type StreamStatus = "connecting" | "open" | "retrying";
export interface TelemetryEntry {
  id: number; receivedAt: number; kind: EventKind; data: Fields;
  run?: string; occurredAt?: number; startedAt?: number; eventId?: string;
}
export type SpeechTask = {
  taskId: string; arenaSeq: number; confidentiality: SpeechSegment["confidentiality"]; segments: readonly SpeechSegment[];
  interrupted?: boolean;
};
interface Feed {
  scope: string;
  status: StreamStatus;
  entries: TelemetryEntry[];
  activity: TelemetryEntry[];
  skipped: number;
  unrecognized: number;
  speechByArena: ReadonlyMap<string, readonly SpeechTask[]>;
  archivingByArena: ReadonlyMap<string, readonly SpeechTask[]>;
  reconcileSpeech: (arenas: readonly Arena[]) => void;
}

export const maximumEntries = 400;
class Ring {
  private next = 0;
  private size = 0;
  private buffer = new Array<TelemetryEntry>(maximumEntries);

  push(entry: TelemetryEntry) {
    this.buffer[this.next] = entry;
    this.next = (this.next + 1) % maximumEntries;
    this.size = Math.min(maximumEntries, this.size + 1);
  }

  latest() {
    return Array.from({ length: this.size }, (_, index) =>
      this.buffer[(this.next - index - 1 + maximumEntries) % maximumEntries]);
  }
}

function decode(event: string, raw: string): { kind: EventKind; data: Fields } | undefined {
  let envelope: Fields;
  try { envelope = record(JSON.parse(raw)); }
  catch { return; }

  // Consume named SSE events and Rust's externally tagged JSON event enums.
  const candidate = Object.keys(envelope).find((key) => Object.hasOwn(eventNames, key));
  const typed = str(envelope.type ?? envelope.kind);
  if (event === "lagged") return { kind: event, data: envelope };
  if (Object.hasOwn(eventNames, event) && event !== "reconnected") {
    const data = record(envelope[event] ?? envelope.payload ?? envelope.data);
    return { kind: event as EventKind, data: Object.keys(data).length ? data : envelope };
  }
  if (candidate) return { kind: candidate as EventKind, data: record(envelope[candidate]) };
  if (Object.hasOwn(eventNames, typed) && typed !== "reconnected") {
    return { kind: typed as EventKind, data: record(envelope.data ?? envelope.payload ?? envelope) };
  }
}

const emptySpeech: Feed["speechByArena"] = new Map();
const ignoreSnapshot: Feed["reconcileSpeech"] = () => {};

function blank(scope: string): Feed {
  return { scope, status: "connecting", entries: [], activity: [], skipped: 0, unrecognized: 0,
    speechByArena: emptySpeech, archivingByArena: emptySpeech, reconcileSpeech: ignoreSnapshot };
}

export function hasArchivedSpeech(turns: readonly Turn[] | undefined, sequence: number) {
  // The triggering user turn and its assistant reply can have the same arena sequence.
  return turns?.some((turn) =>
    (turn.role.toLowerCase() === "assistant" && turn.arena_seq === sequence) ||
    (turn.role.toLowerCase() === "summary" && turn.arena_seq >= sequence)) ?? false;
}

export function useTelemetry(token: string, authorized: boolean, epoch: number, reloadSnapshot: () => void) {
  const scope = epoch + (authorized ? "/principal" : "/public");
  const [view, setView] = useState<Feed>(() => blank(scope));
  const refresh = useRef(reloadSnapshot);
  useEffect(() => { refresh.current = reloadSnapshot; }, [reloadSnapshot]);

  useEffect(() => {
    const controller = new AbortController();
    const ring = new Ring();
    // Keep sparse cognition events independent of pressure on the live log.
    // This cache is discarded on exactly the same scope boundary as speech.
    const activity = new Ring();
    let connection = 0;
    let activityChanged = false;
    const current = blank(scope);
    const speech = new Map<string, { arena: string; task: SpeechTask }>();
    const archiving = new Map<string, { arena: string; task: SpeechTask; expires: ReturnType<typeof setTimeout> }>();
    const settled = new Set<string>();
    let snapshots: readonly Arena[] = [];
    let sequence = 0;
    let retryAfter = 1000;
    let everConnected = false;
    let lastRefresh = 0;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;

    function isArchived(arena: string, sequence: number) {
      return hasArchivedSpeech(snapshots.find((item) => item.arena_key === arena)?.recent_turns, sequence);
    }

    function byArena(tasks: Iterable<{ arena: string; task: SpeechTask }>) {
      const grouped = new Map<string, SpeechTask[]>();
      for (const { arena, task } of tasks) {
        if (!grouped.has(arena)) grouped.set(arena, []);
        grouped.get(arena)!.push(task);
      }
      return grouped;
    }
    function render() {
      if (controller.signal.aborted) return;
      if (activityChanged) {
        current.activity = activity.latest();
        activityChanged = false;
      }
      setView({ ...current, entries: ring.latest(), speechByArena: byArena(speech.values()),
        archivingByArena: byArena(archiving.values()) });
    }
    function flushSoon() {
      if (flushTimer) return;
      flushTimer = setTimeout(() => {
        flushTimer = undefined;
        render();
      }, 120);
    }
    function updateSnapshot(force = false) {
      const now = Date.now();
      if (!force && now - lastRefresh < 1250) return;
      lastRefresh = now;
      refresh.current();
    }
    function push(kind: EventKind, data: Fields) {
      const entry = { id: ++sequence, receivedAt: Date.now(), run: "stream-" + connection, kind, data };
      ring.push(entry);
      if (activityEvent(kind)) {
        const { text: _text, summary_preview: _preview, ...summary } = data;
        activity.push({ ...entry, data: summary });
        activityChanged = true;
      }
    }
    function settle(taskId: string) {
      if (!taskId) return false;
      settled.add(taskId);
      if (settled.size > maximumEntries) settled.delete(settled.values().next().value!);
      return speech.delete(taskId);
    }
    function dropArchive(taskId: string) {
      const pending = archiving.get(taskId);
      if (pending) clearTimeout(pending.expires);
      return archiving.delete(taskId);
    }
    current.reconcileSpeech = (arenas) => {
      if (controller.signal.aborted) return;
      snapshots = arenas;
      let changed = false;
      for (const { arena, task } of speech.values()) {
        if (isArchived(arena, task.arenaSeq)) changed = settle(task.taskId) || changed;
      }
      for (const { arena, task } of archiving.values()) {
        if (isArchived(arena, task.arenaSeq)) changed = dropArchive(task.taskId) || changed;
      }
      if (changed) render();
    };
    function addSegment(segment: SpeechSegment) {
      const { task_id, arena_key, arena_seq, segment_index, confidentiality } = segment;
      if (settled.has(task_id) || isArchived(arena_key, arena_seq)) return;
      const previous = speech.get(task_id);
      if (previous && (previous.arena !== arena_key || previous.task.arenaSeq !== arena_seq)) return;
      const segments = previous?.task.segments ?? [];
      if (segments.length >= 128 || segments.some((item) => item.segment_index === segment_index)) return;
      if (!previous && speech.size >= 32) speech.delete(speech.keys().next().value!);
      speech.set(task_id, { arena: arena_key,
        task: { taskId: task_id, arenaSeq: arena_seq, confidentiality,
          segments: [...segments, segment].sort((a, b) => a.segment_index - b.segment_index) } });
    }
    function frame(event: string, raw: string) {
      const decoded = decode(event, raw);
      if (!decoded) {
        current.unrecognized++;
        flushSoon();
        return;
      }
      const { kind, data } = decoded;
      if (!authorized) {
        const statusEvent = kind === "SubscriberOverloaded" || kind === "SubscriberHighWater" || kind === "lagged" || kind === "SystemReloaded";
        if (!statusEvent && (data.confidentiality !== "Public" || kind === "ModelCallTrace" || kind === "GoalEvidenceApplied" || kind === "AgencyDecision" || kind === "PlanningMemory" || kind === "PluginUsage" || kind === "MindTick")) return;
      }
      if (kind === "lagged") {
        const result = laggedEvent.safeParse(data);
        if (!result.success) {
          current.unrecognized++;
          flushSoon();
          return;
        }
        current.skipped += result.data.skipped;
        speech.clear();
        updateSnapshot();
      }
      if (kind === "SpeechSegmentDelivered") {
        const result = speechSegment.safeParse(data);
        if (!result.success) {
          current.unrecognized++;
          flushSoon();
          return;
        }
        addSegment(result.data);
        push(kind, result.data);
        flushSoon();
        return;
      }
      if (kind === "OutcomeVerified") {
        const taskId = str(data.task_id);
        const delivered = speech.get(taskId);
        settle(taskId);
        // Verification can precede the archive snapshot. Keep a short display-only handoff.
        if (authorized && delivered && !isArchived(delivered.arena, delivered.task.arenaSeq)) {
          if (archiving.size >= 32) dropArchive(archiving.keys().next().value!);
          archiving.set(taskId, { ...delivered, task: { ...delivered.task, interrupted: data.interrupted === true },
            expires: setTimeout(() => { if (dropArchive(taskId)) render(); }, 4000) });
        }
        updateSnapshot(true);
      } else if (kind === "SystemReloaded" || kind === "TaskStateChanged" || kind === "ModelCallTrace") updateSnapshot();
      push(kind, data);
      flushSoon();
    }
    async function connect() {
      try {
        const headers = new Headers({ Accept: "text/event-stream" });
        if (token) headers.set("Authorization", "Bearer " + token);
        const response = await fetch("/api/v1/events/stream", {
          headers, signal: controller.signal, cache: "no-store", redirect: "error",
        });
        if (!response.ok || !response.body || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
          if (response.status === 401) updateSnapshot(true);
          await response.body?.cancel();
          throw new Error("SSE connection failed");
        }
        current.status = "open";
        connection++;
        const reconnecting = retryAfter > 1000 || everConnected;
        if (everConnected) push("reconnected", {});
        if (reconnecting) updateSnapshot(true);
        everConnected = true;
        retryAfter = 1000;
        render();
        await readSse(response.body, frame, (milliseconds) => {
          retryAfter = Math.min(10_000, Math.max(500, milliseconds));
        });
      } catch {
        // Connection and framing failures share the bounded reconnection path.
      }
      if (controller.signal.aborted) return;
      current.status = "retrying";
      speech.clear();
      render();
      resumeTimer = setTimeout(() => void connect(), retryAfter);
      retryAfter = Math.min(retryAfter * 2, 10_000);
    }

    void connect();
    return () => {
      controller.abort();
      clearTimeout(resumeTimer);
      clearTimeout(flushTimer);
      for (const taskId of archiving.keys()) dropArchive(taskId);
    };
  }, [scope, token, authorized]);

  return view.scope === scope ? view : blank(scope);
}

export type Stream = ReturnType<typeof useTelemetry>;

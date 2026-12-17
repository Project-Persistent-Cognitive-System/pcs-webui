// Match the authorized summary API. Keep sample messages, media and response
// previews outside the event log, including when live demo data is appended.
const run = "019b6000-5000-7000-8000-000000000001";
const fields = ["arena_key", "trigger_seq", "task_id", "wave_id", "logical_id", "attempt_id"];
const details = ["arena_seq", "gear", "action_ids", "action_id", "phase", "succeeded", "interrupted", "delivered_chars",
  "ok", "qos", "model_id", "provider_id", "task_role", "protocol", "usage_tokens", "fallback_index", "segment_index",
  "salience", "passed", "origin_class", "version", "subscriber", "queued", "cap", "recalled", "compiled", "pointers",
  "instance", "units", "audio_ms", "offline", "source", "disposition", "concern_id", "concern_revision",
  "goal_id", "goal_revision", "proposed", "action_count", "competition", "evidence_id", "result", "status"];
const filters = ["arena_key", "kind", "run_id", "task_id", "wave_id", "logical_id", "attempt_id"];
const allowed = new Set([...filters, "trigger_seq", "concern_id", "goal_id", "from_ms", "to_ms", "cursor", "limit"]);
const invalid = (c, message) => c.json({ errors: [message] }, 422);

export function createTraceMock(onRetention = () => {}) {
  let id = 0;
  let settings = { revision: 1, retention_hours: 24 };
  let events = [];

  function prune() {
    const oldest = Date.now() - settings.retention_hours * 3600000;
    events = settings.retention_hours ? events.filter(e => e.at_ms >= oldest).slice(0, 5000) : [];
  }

  function record(kind, data, at = Date.now()) {
    if (!settings.retention_hours) return;
    const duration = data.duration_ms ?? data.latency_ms ?? null;
    events.unshift({
      kind, run_id: run, event_id: String(++id), at_ms: at, started_ms: duration === null ? null : at - duration,
      duration_ms: duration, ...Object.fromEntries(fields.map(k => [k, data[k] ?? null])),
      details: Object.fromEntries(details.filter(k => Object.hasOwn(data, k)).map(k => [k, data[k]])),
    });
    prune();
  }

  function seed(initial) {
    // Fixture timestamps model the source order. The SSE burst sent on
    // connection has no source clock and is intentionally handled separately.
    const now = Date.now();
    const rows = initial.filter(([, data]) => data.wave_id !== "wave-12" &&
      !(data.arena_key === "public" && (data.arena_seq ?? data.trigger_seq) === 42));
    rows.forEach(([kind, data], i) => record(kind, data, now - 18000 + i * 320));
    const sample = initial.filter(([, data]) => data.wave_id === "wave-12" ||
      (data.arena_key === "public" && (data.arena_seq ?? data.trigger_seq) === 42));
    const offsets = { PerceptStamped: -600, AttentionAssessed: -531, PlanningMemory: -467, ModelCallTrace: -293,
      ConsciousWaveBroadcast: -286, TaskStateChanged: -278, OutcomeVerified: 0 };
    sample.push(["PlanningMemory", { wave_id: "wave-12", trigger_seq: 42, arena_key: "public",
      recalled: ["019b6000-2000-7000-8000-000000000001", "019b6000-2000-7000-8000-000000000004"],
      compiled: ["019b6000-2000-7000-8000-000000000001"], pointers: [] }]);
    for (const [kind, data] of sample.sort(([a], [b]) => offsets[a] - offsets[b])) {
      record(kind, data, now - 900 + (offsets[kind] ?? 0));
    }
  }

  function handler(c, path, body) {
    if (path !== "/api/v1/telemetry/query" && path !== "/api/v1/telemetry/settings") return;
    if (path === "/api/v1/telemetry/settings" && c.req.method === "GET") return c.json(settings);
    if (!body || typeof body !== "object" || Array.isArray(body)) return invalid(c, "需要 JSON 对象");
    if (path === "/api/v1/telemetry/settings" && c.req.method === "PUT") {
      const { retention_hours: hours, revision } = body;
      if (!Number.isSafeInteger(hours) || hours < 0 || hours > 720 || !Number.isSafeInteger(revision) ||
        Object.keys(body).length !== 2) return invalid(c, "保留期限应为 0 到 720 小时之间的整数");
      if (revision !== settings.revision) return c.json({ errors: ["保留设置已变更，请重新读取"] }, 409);
      settings = { revision: revision + 1, retention_hours: hours };
      prune();
      onRetention(hours);
      return c.json(settings);
    }
    if (path !== "/api/v1/telemetry/query" || c.req.method !== "POST") return;
    const { limit = 100, from_ms: from = 0, to_ms: to = Date.now(), cursor } = body;
    if (Object.keys(body).some(k => !allowed.has(k)) ||
      (body.trigger_seq !== undefined && (!Number.isSafeInteger(body.trigger_seq) || body.trigger_seq < 0)) ||
      ["concern_id","goal_id"].some(key => key in body && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body[key])) ||
      filters.some(key => key in body && (typeof body[key] !== "string" || !body[key])) ||
      ![limit, from, to].every(Number.isSafeInteger) || limit < 1 || limit > 500 || from < 0 || to < from ||
      (cursor !== undefined && (typeof cursor !== "string" || !/^before-[1-9]\d*$/.test(cursor)))) return invalid(c, "无效的查询范围");
    prune();
    const before = cursor ? Number(cursor.slice(7)) : Infinity;
    const matches = events.filter(e => Number(e.event_id) < before && e.at_ms >= from && e.at_ms <= to &&
      (body.trigger_seq === undefined || e.trigger_seq === body.trigger_seq) &&
      ["concern_id","goal_id"].every(k => !(k in body) || body[k] === e.details[k]) &&
      filters.every(k => !(k in body) || body[k] === e[k]));
    const rows = matches.slice(0, limit);
    return c.json({ events: rows, next_cursor: matches.length > limit ? "before-" + rows.at(-1).event_id : null,
      gaps: [], retention_hours: settings.retention_hours });
  }
  return Object.assign(handler, { seed, record });
}

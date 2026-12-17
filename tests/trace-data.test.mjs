import test from "node:test";
import assert from "node:assert/strict";
import { createTraceMock } from "../server/mock-traces.mjs";
import { activityEvent, bounds, callTree, groupPulses, histogram, latencySummary,
  pulseStatus, scopeEntries, span, traceIssue, withTaskSpans } from "../src/trace-data.ts";

const event = (id, kind, data, run = "r1") => ({
  id, kind, data: { arena_key: "public", ...data }, run, receivedAt: id * 1000,
});

test("causal joins stay inside the run and arena and refuse ambiguous triggers", () => {
  const entries = [
    event(7, "OutcomeVerified", { task_id: "t", succeeded: true }),
    event(6, "TaskStateChanged", { task_id: "t", wave_id: "w" }),
    event(5, "ConsciousWaveBroadcast", { wave_id: "w", trigger_seq: 1 }),
    event(4, "AttentionAssessed", { trigger_seq: 1, passed: false }, "r2"),
    event(3, "PerceptStamped", { arena_seq: 1, arena_key: "group" }),
    event(2, "PerceptStamped", { arena_seq: 1, origin_class: "InternalDmn" }),
    event(1, "ModelCallTrace", { wave_id: "declared", model_id: "test" }),
  ];
  const pulse = groupPulses(entries);
  assert.equal(pulse[0].dmn, true);
  assert.equal(pulseStatus(pulse[0]), "1 项已核验");
  assert.equal(pulseStatus(pulse[1]), "门控静默");
  assert.equal(pulseStatus(pulse[2]), "未见广播");
  assert.deepEqual(scopeEntries(entries, { wave: "w" }).map(e => e.id), [7, 6, 5, 2]);
  entries.unshift(event(8, "ConsciousWaveBroadcast", { wave_id: "w2", trigger_seq: 1 }));
  assert.deepEqual(scopeEntries(entries, { wave: "w" }).map(e => e.id), [7, 6, 5]);
  assert.equal(activityEvent("MindTick"), false);
  assert.equal(activityEvent("SubscriberOverloaded"), false);
  assert.equal(activityEvent("PlanningMemory"), true);
});

test("call attempts use explicit logical IDs and known latency samples only", () => {
  const events = [event(5, "ModelCallTrace", { logical_id: "retry" }, "r2"),
    event(4, "ModelCallTrace", { logical_id: "retry", latency_ms: 0 }),
    event(3, "ModelCallTrace", { logical_id: "retry", latency_ms: 120, ok: false }),
    event(2, "ModelCallTrace", { latency_ms: 20 }),
    event(1, "ModelCallTrace", {})];
  const tree = callTree(events);
  assert.equal(tree.length, 2);
  assert.equal(tree[1].calls.size, 3);
  assert.deepEqual(tree[1].calls.get("retry").map(e => e.id), [3, 4]);
  assert.deepEqual(latencySummary(events), { count: 3, p50: 20, p95: 120 });
  assert.equal(traceIssue(events[2]), true);
  assert.deepEqual(span(events[2]), { start: 3000, end: 3000 });
  assert.deepEqual(bounds([{ ...events[2], occurredAt: 2950, startedAt: 2830 }]), { start: 2830, end: 2950 });
  const result = histogram(events, 5);
  assert.equal(result.bins.reduce((n, b) => n + b.all, 0), 5);
  assert.equal(result.bins[2].issues, 1);
  assert.equal(result.bins.at(-1).all, 1);
});

test("only observed matching task starts can define a historical span", () => {
  const row = (id, phase, run) => ({
    ...event(id, "TaskStateChanged", { wave_id: "w", task_id: "t", phase }, run), occurredAt: id * 100,
  });
  const end = row(4, "finished"), start = row(1, "started");
  assert.deepEqual(span(withTaskSpans([end, start])[0]), { start: 100, end: 400 });
  for (const entries of [[end], [end, row(2, "started", "other")], [end, row(2, "started"), start],
    [row(3, "finished"), row(5, "started")]]) {
    assert.equal(withTaskSpans(entries)[0].startedAt, undefined);
  }
});

test("historical summaries paginate without retaining text, clear on disable and reject stale revisions", () => {
  const updates = [];
  const handle = createTraceMock(hours => updates.push(hours));
  const request = (method, route, data) => handle({
    req: { method }, json: (body, status = 200) => ({ status, body }),
  }, "/api/v1/telemetry/" + route, data);
  const query = (body = {}) => request("POST", "query", body).body;
  handle.seed([["ConsciousWaveBroadcast", { wave_id: "wave-12", arena_key: "public" }]]);
  handle.record("SpeechSegmentDelivered", { text: "not for retention", segment_index: 0, summary_preview: "private" });
  const first = query({ limit: 1 });
  assert.equal(first.retention_hours, 24);
  assert.deepEqual(first.events[0].details, { segment_index: 0 });
  assert.ok(first.next_cursor);
  const second = query({ cursor: first.next_cursor });
  assert.equal(second.events.length, 2);
  assert.equal(query({ wave_id: "wave-12", kind: "PlanningMemory" }).events[0].details.compiled.length, 1);
  const current = request("GET", "settings").body;
  assert.equal(request("PUT", "settings", { ...current, retention_hours: 721 }).status, 422);
  const disabled = request("PUT", "settings", { ...current, retention_hours: 0 }).body;
  assert.equal(request("PUT", "settings", current).status, 409);
  handle.record("ModelCallTrace", { model_id: "test" });
  assert.equal(query().events.length, 0);
  request("PUT", "settings", { ...disabled, retention_hours: 24 });
  assert.equal(query().events.length, 0);
  assert.deepEqual(updates, [0, 24]);
});

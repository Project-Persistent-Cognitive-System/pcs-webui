import assert from "node:assert/strict";
import test from "node:test";
import { createMemory } from "../server/mock-data.mjs";
import { createMemoryMock } from "../server/mock-memory.mjs";
import { atlasWindow, entityKey, episodeKey, layoutNetwork, memoryEvidence, visibleNetwork } from "../src/memory-network.ts";

test("only distinct matching broadcasts prove compiled memory, without promoting pointers or hidden rows", () => {
  const row = { event_id: "p", kind: "PlanningMemory", arena_key: "public", run_id: "A", wave_id: "x",
    details: { recalled: ["known", "not-compiled", "pointer"], compiled: ["known", "hidden"], pointers: ["pointer"] } };
  const broadcast = { ...row, kind: "ConsciousWaveBroadcast", event_id: "b", details: {} };
  const prove = (extra, run, partial) => memoryEvidence([row, ...extra], { wave: "x", run }, "public",
    new Set(["known", "not-compiled", "pointer"]), partial);
  const proof = prove([broadcast]);
  assert.equal(proof.size, 3);
  assert.equal(proof.get("known").broadcast, true);
  assert.equal(proof.get("pointer").evidence, "仅指针");
  assert.equal(proof.get("not-compiled").broadcast, false);
  assert.equal(proof.has("hidden"), false);
  for (const mutation of [{ arena_key: "private" }, { wave_id: "other" }, { run_id: "B" }, { event_id: "p" }]) {
    assert.equal(prove([{ ...broadcast, ...mutation }], "A").get("known").broadcast, false);
  }
  assert.equal(prove([broadcast, { ...broadcast, run_id: "B" }]).size, 0);
  assert.equal(prove([broadcast], undefined, true).size, 0);
  assert.equal(prove([broadcast], "A", true).get("known").broadcast, true);
});

test("layout is deterministic and bounded, and graph filters never fabricate edges", () => {
  const a = episodeKey("same"), b = entityKey("same"), c = episodeKey("other");
  const graph = { nodes: [{ key: a, kind: "episode" }, { key: b, kind: "entity" }, { key: c, kind: "episode" }],
    edges: [{ from: a, to: b, kind: "entity" }, { from: a, to: c, kind: "similarity" }, { from: c, to: "absent", kind: "revision" }] };
  assert.deepEqual(visibleNetwork(graph, a, false).nodes.map(n => n.key), [a, b]);
  assert.equal(visibleNetwork(graph, a, true).edges.length, 2);
  assert.deepEqual(atlasWindow(graph, b, 2).nodes.map(n => n.key), [b, a]);
  assert.equal(atlasWindow(graph, c, 2).edges.length, 1);
  for (const width of [260, 720]) {
    const layout = layoutNetwork(graph, width, 360);
    assert.deepEqual(layout, layoutNetwork(graph, width, 360));
    for (const { x, y } of layout.values()) assert.ok(x > 0 && x < width && y > 0 && y < 360);
  }
});

function fixture() {
  const memory = createMemory(Date.now(), "Demo");
  const arenas = [{ arena_key: "public", clearance: "Public" }, { arena_key: "private", clearance: "PrincipalPrivate" }];
  const request = createMemoryMock(memory, arenas, (from, to) => from === "Public" || to === "PrincipalPrivate");
  const send = (action, args) => request({ json: (data, status = 200) => ({ status, data }) }, "/api/v1/memory/" + action, args);
  const graph = (args = {}) => send("graph", { arena_key: "public", ...args });
  return { graph, send };
}

test("memory mock enforces native arena, stable cursors, and single-filter neighborhoods", async () => {
  const { graph } = fixture();
  const page = (await graph({ limit: 1 })).data;
  const next = (await graph({ limit: 1, cursor: page.next_cursor })).data;
  assert.equal(next.next_cursor, null);
  assert.notEqual(next.episodes[0].episode_id, page.episodes[0].episode_id);
  const privateId = (await graph({ arena_key: "private" })).data.episodes[0].episode_id;
  assert.equal((await graph({ episode_id: privateId })).status, 404);
  assert.equal((await graph({ arena_key: "private", episode_id: page.episodes[0].episode_id })).status, 404);
  assert.equal((await graph({ episode_id: privateId, entity_id: "demo-contact-a" })).status, 422);
  assert.equal((await graph({ cursor: "invalid" })).status, 422);
  const neighbor = (await graph({ entity_id: page.entities[0].entity_id })).data;
  assert.deepEqual(neighbor.episodes, page.episodes);
});

test("manual revisions require a reason, reject stale writes and preserve the previous record", async () => {
  const { graph, send } = fixture();
  const draft = { arena_key: "private", content: "计划一", disclosure: "sealed", entity_ids: ["demo-contact-a"] };
  const original = (await send("episodes", draft)).data.episode_id;
  const revise = fields => send("episodes/" + original + "/revisions", { ...draft, content: "计划二", ...fields });
  assert.equal((await revise({})).status, 422);
  assert.equal((await revise({ reason: "上".repeat(342) })).status, 422);
  assert.equal((await revise({ reason: "更改", arena_key: "public" })).status, 404);
  assert.equal((await revise({ reason: "更改", entity_ids: ["missing"] })).status, 422);
  const revised = (await revise({ reason: "日程调整" })).data.episode_id;
  assert.equal((await revise({ reason: "重复" })).status, 409);
  const history = { arena_key: "private", episode_id: revised };
  assert.equal((await graph(history)).data.episodes.some(row => row.episode_id === original), false);
  const page = (await graph({ ...history, include_invalidated: true })).data;
  assert.equal(page.episodes[0].previous_id, original);
  assert.equal(page.episodes[0].reason, "日程调整");
  const old = page.episodes.find(row => row.episode_id === original);
  assert.equal(old.content, draft.content);
  assert.ok(old.valid_until_unix_ms);
  assert.ok(page.edges.some(edge => edge.source === original && edge.target === revised && edge.kind === "revision"));
});

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { createApp, readAddress } from "../server/runtime.mjs";
import {
  disclosureNames, disclosureReceipt, disclosureSourceNames, disclosureSources, disclosureTiers, memoryOverview, memoryRecall,
  memoryReleases, principalSchema, recallReleases, releaseNames,
} from "../src/contracts.ts";

// MC-1 memory continuity and tiered disclosure: contracts, Mock behavior and gateway routes.
const host = "http://127.0.0.1:8788";
const path = "/api/v1";
const operator = { Authorization: "Bearer pcs-demo" };
const privateLabel = { integrity: "PrincipalVerified", confidentiality: "PrincipalPrivate" };
const episodes = {
  seed: "019b6000-2000-7000-8000-000000000001",
  sealed: "019b6000-2000-7000-8000-000000000003",
  lobby: "019b6000-2000-7000-8000-000000000004",
  discretionary: "019b6000-2000-7000-8000-000000000005",
  shareable: "019b6000-2000-7000-8000-000000000006",
};
const mockApp = () => createApp({ port: 8788, upstream: new URL(host), mode: "mock", dist: "." });
function control(app, route, method = "GET", body, headers = operator) {
  return app.request(host + path + route, {
    method,
    headers: { Host: new URL(host).host, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("recall hits parse the MC-1 disclosure fields and older hits keep their projection", () => {
  const pointer = { episode_id: episodes.sealed, content: "", label: { integrity: "PrincipalVerified", confidentiality: { ArenaScoped: "group" } },
    arena_key: "private", disclosure: "sealed", disclosure_decided_by: "default", release: "pointer", released_from: "PrincipalPrivate", entity_ids: [] };
  const seed = { episode_id: episodes.seed, content: "例", arena_key: null, disclosure: "shareable", disclosure_decided_by: "seed",
    release: "native", released_from: null };
  const parsed = memoryRecall.parse({ arena_key: "group", clearance: { ArenaScoped: "group" }, query: "联调", hits: [pointer, seed], entities: [] });
  assert.deepEqual(parsed.hits, [pointer, seed]);

  const legacy = { arena_key: "public", clearance: "Public", query: "例", hits: [{ episode_id: "old", content: "旧", linked_entities: ["reference"] }], entities: [] };
  assert.deepEqual(memoryRecall.parse(legacy), legacy);

  // A value this WebUI does not know hides that badge instead of failing the whole recall.
  const future = memoryRecall.parse({ ...legacy, hits: [{ episode_id: "new", disclosure: "embargoed", release: "summary", disclosure_decided_by: 3, released_from: 7 }] });
  assert.equal(future.hits[0].episode_id, "new");
  for (const key of ["disclosure", "release", "disclosure_decided_by", "released_from"]) assert.equal(future.hits[0][key], undefined, key);
});

test("overview counts, disclosure receipts and release rows follow the control API", () => {
  const overview = (stats) => memoryOverview.parse({ arenas: [], entities: [], stats }).stats;
  const counts = { shareable: 3, discretionary: 1, sealed: 1 };
  assert.deepEqual(overview({ valid_episodes: 5, disclosure_counts: counts }).disclosure_counts, counts);
  assert.equal(Object.hasOwn(overview({ valid_episodes: 5 }), "disclosure_counts"), false);
  assert.equal(overview({ valid_episodes: 5, disclosure_counts: { shareable: -1 } }).disclosure_counts, undefined);

  const receipt = { episode_id: episodes.sealed, tier: "discretionary", decided_by: "principal", updated_unix_ms: 1730000000000 };
  assert.deepEqual(disclosureReceipt.parse(receipt), receipt);
  for (const invalid of [{ ...receipt, decided_by: "judge" }, { ...receipt, tier: "public" }, { ...receipt, episode_id: "ep-01" }, { ...receipt, updated_unix_ms: -1 }]) {
    assert.equal(disclosureReceipt.safeParse(invalid).success, false, JSON.stringify(invalid));
  }

  const row = { release_id: 3, episode_id: episodes.sealed, viewer_arena_key: "group", release: "pointer",
    released_unix_ms: 1730000000000, content_preview: "约定", label: privateLabel };
  assert.deepEqual(memoryReleases.parse({ releases: [row] }).releases, [row]);
  assert.deepEqual(memoryReleases.parse({ releases: [] }).releases, []);
  // A native recall never crosses scopes, so it cannot appear in the release log.
  assert.equal(memoryReleases.safeParse({ releases: [{ ...row, release: "native" }] }).success, false);
  const { label: _label, ...unlabeled } = row;
  assert.equal(memoryReleases.safeParse({ releases: [unlabeled] }).success, false);
});

test("disclosure, decider and release names cover every value with the specified wording", () => {
  assert.deepEqual(disclosureTiers.map((tier) => disclosureNames[tier]), ["可公开", "酌情", "仅原场合"]);
  assert.deepEqual(disclosureSources.map((source) => disclosureSourceNames[source]), ["判别", "默认", "委托人", "种子"]);
  assert.deepEqual(recallReleases.map((release) => releaseNames[release]), ["原生", "可公开放行", "酌情放行", "仅存在"]);
});

test("state marks the internal turn only and exposes the private-only DMN prior", async () => {
  const state = principalSchema.parse(await (await control(mockApp(), "/state")).json());
  assert.equal(state.runtime.dynamics_prior?.dmn_private_only, true);
  const turns = state.contexts.flatMap((arena) => (arena.recent_turns ?? []).map((turn) => [arena.arena_key, turn]));
  const internal = turns.filter(([, turn]) => turn.internal === true);
  assert.equal(internal.length, 1);
  assert.equal(internal[0][0], "private");
  assert.match(internal[0][1].content, /^静下来核对/);
  // `internal` is omitted when false, as on the backend.
  assert(turns.filter(([, turn]) => turn !== internal[0][1]).every(([, turn]) => !Object.hasOwn(turn, "internal")));
  const sequence = state.contexts.find((arena) => arena.arena_key === "private").recent_turns.map((turn) => turn.arena_seq);
  assert.deepEqual(sequence, [6, 7]);
});

test("mock agent view applies the release ladder without writing statistics or release records", async () => {
  const app = mockApp();
  const recall = async (body) => {
    const response = await control(app, "/memory/recall", "POST", body);
    assert.equal(response.status, 200);
    return memoryRecall.parse(await response.json());
  };
  const releases = async () => (await (await control(app, "/memory/releases")).json()).releases;
  const logged = await releases();

  const strict = await recall({ arena_key: "public", query: "离线" });
  assert.equal(strict.hits.length, 2);
  assert(strict.hits.every((hit) => hit.release === "native" && hit.released_from === null));
  assert.deepEqual((await recall({ arena_key: "group", query: "联调" })).hits, []);

  const peer = await recall({ arena_key: "group", query: "联调", as_agent: true, viewer_integrity: "TrustedPeer" });
  assert.deepEqual(peer.hits.map((hit) => [hit.episode_id, hit.release]), [[episodes.discretionary, "discretionary"], [episodes.sealed, "pointer"]]);
  const [released, pointer] = peer.hits;
  assert.match(released.content, /联调/);
  assert.deepEqual(released.label, { integrity: "PrincipalVerified", confidentiality: { ArenaScoped: "group" } });
  assert.equal(released.released_from, "PrincipalPrivate");
  assert.equal(released.ppr_score, 0);
  assert.equal(pointer.content, "");
  assert.equal(pointer.disclosure, "sealed");
  assert.equal(pointer.released_from, "PrincipalPrivate");
  assert.deepEqual(pointer.label.confidentiality, { ArenaScoped: "group" });
  assert.deepEqual(pointer.entity_ids, ["demo-contact-a"]);
  assert.equal(pointer.attachments, undefined);

  assert.deepEqual((await recall({ arena_key: "group", query: "联调", as_agent: true, viewer_integrity: "UntrustedExternal" })).hits, []);
  // A public arena never receives discretionary content; both related records reduce to pointers.
  const lobby = await recall({ arena_key: "public", query: "联调", as_agent: true });
  assert.deepEqual(lobby.hits.map((hit) => [hit.episode_id, hit.release, hit.content]),
    [[episodes.sealed, "pointer", ""], [episodes.discretionary, "pointer", ""]]);
  const shared = await recall({ arena_key: "public", query: "测量图表", as_agent: true, viewer_integrity: "UntrustedExternal" });
  assert.deepEqual(shared.hits.map((hit) => [hit.episode_id, hit.release]), [[episodes.lobby, "native"], [episodes.shareable, "shareable"]]);
  assert.equal(shared.hits[1].confidentiality, "Public");
  assert.deepEqual(shared.hits[1].released_from, { ArenaScoped: "group" });

  for (const invalid of [{ as_agent: "yes" }, { as_agent: true, viewer_integrity: "Operator" }]) {
    assert.equal((await control(app, "/memory/recall", "POST", { arena_key: "group", query: "联调", ...invalid })).status, 422);
  }
  assert.deepEqual(await releases(), logged);
  assert.equal((await recall({ arena_key: "private", query: "最后一次联调" })).hits.find((hit) => hit.episode_id === episodes.sealed).access_count, 1);
});

test("mock disclosure updates validate first and persist into recall, agent view and overview counts", async () => {
  const app = mockApp();
  const route = "/memory/episodes/" + episodes.sealed + "/disclosure";
  const counts = async () => memoryOverview.parse(await (await control(app, "/memory/overview")).json()).stats.disclosure_counts;
  assert.deepEqual(await counts(), { shareable: 3, discretionary: 1, sealed: 1 });
  assert.equal((await control(app, route, "PUT", { tier: "discretionary" }, {})).status, 401);
  for (const body of [{}, { tier: "public" }, { tier: "sealed", reason: "补充" }, ["sealed"], null]) {
    const rejected = await control(app, route, "PUT", body);
    assert.equal(rejected.status, 422, JSON.stringify(body));
    assert(Array.isArray((await rejected.json()).errors));
  }
  const missing = await control(app, "/memory/episodes/019b6000-2000-7000-8000-000000000099/disclosure", "PUT", { tier: "sealed" });
  assert.equal(missing.status, 404);
  assert(Array.isArray((await missing.json()).errors));
  assert.deepEqual(await counts(), { shareable: 3, discretionary: 1, sealed: 1 });

  // Episode UUIDs are matched case-insensitively and echoed in canonical lowercase.
  const saved = await control(app, "/memory/episodes/" + episodes.sealed.toUpperCase() + "/disclosure", "PUT", { tier: "discretionary" });
  assert.equal(saved.status, 200);
  const receipt = disclosureReceipt.parse(await saved.json());
  assert.equal(receipt.episode_id, episodes.sealed);
  assert.equal(receipt.tier, "discretionary");
  assert.deepEqual(await counts(), { shareable: 3, discretionary: 2, sealed: 0 });
  const recall = async (body) => memoryRecall.parse(await (await control(app, "/memory/recall", "POST", body)).json());
  const native = (await recall({ arena_key: "private", query: "最后一次联调" })).hits.find((hit) => hit.episode_id === episodes.sealed);
  assert.deepEqual([native.disclosure, native.disclosure_decided_by], ["discretionary", "principal"]);
  const peer = await recall({ arena_key: "group", query: "联调", as_agent: true });
  assert.deepEqual(peer.hits.map((hit) => hit.release), ["discretionary", "discretionary"]);
  assert(peer.hits.every((hit) => hit.content.includes("联调")));
});

test("mock release log is principal only, newest first and limited", async () => {
  const app = mockApp();
  assert.equal((await control(app, "/memory/releases", "GET", undefined, {})).status, 401);
  const list = memoryReleases.parse(await (await control(app, "/memory/releases")).json()).releases;
  assert.deepEqual(list.map((row) => [row.release_id, row.release, row.viewer_arena_key]),
    [[3, "pointer", "group"], [2, "discretionary", "group"], [1, "shareable", "public"]]);
  assert(list.every((row, index) => index === 0 || list[index - 1].released_unix_ms >= row.released_unix_ms));
  assert.deepEqual(list[0].label, privateLabel);
  assert(list.every((row) => row.content_preview.length > 0 && Array.from(row.content_preview).length <= 120));
  const limited = memoryReleases.parse(await (await control(app, "/memory/releases?limit=1")).json()).releases;
  assert.deepEqual(limited.map((row) => row.release_id), [3]);
  assert.equal((await control(app, "/memory/releases?limit=0")).status, 422);
  assert.equal((await control(app, "/memory/releases?debug=1")).status, 404);
});

test("gateway forwards only the canonical disclosure PUT and the release GET with a validated limit", async (t) => {
  const forwarded = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    forwarded.push({ method: req.method, path: req.url, body: text ? JSON.parse(text) : undefined, auth: req.headers.authorization, origin: req.headers.origin });
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"checked":true}');
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const address = readAddress("http://127.0.0.1:" + upstream.address().port);
  const app = createApp({ port: 8788, upstream: address, mode: "live", dist: "." });
  const disclosure = "/memory/episodes/" + episodes.sealed + "/disclosure";
  const accepted = [
    [disclosure, "PUT", { tier: "shareable" }],
    ["/memory/releases?limit=20", "GET", undefined],
    ["/memory/releases", "GET", undefined],
  ];
  for (const [route, method, body] of accepted) {
    const response = await control(app, route, method, body, { ...operator, Origin: host });
    assert.equal(response.status, 200, method + " " + route);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.deepEqual(forwarded, accepted.map(([route, method, body]) =>
    ({ method, path: path + route, body, auth: operator.Authorization, origin: address.origin })));

  for (const [route, method] of [
    [disclosure, "POST"],
    [disclosure + "/extra", "PUT"],
    ["/memory/episodes/ep-01/disclosure", "PUT"],
    [disclosure.replace("019b6000", "%3019b6000"), "PUT"],
    ["/memory/releases?limit=abc", "GET"],
    ["/memory/releases?limit=1000", "GET"],
    ["/memory/releases?limit=5&debug=1", "GET"],
    ["/memory/releases?token=secret", "GET"],
    ["/memory/releases/extra", "GET"],
    ["/memory/releases", "POST"],
  ]) {
    assert.equal((await control(app, route, method, method === "GET" ? undefined : {})).status, 404, method + " " + route);
  }
  // The Node adapter may normalize the URL before Hono routes it. Check the original target as well.
  const normalized = new Request(host + path + disclosure, { method: "PUT", headers: { Host: new URL(host).host, "Content-Type": "application/json" }, body: "{}" });
  assert.equal((await app.fetch(normalized, { incoming: { url: path + "/memory/episodes/x/../" + episodes.sealed + "/disclosure" } })).status, 404);
  assert.equal((await control(app, disclosure, "PUT", { tier: "sealed" }, { ...operator, Origin: "http://127.0.0.1:4173" })).status, 403);
  assert.equal((await control(app, "/memory/releases", "GET", undefined, { ...operator, Host: "example.test:8788" })).status, 403);
  assert.equal((await control(app, disclosure, "PUT", '{"tier":"sealed"}', { ...operator, "Content-Type": "text/plain" })).status, 415);
  assert.equal((await control(app, disclosure, "PUT", { tier: "x".repeat(128 * 1024) })).status, 413);
  assert.equal(forwarded.length, accepted.length);
});

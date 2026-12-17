import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readSse } from "../src/sse.ts";
import { createApp, readAddress, readPort } from "../server/runtime.mjs";
import { ApiError, extractErrorMessage, memoryOverview, memoryRecall, principalSchema, speechSegment } from "../src/contracts.ts";

const host = "http://127.0.0.1:8788";
const path = "/api/v1";
const call = (app, url, options = {}) => app.request(url, { ...options, headers: { Host: new URL(host).host, ...options.headers } });

test("Mock preserves the anonymous and operator projections and controls", async () => {
  const app = createApp({ port: 8788, upstream: new URL(host), mode: "mock", dist: "." });
  const anon = await call(app, host + path + "/state");
  assert.deepEqual(await anon.json(), { schema_version: "0.4", public_turns: 36 });

  const auth = { Authorization: "Bearer pcs-demo" };
  const post = (route, body, headers = auth) => call(app, host + path + route, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const rejected = await post("/control/reload", {}, {});
  assert.equal(rejected.status, 401);
  const config = await post("/control/reload", {});
  assert.deepEqual(await config.json(), { version: 8 });

  const injected = await post("/control/percept", { arena_key: "public", content: "示例" });
  assert.equal(injected.status, 202);
  assert.deepEqual(await injected.json(), { arena_seq: 43 });
  const state = await (await call(app, host + path + "/state", { headers: auth })).json();
  assert(state.mind.root_drives.energy > 0.7);
  assert.equal(state.runtime.persona, "demo-persona");
  assert.equal(state.contexts[0].recent_turns.at(-1).content, "示例");
  assert.equal(state.contexts[0].recent_turns.at(-1).sender_anchor, "control:principal");
  assert.equal(state.contexts[0].recent_turns.at(-1).label.integrity, "PrincipalVerified");

  const removed = await post("/control/tasks/" + state.running_tasks[1].task_id + "/cancel", {});
  assert.equal(removed.status, 204);
  const interrupted = await post("/control/interrupt", { arena_key: "public", track_id: "speech" });
  assert.equal(interrupted.status, 204);
  const current = await (await call(app, host + path + "/state", { headers: auth })).json();
  assert.equal(current.running_tasks.length, 0);
});

test("Live gateway validates same origin, preserves HTTP status and streams SSE", async (t) => {
  const requests = [];
  const upstream = createServer((req, res) => {
    requests.push({ path: req.url, origin: req.headers.origin, auth: req.headers.authorization });
    if (req.url.endsWith("/events/stream")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("event: lagged\ndata: {\"skipped\":2}\n\n");
    } else {
      req.resume();
      res.writeHead(req.headers.authorization ? 204 : 401).end();
    }
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });

  const address = readAddress("http://127.0.0.1:" + upstream.address().port);
  const app = createApp({ port: 8788, upstream: address, mode: "live", dist: "." });
  const reload = path + "/control/reload";
  const post = (extraHeaders) => call(app, host + reload, {
    method: "POST", body: "{}",
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
  const forbidden = await post({ Origin: "http://127.0.0.1:9898", Authorization: "Bearer test" });
  assert.equal(forbidden.status, 403);
  const unknown = await call(app, host + path + "/memory");
  assert.equal(unknown.status, 404);
  assert.equal(requests.length, 0);

  const unauthorized = await post({ Origin: host });
  assert.equal(unauthorized.status, 401);
  assert.equal(requests[0].auth, undefined);
  assert.equal(requests[0].origin, address.origin);
  await unauthorized.text();
  const authorized = await post({ Origin: host, Authorization: "Bearer test" });
  assert.equal(authorized.status, 204);
  assert.equal(requests[1].auth, "Bearer test");

  const eventStream = await call(app, host + path + "/events/stream", { headers: { Authorization: "Bearer test" } });
  assert.equal(requests[2].auth, "Bearer test");
  assert.equal(eventStream.headers.get("content-type"), "text/event-stream");
  assert.equal(eventStream.headers.get("cache-control"), "no-store, no-transform");
  const reader = eventStream.body.getReader();
  try {
    const { value } = await reader.read();
    assert.match(new TextDecoder().decode(value), /event: lagged/);
  } finally {
    await reader.cancel();
  }
});

test("Upstream and port must be explicit loopback addresses", () => {
  assert.equal(readAddress("http://[::1]:8787").hostname, "[::1]");
  for (const value of ["http://localhost:8787", "https://127.0.0.1", "http://127.0.0.1/a", "http://127.0.0.1/?any"]) {
    assert.throws(() => readAddress(value));
  }
  assert.equal(readPort("8788"), 8788);
  assert.throws(() => readPort("65536"));
});

test("configuration validates exactly one input and commits with the expected version", async () => {
  const app = createApp({ port: 8788, upstream: new URL(host), mode: "mock", dist: "." });
  const auth = { Authorization: "Bearer pcs-demo" };
  const request = (route, method = "GET", body, authHeaders = auth) => call(app, host + path + route, {
    method, headers: { ...authHeaders, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
  });
  assert.equal((await request("/config/bundle", "GET", undefined, {})).status, 401);
  const bundle = await (await request("/config/bundle")).json();
  const fixture = JSON.parse(readFileSync(new URL("../server/preset-catalog.json", import.meta.url), "utf8"));
  assert.deepEqual(bundle.presets, fixture);
  assert.equal(bundle.presets.length, 20);
  assert.deepEqual(bundle.locked_fields, ["sqlite_path", "control_plane.bind_addr", "control_plane.auth_token_env", "memory_embedder.dimension"]);
  assert.deepEqual(bundle.model_schema.kinds.map((row) => row.kind), ["chat", "embedding", "judge"]);
  assert.deepEqual(bundle.model_schema.roles.find((row) => row.role === "attention_judge").accepts, ["judge", "chat"]);
  assert.equal(bundle.model_schema.embedding_dimension, 1536);
  assert(bundle.parsed.models.models.every((model) => ["chat", "embedding", "judge"].includes(model.kind) && model.effective_kind === model.kind));
  const structured = { ...bundle.parsed.persona, display_name: "Test Identity" };
  const valid = await (await request("/config/validate", "POST", { target: "persona", structured })).json();
  assert.equal(valid.valid, true);
  assert.match(valid.diff_toml, /Test Identity/);
  assert.equal((await (await request("/config/bundle")).json()).version, bundle.version);
  const both = await request("/config/persona", "PUT", { expected_version: bundle.version, structured, toml: bundle.files.persona });
  assert.equal(both.status, 422);
  assert((await both.json()).errors.length);
  const good = await request("/config/persona", "PUT", { expected_version: bundle.version, structured });
  assert.deepEqual(await good.json(), { version: bundle.version + 1, applied: true });
  assert.equal((await request("/config/persona", "PUT", { expected_version: bundle.version, structured })).status, 409);
  const locked = await request("/config/runtime", "PUT", { expected_version: bundle.version + 1,
    structured: { ...bundle.parsed.runtime, sqlite_path: "replacement.sqlite3" } });
  assert.equal(locked.status, 422);
  assert.equal((await request("/config/unknown", "PUT", {})).status, 404);
  assert.equal((await request("/memory/overview", "GET", undefined, {})).status, 401);

  const mem = async (arena_key, query, include_invalidated = false) =>
    request("/memory/recall", "POST", { arena_key, query, limit: 12, include_invalidated });
  assert.equal((await mem("nonexistent", "记录")).status, 404);
  assert.equal((await (await mem("public", "最后一次联调")).json()).hits.length, 0);
  const archived = await (await mem("group", "旧测量结果", true)).json();
  assert(archived.hits[0].invalidated_at);
  assert.deepEqual(archived.hits[0].linked_entities, ["demo-contact-b"]);
  assert(archived.entities.every((entity) => Array.isArray(entity.scoped_facets)));
});

test("Fetch SSE parser handles split UTF-8, CRLF, comments, multiline data, and retry", async () => {
  const seen = [], retry = [];
  const wire = new TextEncoder().encode(": keep-alive\r\nretry: 1800\r\nevent: telemetry\r\ndata: 示例\r\ndata: second\r\n\r\n");
  const stream = new ReadableStream({
    start(controller) { for (const value of wire) controller.enqueue(Uint8Array.of(value)); controller.close(); },
  });
  await readSse(stream, (name, data) => seen.push([name, data]), (ms) => retry.push(ms));
  assert.deepEqual(seen, [["telemetry", "示例\nsecond"]]);
  assert.deepEqual(retry, [1800]);
});

test("gateway forwards the exact PUT body and rejects other paths or origins", async (t) => {
  const requests = [];
  const upstream = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk.toString();
    requests.push({ method: req.method, path: req.url, auth: req.headers.authorization, origin: req.headers.origin, body: JSON.parse(body) });
    res.writeHead(409, { "Content-Type": "application/json" }).end('{"errors":["configuration version conflict"]}');
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const address = readAddress("http://127.0.0.1:" + upstream.address().port);
  const app = createApp({ port: 8788, upstream: address, mode: "live", dist: "." });
  const body = { expected_version: 9, toml: 'display_name = "Demo"' };
  const send = (target, origin = host) => call(app, host + path + "/config/" + target, {
    method: "PUT", headers: { Authorization: "Bearer test", Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal((await send("persona", "http://127.0.0.1:8911")).status, 403);
  assert.equal((await send("other")).status, 404);
  const result = await send("persona");
  assert.equal(result.status, 409);
  assert.deepEqual(await result.json(), { errors: ["configuration version conflict"] });
  assert.deepEqual(requests, [{ method: "PUT", path: "/api/v1/config/persona", auth: "Bearer test", origin: address.origin, body }]);
});

test("mock provider probes and edits preserve the API key mask without exposing the key", async () => {
  const app = createApp({ port: 8788, upstream: new URL(host), mode: "mock", dist: "." });
  const auth = { Authorization: "Bearer pcs-demo" };
  const request = (route, method = "GET", body, headers = auth) => call(app, host + path + route, {
    method, headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const bundle = await (await request("/config/bundle")).json();
  const raw = "mock-only-provider-fixture";
  const spec = { ...bundle.parsed.models.providers[2], api_key_env: "", api_key: raw };
  const structured = { ...bundle.parsed.models, providers: bundle.parsed.models.providers.map((row) => row.id === spec.id ? spec : row) };
  const probeBody = { provider_id: spec.id, structured: spec };
  assert.equal((await request("/config/providers/test", "POST", probeBody, {})).status, 401);
  const probe = await (await request("/config/providers/test", "POST", probeBody)).json();
  assert.equal(probe.ok, true);
  assert.equal(probe.mode, "mock");
  assert.equal(typeof probe.latency_ms, "number");
  assert.equal(typeof probe.message, "string");
  const mismatch = await request("/config/providers/test", "POST", { ...probeBody, provider_id: "mismatch" });
  assert.equal(mismatch.status, 422);
  assert.deepEqual(Object.keys(await mismatch.json()).sort(), ["latency_ms", "message", "mode", "ok"]);
  assert.equal((await (await request("/config/bundle")).json()).version, bundle.version);
  const validation = await (await request("/config/validate", "POST", { target: "models", structured })).json();
  assert.equal(validation.valid, true);
  assert.equal(JSON.stringify(validation).includes(raw), false);
  const save = await request("/config/models", "PUT", { expected_version: bundle.version, structured });
  assert.equal(save.status, 200);
  const readback = await (await request("/config/bundle")).text();
  assert.equal(readback.includes(raw), false);
  const saved = JSON.parse(readback);
  assert.equal(saved.parsed.models.providers[2].api_key, "[redacted]");
  assert.match(saved.files.models, /\[redacted\]/);
  assert.equal(saved.credential_status[spec.id].auth_source, "inline");
  assert.equal((await request("/config/models", "PUT", { expected_version: saved.version, toml: saved.files.models })).status, 200);
  const retained = await (await request("/config/providers/test", "POST", { provider_id: spec.id })).json();
  assert.equal(retained.ok, true);
  const state = await (await request("/state")).text();
  assert.equal(state.includes(raw), false);
  assert.equal(JSON.parse(state).model_routing.providers.find((row) => row.id === spec.id).credential_ready, true);
});

test("gateway enforces the same 128 KiB limit and security policy for config API requests", async () => {
  const app = createApp({ port: 8788, upstream: new URL(host), mode: "mock", dist: "." });
  const route = host + path + "/config/validate";
  const headers = { Authorization: "Bearer pcs-demo", "Content-Type": "application/json" };
  const request = (body, override = {}) => call(app, route, { method: "POST", body, headers: { ...headers, ...override } });
  assert.equal((await request("{}", { Host: "example.test:8788" })).status, 403);
  assert.equal((await request("{}", { Origin: "http://127.0.0.1:1717" })).status, 403);
  assert.equal((await request(JSON.stringify({ target: "persona", toml: "x".repeat(128 * 1024) }))).status, 413);
  const response = await request(JSON.stringify({ target: "persona", structured: {} }), { Origin: host });
  assert.equal(response.status, 200);
  const csp = response.headers.get("content-security-policy");
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /style-src 'self' 'unsafe-inline'/);
  assert.match(csp, /connect-src 'self'/);
  assert.doesNotMatch(csp, /https?:|cdn/);
});

test("mock usage counts a published trace once and hides summaries from anonymous state", async () => {
  const app = createApp({ port: 8788, upstream: new URL(host), mode: "mock", dist: "." });
  const headers = { Authorization: "Bearer pcs-demo" };
  const state = (authorized) => call(app, host + path + "/state", { headers: authorized ? headers : {} }).then((response) => response.json());
  const before = (await state(true)).usage_summary;
  assert.equal(before.total_tokens, before.trusted_tokens + before.external_tokens);
  assert.equal(before.total_tokens, Object.values(before.by_role).reduce((sum, row) => sum + row.tokens, 0));
  assert.equal(before.total_tokens, Object.values(before.by_model).reduce((sum, row) => sum + row.tokens, 0));
  assert.equal((await state(false)).usage_summary, undefined);
  const post = await call(app, host + path + "/control/percept", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ arena_key: "public", content: "计量测试" }),
  });
  assert.equal(post.status, 202);
  const updated = (await state(true)).usage_summary;
  assert.equal(updated.total_calls, before.total_calls + 1);
  assert(updated.total_tokens > before.total_tokens);
});

const operator = { Authorization: "Bearer pcs-demo" };
const mockApp = () => createApp({ port: 8788, upstream: new URL(host), mode: "mock", dist: "." });
function control(app, route, method = "GET", body, headers = operator) {
  return call(app, host + path + route, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("gateway proxies only canonical episode UUIDs and safe entity IDs with the exact method and body", async (t) => {
  const forwarded = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    forwarded.push({ path: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks).toString()),
      auth: req.headers.authorization, origin: req.headers.origin });
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"checked":true}');
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const address = readAddress("http://127.0.0.1:" + upstream.address().port);
  const app = createApp({ port: 8788, upstream: address, mode: "live", dist: "." });
  const episode = "/memory/episodes/019b6000-2000-7000-8000-000000000001/invalidate";
  const entity = "/memory/entities/demo-contact_a.v1";
  const accepted = [
    [episode, "POST", { reason: "更新了这条情景" }],
    [entity, "PUT", { canonical_name: "示例联系人" }],
  ];
  for (const [route, method, body] of accepted) {
    assert.deepEqual(await (await control(app, route, method, body, { ...operator, Origin: host })).json(), { checked: true });
  }
  assert.deepEqual(forwarded, accepted.map(([route, method, body]) =>
    ({ path: path + route, method, body, auth: operator.Authorization, origin: address.origin })));

  for (const [route, method] of [
    [episode, "PUT"],
    [episode + "/extra", "POST"],
    [episode.replace("019b6000", "019g6000"), "POST"],
    [episode.replace("019b6000", "%3019b6000"), "POST"],
    ["/memory/episodes/ep-01/invalidate", "POST"],
    ["/memory/entities/", "PUT"],
    ["/memory/entities/x/y", "PUT"],
    ["/memory/entities/x%2Fy", "PUT"],
    ["/memory/entities/x%5cy", "PUT"],
    ["/memory/entities/x..y", "PUT"],
    ["/memory/entities/x%2e%2ey", "PUT"],
    ["/memory/entities/%64emo-contact", "PUT"],
    ["/memory/entities/demo@contact", "PUT"],
    [entity, "POST"],
  ]) {
    assert.equal((await control(app, route, method, {})).status, 404, method + " " + route);
  }
  // The Node adapter may normalize the URL before Hono routes it. Check the original target as well.
  const canonical = new Request(host + path + entity, { method: "PUT", headers: { Host: new URL(host).host, "Content-Type": "application/json" }, body: "{}" });
  assert.equal((await app.fetch(canonical, { incoming: { url: path + "/memory/entities/x/../demo-contact_a.v1" } })).status, 404);
  assert.equal((await control(app, entity, "PUT", {}, { Host: "example.test:8788" })).status, 403);
  assert.equal((await control(app, episode, "POST", {}, { Origin: "http://127.0.0.1:4173" })).status, 403);
  assert.equal((await control(app, entity, "PUT", {}, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await control(app, episode, "POST", { reason: "x".repeat(128 * 1024) })).status, 413);
  assert.equal((await control(app, entity, "PUT", { public_profile: "x".repeat(128 * 1024) })).status, 413);
  assert.equal(forwarded.length, 2);
});

test("mock recall reads graph scores and applies idempotent episode correction to both memory views", async () => {
  const app = mockApp();
  const overview = async () => memoryOverview.parse(await (await control(app, "/memory/overview")).json());
  const recall = async (query, arena_key = "public", include_invalidated = false) => memoryRecall.parse(
    await (await control(app, "/memory/recall", "POST", { arena_key, query, include_invalidated })).json());
  const before = await overview();
  assert.equal(before.stats.offline_database, true);
  assert.equal(before.stats.embedding_dim, 1536);
  const { hits, activated_entities } = await recall("运行笔记");
  assert.equal(hits.length, 1);
  const [hit] = hits;
  assert(hit.ppr_score > 0);
  assert(hit.valid_from_unix_ms > 0);
  assert.equal(hit.valid_until_unix_ms, null);
  assert.equal(hit.source_type, "seed_lore");
  assert.equal(hit.access_count, 4);
  assert.deepEqual(hit.entity_ids, ["demo-contact-a"]);
  assert.equal(activated_entities[0].entity_id, "demo-contact-a");
  assert(activated_entities[0].ppr_score > 0);
  assert.equal((await recall("最后一次联调")).hits.length, 0);
  assert.equal((await recall("最后一次联调", "private")).hits.some((row) => row.confidentiality === "PrincipalPrivate"), true);
  assert.equal((await recall("离线")).activated_entities.length, 2);
  assert.equal((await recall("运行笔记")).hits[0].access_count, hit.access_count);

  const route = "/memory/episodes/" + hit.episode_id + "/invalidate";
  assert.equal((await control(app, route, "POST", {}, {})).status, 401);
  assert.equal((await control(app, "/memory/episodes/019b6000-2000-7000-8000-000000000099/invalidate", "POST", {})).status, 404);
  const response = await control(app, route, "POST", {});
  assert.equal(response.status, 200);
  const receipt = await response.json();
  assert.equal(receipt.episode_id, hit.episode_id);
  assert.equal(receipt.invalidated, true);
  assert(receipt.valid_until_unix_ms > hit.valid_from_unix_ms);
  assert.deepEqual(await (await control(app, route, "POST", {})).json(), receipt);
  const after = await overview();
  assert.equal(after.stats.valid_episodes, before.stats.valid_episodes - 1);
  assert.equal(after.stats.invalidated_episodes, before.stats.invalidated_episodes + 1);
  assert.deepEqual((await recall("运行笔记")).hits, []);
  const historical = await recall("运行笔记", "public", true);
  assert.equal(historical.hits[0].valid_until_unix_ms, receipt.valid_until_unix_ms);
  assert.equal(historical.hits[0].ppr_score, 0);
  assert.deepEqual(historical.activated_entities, []);
});

test("mock entity correction validates endpoints, ratings and unique anchors before changing recall and overview", async () => {
  const app = mockApp();
  const route = "/memory/entities/demo-contact-a";
  const overview = async () => (await control(app, "/memory/overview")).json();
  const { entities: [original] } = await overview();
  const body = { canonical_name: "示例协作者", aliases: ["记录搭档"], hard_anchors: { demo: "demo:revised" },
    public_profile: "更新后的公开画像。", baseline_style: original.baseline_style,
    scoped_facets: original.scoped_facets.map(({ updated_unix_ms, ...facet }) => facet.confidentiality === "Public"
      ? { ...facet, trust: -0.2, warmth: 1, facet_summary: "新公开分片" } : facet) };
  assert.equal((await control(app, route, "PUT", body, {})).status, 401);
  assert.equal((await control(app, route, "PUT", { ...body, canonical_name: " " })).status, 422);
  assert.equal((await control(app, route, "PUT", { ...body, scoped_facets: [{ ...body.scoped_facets[0], warmth: 1.01 }] })).status, 422);
  assert.equal((await control(app, route, "PUT", { ...body, scoped_facets: [{ ...body.scoped_facets[0], trust: null }] })).status, 422);
  assert.equal((await control(app, route, "PUT", { ...body, hard_anchors: { demo: "demo:contact-b" } })).status, 409);
  assert.deepEqual((await overview()).entities[0], original);
  const edited = await control(app, route, "PUT", body);
  assert.equal(edited.status, 200);
  const updated = await edited.json();
  assert.deepEqual((await overview()).entities[0], updated);
  assert.deepEqual(updated.scoped_facets[1], original.scoped_facets[1]);
  assert.equal(updated.scoped_facets[0].facet_summary, "新公开分片");
  assert.deepEqual(updated.hard_anchors, body.hard_anchors);
  const recalled = memoryRecall.parse(await (await control(app, "/memory/recall", "POST", { arena_key: "public", query: "记录搭档" })).json());
  assert.equal(recalled.activated_entities[0].canonical_name, body.canonical_name);
  assert.equal(recalled.entities[0].trust, -0.2);
  assert.equal(recalled.entities[0].public_profile, body.public_profile);
  assert.deepEqual(recalled.entities[0].scoped_facets.map((facet) => facet.confidentiality), ["Public"]);
});

test("entity upsert validates before mutation and accepts negative and zero facet scores", async () => {
  const app = mockApp();
  const route = "/memory/entities/new-profile";
  const body = {canonical_name:"新实体", aliases:[], hard_anchors:{}, baseline_style:"直接",
    public_profile:"", scoped_facets:[{confidentiality:"Public",trust:-1,warmth:0,facet_summary:"初次见面"}]};
  for (const invalid of ["","bad%20id","bad%0Aid","bad%C2%85id"]) {
    assert.equal((await control(app,"/memory/entities/"+invalid,"PUT",body)).status,422);
  }
  assert.equal((await control(app,route,"PUT",{...body,hard_anchors:{cli:"local_principal"}})).status,409);
  assert.equal((await control(app,route,"PUT",{...body,scoped_facets:[...body.scoped_facets,...body.scoped_facets]})).status,422);
  const entities = async () => (await (await control(app,"/memory/overview")).json()).entities;
  assert.equal((await entities()).some(e => e.entity_id === "new-profile"),false);
  const result = await control(app,route,"PUT",body);
  assert.equal(result.status,200);
  assert.equal((await result.json()).trust,-1);
  assert.equal((await control(app,route,"PUT",{...body,baseline_style:"简短",scoped_facets:[]})).status,200);
  const matching = (await entities()).filter(e => e.entity_id === "new-profile");
  assert.equal(matching.length,1);
  assert.equal(matching[0].baseline_style,"简短");
  assert.equal(matching[0].warmth,null);
});

test("Rust error details retain paths and status while masking request credentials", () => {
  assert.equal(extractErrorMessage({error:"旧格式"}),"旧格式");
  assert.equal(extractErrorMessage({message:"详情"}),"详情");
  assert.equal(extractErrorMessage({errors:["", "无此实体"]}),"无此实体");
  assert.equal(extractErrorMessage({errors:[{path:"profiles.trust",message:"数值越界"}]}),"profiles.trust · 数值越界");
  assert.equal(extractErrorMessage({errors:[{}]}),undefined);
  const message = new ApiError(422,{errors:["无效 demo-private-key / Bearer secret-value"]},["demo-private-key"]).message;
  assert.equal(message,"无效 [redacted] / Bearer [redacted]（422）");
});

function watchTelemetry(response, t) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const controller = new AbortController();
  const frames = [];
  const reading = readSse(response.body.pipeThrough(new TransformStream(), { signal: controller.signal }),
    (kind, raw) => { if (kind === "telemetry") frames.push(JSON.parse(raw)); }, () => {}).catch((error) => {
    if (error !== controller.signal.reason) throw error;
  });
  t.after(async () => { controller.abort(); await reading; });
  return {
    frames,
    async find(predicate) {
      const deadline = Date.now() + 4000;
      for (;;) {
        const match = frames.find(predicate);
        if (match) return match;
        assert(Date.now() < deadline, "Expected telemetry frame did not arrive");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

test("anonymous silent percept discards its anchor and publishes Gear0 without starting a task", async t => {
  const app = mockApp();
  const stream = watchTelemetry(await control(app,"/events/stream","GET",undefined,{}),t);
  const state = async () => (await control(app,"/state")).json();
  const before = await state();
  const result = await control(app,"/control/percept","POST",{arena_key:"public",content:"[静默测试]",sender_anchor:"peer:ignored"}, {});
  assert.equal(result.status,202);
  const {arena_seq} = await result.json();
  const {AttentionAssessed: gate} = await stream.find(f => f.AttentionAssessed?.trigger_seq === arena_seq);
  assert.equal(gate.gear,"Gear0");
  assert.equal(gate.passed,false);
  const after = await state();
  assert.deepEqual(after.running_tasks,before.running_tasks);
  assert.equal(after.usage_summary.total_calls,before.usage_summary.total_calls);
  const turns = after.contexts.find(c => c.arena_key === "public").recent_turns.filter(t => t.arena_seq === arena_seq);
  assert.deepEqual(turns.map(t => [t.role,t.sender_anchor]),[["User",null]]);
});

test("mock percept gates identities and streams verified, scope-filtered segments before archiving the reply", async (t) => {
  const app = mockApp();
  const state = async () => principalSchema.parse(await (await control(app, "/state")).json());
  const send = (body, headers = operator) => control(app, "/control/percept", "POST", { content: "身份沙盒", ...body }, headers);
  assert.equal((await send({ arena_key: "public", as_integrity: "PrincipalVerified" }, {})).status, 403);
  assert.equal((await send({ arena_key: "private", as_integrity: "TrustedPeer" }, {})).status, 403);
  assert.equal((await send({ arena_key: "public", as_integrity: "TrustedPeer" }, { Authorization: "Bearer wrong" })).status, 401);
  assert.equal((await send({ arena_key: "public", as_integrity: "Other" })).status, 422);
  assert.equal((await send({ arena_key: "public", sender_anchor: 10 })).status, 422);

  const scoped = watchTelemetry(await control(app, "/events/stream"), t);
  const anonymous = watchTelemetry(await control(app, "/events/stream", "GET", undefined, {}), t);
  const privateInput = await send({ arena_key: "private", as_integrity: "TrustedPeer", sender_anchor: "peer:test-peer" });
  assert.equal(privateInput.status, 202);
  const { arena_seq: privateSeq } = await privateInput.json();
  const { SpeechSegmentDelivered: first } = await scoped.find((frame) => frame.SpeechSegmentDelivered?.arena_key === "private");
  assert.equal(first.arena_seq, privateSeq);
  assert.equal(first.confidentiality, "PrincipalPrivate");
  const pending = (await state()).contexts.find((arena) => arena.arena_key === "private").recent_turns.at(-1);
  assert.equal(pending.role, "User");
  assert.equal(pending.sender_anchor, "peer:test-peer");
  assert.equal(pending.label.integrity, "TrustedPeer");
  const taskId = first.task_id;
  const privateOutcome = await scoped.find((frame) => frame.OutcomeVerified?.task_id === taskId);
  const beforeOutcome = scoped.frames.slice(0, scoped.frames.indexOf(privateOutcome));
  const segments = beforeOutcome.filter(({ SpeechSegmentDelivered }) => SpeechSegmentDelivered?.task_id === taskId)
    .map((frame) => speechSegment.parse(frame.SpeechSegmentDelivered));
  assert.deepEqual(segments.map((segment) => segment.segment_index), [0, 1, 2]);
  const reply = (await state()).contexts.find((arena) => arena.arena_key === "private").recent_turns.at(-1);
  assert.equal(reply.content, segments.map((segment) => segment.text).join(""));
  assert.equal(reply.interrupted, false);

  const guest = await send({ arena_key: "public", as_integrity: "UntrustedExternal", sender_anchor: "platform_b:visitor_1" }, {});
  assert.equal(guest.status, 202);
  const { arena_seq: guestSeq } = await guest.json();
  const pub = await anonymous.find((frame) => frame.SpeechSegmentDelivered?.arena_seq === guestSeq);
  const { task_id: guestTask } = pub.SpeechSegmentDelivered;
  assert.equal(pub.SpeechSegmentDelivered.confidentiality, "Public");
  const cancelled = await control(app, "/control/tasks/" + guestTask + "/cancel", "POST", {});
  assert.equal(cancelled.status, 204);
  const stopped = await anonymous.find((frame) => frame.OutcomeVerified?.task_id === guestTask);
  assert.equal(stopped.OutcomeVerified.interrupted, true);
  assert(anonymous.frames.every((frame) => Object.values(frame)[0].confidentiality !== "PrincipalPrivate"));
  const publicTurns = (await state()).contexts.find((arena) => arena.arena_key === "public").recent_turns;
  assert.equal(publicTurns.at(-2).sender_anchor, null);
  assert.equal(publicTurns.at(-2).label.integrity, "UntrustedExternal");
  assert.equal(publicTurns.at(-1).interrupted, true);
  assert.equal(publicTurns.at(-1).content, pub.SpeechSegmentDelivered.text);
});

test("mock model discovery is deterministic, authenticated, strict and never echoes secrets", async () => {
  const app = mockApp();
  const discover = (body, headers = operator) => control(app, "/config/providers/models", "POST", body, headers);
  assert.equal((await discover({ provider_id: "openai_main" }, {})).status, 401);
  assert.equal((await discover({ provider_id: "openai_main", extra: 1 })).status, 422);
  assert.equal((await discover({ provider_id: "missing" })).status, 422);
  const openai = await (await discover({ provider_id: "openai_main" })).json();
  assert.equal(openai.ok, true);
  const byKind = (rows, kind) => rows.filter((row) => row.kind === kind).map((row) => row.remote_name);
  assert.deepEqual(byKind(openai.models, "embedding"), ["text-embedding-3-large", "text-embedding-3-small"]);
  assert(byKind(openai.models, "chat").length >= 2);
  const whisper = openai.models.find((row) => row.remote_name === "whisper-1");
  assert.equal(whisper.kind, null);
  assert.equal(whisper.unsupported_reason, "audio");
  assert.deepEqual(await (await discover({ provider_id: "openai_main" })).json(), openai);
  const anthropic = await (await discover({ provider_id: "anthropic_main" })).json();
  assert(anthropic.models.every((row) => row.kind === "chat" && row.kind_source === "provider" && row.context_window > 0 && row.max_output > 0));
  const gemini = await (await discover({ provider_id: "gemini_main" })).json();
  assert(gemini.models.some((row) => row.remote_name === "gemini-embedding-001" && row.kind === "embedding"));
  const jev = await (await discover({ provider_id: "jev_main" })).json();
  assert.equal(jev.mode, "mock");
  assert.deepEqual(jev.models.map((row) => row.remote_name), ["jev-latest"]);
  const spec = { id: "silicon", preset: "siliconflow", api_key: "mock-discovery-secret-fixture" };
  const silicon = await discover({ provider_id: "silicon", structured: spec });
  assert.equal(JSON.stringify(await silicon.json()).includes("mock-discovery-secret-fixture"), false);
  const ollama = await (await discover({ provider_id: "local", structured: { id: "local", preset: "ollama" } })).json();
  assert(ollama.models.some((row) => row.kind === "embedding" && row.kind_source === "heuristic"));
  const mock = await (await discover({ provider_id: "m", structured: { id: "m", preset: "mock" } })).json();
  assert.deepEqual(mock.models.map((row) => row.remote_name), ["mock-chat", "mock-embed", "mock-judge"]);
  const down = await (await discover({ provider_id: "d", structured: { id: "d", preset: "openai", endpoint: "https://unreachable.example.test/v1" } })).json();
  assert.equal(down.ok, false);
  assert.equal(down.mode, "live");
  assert.equal(down.source, "registry");
  assert(down.models.some((row) => row.remote_name === "text-embedding-3-small"));
});

test("mock validation mirrors kind and role rules with the backend's wording", async () => {
  const app = mockApp();
  const bundle = await (await control(app, "/config/bundle")).json();
  const check = async (mutate) => {
    const structured = structuredClone(bundle.parsed.models);
    mutate(structured);
    return (await (await control(app, "/config/validate", "POST", { target: "models", structured })).json());
  };
  assert.equal((await check(() => {})).valid, true);
  const wrongRole = await check((doc) => { doc.routes.language_speaker.models = ["openai_embed_small"]; });
  assert.deepEqual(wrongRole.errors.map((row) => row.message), ["route 'language_speaker' accepts chat, model 'openai_embed_small' is embedding"]);
  const wrongProtocol = await check((doc) => { doc.models.find((m) => m.id === "claude_sonnet").kind = "embedding"; doc.models.find((m) => m.id === "claude_sonnet").dimension = 8; doc.models.find((m) => m.id === "claude_sonnet").capabilities = []; });
  assert(wrongProtocol.errors.some((row) => row.message === "model 'claude_sonnet' kind 'embedding' is not supported by anthropic provider 'anthropic_main'"));
  const missingDimension = await check((doc) => { delete doc.models.find((m) => m.id === "openai_embed_small").dimension; });
  assert(missingDimension.errors.some((row) => row.message.includes("requires a positive dimension")));
  const chatWithDimension = await check((doc) => { doc.models.find((m) => m.id === "gpt4o").dimension = 3; });
  assert(chatWithDimension.errors.some((row) => row.message.includes("must not set dimension")));
  const implicit = await check((doc) => { delete doc.models.find((m) => m.id === "openai_embed_small").kind; });
  assert.equal(implicit.valid, true);
  const drift = await check((doc) => { doc.models.find((m) => m.id === "openai_embed_small").dimension = 768; });
  assert.deepEqual(drift.errors.map((row) => row.path), ["routes.memory_embedder.dimension"]);
});

test("gateway forwards the model discovery POST without a query string and rejects other methods", async (t) => {
  const forwarded = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    forwarded.push({ path: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true,"models":[]}');
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const address = readAddress("http://127.0.0.1:" + upstream.address().port);
  const app = createApp({ port: 8788, upstream: address, mode: "live", dist: "." });
  const body = { provider_id: "demo" };
  const sent = await control(app, "/config/providers/models?debug=1", "POST", body, { ...operator, Origin: host });
  assert.equal(sent.status, 200);
  assert.deepEqual(forwarded, [{ path: "/api/v1/config/providers/models", method: "POST", body }]);
  assert.equal((await control(app, "/config/providers/models", "GET")).status, 404);
  assert.equal((await control(app, "/config/providers/models", "PUT", body)).status, 404);
  assert.equal((await control(app, "/config/providers/models", "POST", body, { ...operator, "Content-Type": "text/plain" })).status, 415);
  assert.equal(forwarded.length, 1);
});

test("memory schemas retain the legacy projection when enrichment fields are absent", () => {
  assert.deepEqual(memoryOverview.parse({ arenas: [], entities: [], stats: { episode_count: 3 } }).stats, { episode_count: 3 });
  const legacy = { arena_key: "public", clearance: "Public", query: "例", hits: [{ episode_id: "old", linked_entities: ["reference"] }], entities: [] };
  assert.deepEqual(memoryRecall.parse(legacy), legacy);
});

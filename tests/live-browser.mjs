
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";
import { stringify } from "smol-toml";
import { readSse } from "../src/sse.ts";

const systemTemp = await realpath(tmpdir());
const folder = await mkdtemp(join(systemTemp, "pcs-webui-live-"));
const upstream = "http://127.0.0.1:8787";
const base = "http://127.0.0.1:18790";
const config = join(folder, "config");
const env = { ...process.env };
delete env.PCS_CONTROL_TOKEN;
const sentinels = ["mock-integration-key-initial", "mock-integration-key-replacement"];
const peerAnchor = "peer:alice_live";
const guestAnchor = "platform_b:guest_live";
const seedQuery = "海图标定实测";
const sealedQuery = "灯塔私密档案";
const guestQuery = "潮汐校对实测";
const privateQuery = "备忘校验实测";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let token = "";
let browser;
let pcs;
let gateway;
const streams = [];

function start(file, args, cwd) {
  const child = spawn(file, args, { cwd, env, windowsHide: true });
  child.on("error", (error) => { child.startError = error; });
  for (const stream of [child.stdout, child.stderr]) stream.resume();
  return child;
}
async function requireFreePort(url) {
  const { hostname, port } = new URL(url);
  const socket = createServer();
  socket.listen(Number(port), hostname);
  await once(socket, "listening");
  await new Promise((done) => socket.close(done));
}
async function ready(uri, child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.startError) throw child.startError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("Process exited before health check " + uri + " (" + (child.exitCode ?? child.signalCode) + ")");
    }
    const response = await fetch(uri, { signal: AbortSignal.timeout(500) }).catch(() => undefined);
    await response?.body?.cancel();
    if (response?.ok) return;
    await delay(100);
  }
  throw new Error("Service did not become ready");
}
async function api(path, { method = "GET", body, authorized = true, expected = 200 } = {}) {
  const response = await fetch(base + "/api/v1" + path, {
    method, headers: { ...(authorized ? { Authorization: "Bearer " + token } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json", Origin: base } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, expected, method + " " + path);
  const text = await response.text();
  requireMasked(text);
  return text ? JSON.parse(text) : undefined;
}
function requireMasked(text) {
  for (const secret of sentinels) assert.equal(text.includes(secret), false, "An API response exposed the test credential");
}

function dynamicCode(uri) {
  const secret = new URL(uri).searchParams.get("secret");
  assert.ok(secret && /^[A-Z2-7]+$/.test(secret), "Expected a Base32 authenticator secret");
  const bytes = [];
  let bits = 0;
  let accumulator = 0;
  for (const symbol of secret) {
    accumulator = (accumulator << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(symbol);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >>> bits) & 255);
    }
  }
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const tag = createHmac("sha1", Buffer.from(bytes)).update(step).digest();
  const offset = tag[tag.length - 1] & 15;
  return String((tag.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
function locate(page, label) {
  return page.getByRole("navigation", { name: "工作区导航" }).getByRole("link", { name: label, exact: true });
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const exited = once(child, "exit").then(() => true);
  child.kill();
  if (await Promise.race([exited, delay(3000, false, { ref: false })])) return;
  child.kill("SIGKILL");
  assert.equal(await Promise.race([exited, delay(3000, false, { ref: false })]), true,
    "Child process did not exit: " + child.pid);
}

async function prepareSeeds() {
  const people = [
    ["live-peer", "示例协作者", "peer", peerAnchor],
    ["live-guest", "示例观察员", "platform_b", guestAnchor],
  ];
  const seeds = {
    seed_entities: people.map(([seed_id, canonical_name, platform, anchor]) => ({
      seed_id, canonical_name, aliases: [], hard_anchors: { [platform]: anchor },
      trust: 0.4, warmth: 0.3, baseline_style: "简洁", public_impression: "真机验收联调对象",
    })),
    seed_episodes: [{
      seed_id: "live-seed", content: seedQuery + "记录已整理。", linked_seed_entities: ["live-guest"],
      confidentiality: "Public", salience: 0.8,
    }, {
      seed_id: "live-private", content: sealedQuery + "只存原件。", linked_seed_entities: [],
      confidentiality: "PrincipalPrivate", salience: 0.8,
    }],
  };
  const personas = join(config, "personas");
  await mkdir(personas, { recursive: true });
  await writeFile(join(personas, "default_seeds.toml"), stringify(seeds), { flag: "wx" });
}

async function subscribe(authorized) {
  const controller = new AbortController();
  const stream = { controller, events: [], error: undefined, reading: undefined };
  streams.push(stream);
  const deadline = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(base + "/api/v1/events/stream", {
      headers: authorized ? { Authorization: "Bearer " + token } : {}, signal: controller.signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/event-stream/);
    stream.reading = readSse(response.body, (kind, data) => {
      requireMasked(data);
      if (kind === "telemetry") stream.events.push(JSON.parse(data));
    }, () => {}).catch((error) => { if (!controller.signal.aborted) stream.error = error; });
    return stream;
  } finally {
    clearTimeout(deadline);
  }
}

function assertOfflineProbe(payload) {
  assert.equal(payload.ok, true);
  assert.equal(payload.mode, "offline");
  assert.equal(payload.latency_ms, 0);
  assert.ok(typeof payload.message === "string" && payload.message.length > 0);
}

async function browserPercept(page, { arena, confidentiality, identity, label, anchor, content }, events) {
  await page.locator(".conversation-controls .select__trigger").click();
  await page.getByRole("option").filter({ has: page.getByText(arena, { exact: true }) }).click();
  await page.locator(".composer-identities .select__trigger").click();
  await page.getByRole("option", { name: new RegExp(label) }).click();
  await page.getByRole("textbox", { name: "发言者锚点" }).fill(anchor);
  await page.getByRole("textbox", { name: "感知内容", exact: true }).fill(content);
  const [receipt] = await Promise.all([
    page.waitForResponse((r) => r.url() === base + "/api/v1/control/percept" && r.request().method() === "POST"),
    page.getByRole("button", { name: "发送感知", exact: true }).click(),
  ]);
  assert.equal(receipt.status(), 202);
  assert.deepEqual(receipt.request().postDataJSON(), {
    arena_key: arena, content, as_integrity: identity, sender_anchor: anchor,
  });
  const { arena_seq } = await receipt.json();
  assert.ok(Number.isSafeInteger(arena_seq) && arena_seq > 0);
  const sameTurn = (frame) => frame?.arena_key === arena && frame.arena_seq === arena_seq;
  await expect.poll(() => events.find((entry) => sameTurn(entry.PerceptStamped))?.PerceptStamped,
    { message: identity + " PerceptStamped", timeout: 10_000 }).toMatchObject({ integrity: identity, confidentiality });
  await expect.poll(() => events.some((entry) => sameTurn(entry.SpeechSegmentDelivered)),
    { message: identity + " SpeechSegmentDelivered", timeout: 10_000 }).toBe(true);
  const taskId = events.find((entry) => sameTurn(entry.SpeechSegmentDelivered)).SpeechSegmentDelivered.task_id;
  assert.match(taskId, uuid);
  await expect.poll(() => events.find((entry) => entry.OutcomeVerified?.task_id === taskId)?.OutcomeVerified,
    { message: identity + " verified speech", timeout: 10_000 }).toMatchObject({ succeeded: true, interrupted: false });
  const outcomeIndex = events.findIndex((entry) => entry.OutcomeVerified?.task_id === taskId);
  const speech = events.flatMap((entry, index) => {
    const frame = entry.SpeechSegmentDelivered;
    if (frame?.task_id !== taskId) return [];
    assert.ok(index < outcomeIndex, "Speech delivery should precede outcome verification");
    assert.deepEqual(Object.keys(frame).sort(), ["arena_key", "arena_seq", "confidentiality", "segment_index", "task_id", "text"]);
    assert.ok(sameTurn(frame));
    assert.deepEqual(frame.confidentiality, confidentiality);
    assert.ok(typeof frame.text === "string" && frame.text.trim());
    return [frame];
  });
  assert.deepEqual(speech.map((frame) => frame.segment_index), speech.map((_, index) => index));
  const full = speech.map((frame) => frame.text).join("");
  const turns = page.getByRole("list", { name: "最近对话" });
  await expect(turns.locator('[data-role="user"]').filter({ hasText: content })).toContainText(anchor);
  await expect(turns.locator('[data-role="assistant"]:not([data-streaming])')
    .filter({ hasText: "#" + arena_seq + " ·" }).locator(".turn-body")).toHaveText(full, { timeout: 10_000 });
  const state = await api("/state");
  const recorded = state.contexts.find((context) => context.arena_key === arena).recent_turns
    .find((turn) => turn.arena_seq === arena_seq && turn.role === "User");
  assert.equal(recorded.sender_anchor, anchor);
  assert.deepEqual(recorded.label, { integrity: identity, confidentiality });
  return { taskId, arena_seq, speech };
}

function assertHit(hit, source, entityId) {
  assert.match(hit.episode_id, uuid);
  assert.ok(Number.isFinite(hit.ppr_score) && hit.ppr_score > 0);
  assert.ok(Number.isSafeInteger(hit.valid_from_unix_ms) && hit.valid_from_unix_ms > 0);
  assert.equal(hit.valid_until_unix_ms, null);
  assert.equal(hit.source_type, source);
  assert.ok(Number.isSafeInteger(hit.access_count) && hit.access_count >= 0);
  assert.ok(hit.entity_ids.includes(entityId));
}

try {
  await Promise.all([requireFreePort(upstream), requireFreePort(base)]);
  await prepareSeeds();
  const binary = resolve(process.env.PCS_APP_BIN || ("../dev/target/debug/pcs-app" + (process.platform === "win32" ? ".exe" : "")));
  pcs = start(binary, ["--offline", "--config", config], folder);
  await ready(upstream + "/api/v1/health", pcs);
  const files = await readdir(folder, { recursive: true });
  assert.ok(!files.some((file) => basename(file) === "control_token"));
  assert.ok(files.some((file) => basename(file) === "runtime.toml"));
  assert.ok(files.some((file) => basename(file) === "pcs_memory.sqlite3"));
  console.log("PASS PCS started offline with temporary config, seeded SQLite and TOTP mode");

  gateway = start(process.execPath, ["server/index.mjs", "--port", "18790", "--upstream", upstream], process.cwd());
  await ready(base + "/api/v1/health", gateway);
  const anonymous = await api("/state", { authorized: false });
  assert.equal(anonymous.usage_summary, undefined);
  assert.equal(anonymous.mind, undefined);
  await api("/config/bundle", { authorized: false, expected: 401 });

  browser = await chromium.launchPersistentContext(join(folder, "chromium"), {
    headless: true, viewport: { width: 1440, height: 960 },
  });
  const page = browser.pages()[0];
  page.setDefaultTimeout(10_000);
  const pageErrors = [];
  const foreign = [];
  const policyViolations = [];
  await page.exposeBinding("pcsRecordPolicyViolation", (_, directive) => policyViolations.push(directive));
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => { if (new URL(request.url()).origin !== base) foreign.push(new URL(request.url()).origin); });
  await page.addInitScript(() => {
    window.addEventListener("securitypolicyviolation", (entry) => {
      void window.pcsRecordPolicyViolation(entry.violatedDirective);
    });
  });
  await page.goto(base);
  await expect(page.getByRole("heading", { name: "PCS 实例", exact: true })).toBeVisible();
  const authorization = page.getByRole("dialog", { name: "访问授权" });
  await expect(authorization.getByLabel("本机配对码")).toBeVisible();
  const pairingCode = execFileSync(binary, ["auth", "pair", "--config", config],
    { cwd: folder, env, encoding: "utf8", windowsHide: true }).trim();
  await authorization.getByLabel("本机配对码").fill(pairingCode);
  const [enrollment] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/auth/pair/begin")),
    authorization.getByRole("button", { name: "显示二维码" }).click(),
  ]);
  assert.equal(enrollment.status(), 200);
  const enrollmentUri = (await enrollment.json()).otpauth_uri;
  await expect(authorization.getByRole("img", { name: "PCS 验证器绑定二维码" })).toBeVisible();
  const enrollmentStep = Math.floor(Date.now() / 30_000);
  await authorization.getByLabel("6 位动态码").fill(dynamicCode(enrollmentUri));
  const [confirmation] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/auth/pair/confirm")),
    authorization.getByRole("button", { name: "确认绑定" }).click(),
  ]);
  assert.equal(confirmation.status(), 200);
  token = (await confirmation.json()).token;
  await expect(page.getByRole("button", { name: "已授权", exact: true })).toBeVisible();
  const { costSchema, ratesSchema } = await import("../src/billing-data.ts");
  const { instancesSchema } = await import("../src/plugin-schema.ts");
  const initial = await api("/state");
  assert.deepEqual(initial.mind.agency, { concerns: [], recent_decisions: [], practice: { retained: 0, recent: [] } });
  await page.getByRole("button", { name: /关切与实践/ }).click();
  const agency = page.getByRole("dialog", { name: "关切与实践" });
  await expect(agency).toContainText("目前没有仍在期限内的关切");
  await expect(agency).toContainText("暂无可归因的方法调用");
  await page.keyboard.press("Escape");
  await expect(agency).toBeHidden();
  console.log("PASS anonymous state hides mind, paired instance shows empty agency evidence");
  for (const path of ["/plugins/instances", "/telemetry/settings", "/billing/rates"]) {
    await api(path, { authorized:false, expected:401 });
  }
  assert.deepEqual(instancesSchema.parse(await api("/plugins/instances")).instances, []);
  assert.equal((await api("/telemetry/settings")).retention_hours, 24);
  ratesSchema.parse(await api("/billing/rates"));
  const emptyCache = { attempts:0, reported:0, input:0, cached_input:0, hit_ratio:null };
  const billing = costSchema.parse(await api("/billing/query", { method:"POST", body:{ limit:5 } }));
  assert.deepEqual(billing.summary.cache, { llm:emptyCache, jev:emptyCache });
  const tracePage = await api("/telemetry/query", { method:"POST", body:{ limit:5 } });
  assert.ok(Array.isArray(tracePage.events));
  const decisionQuery = { method:"POST", body:{ kind:"AgencyDecision", arena_key:"private", trigger_seq:1, limit:5 } };
  await api("/telemetry/query", { ...decisionQuery, authorized:false, expected:401 });
  assert.deepEqual((await api("/telemetry/query", decisionQuery)).events, []);
  await locate(page, "遥测与设置").click();
  await page.getByRole("tab", { name:"行为回看" }).click();
  await expect(page.getByText(/当前范围没有可用的决策记录/)).toBeVisible();
  await expect(page.locator(".review-record")).toHaveCount(0);
  console.log("PASS Empty decision history is shown as unknown, anonymous query denied");
  const graph = await api("/memory/graph", { method:"POST", body:{ arena_key:"public", limit:5 } });
  assert.ok(Array.isArray(graph.episodes) && Array.isArray(graph.edges));
  console.log("PASS Workbench endpoints reject anonymous reads and expose typed data on the isolated host");
  assert.ok(initial.runtime.persona && initial.usage_summary);
  const bundle = await api("/config/bundle");
  assert.equal(bundle.presets.length, 20);
  const [principalStream, publicStream] = await Promise.all([subscribe(true), subscribe(false)]);
  const events = principalStream.events;
  console.log("PASS Browser enrollment rendered a local QR and opened a principal session");
  await locate(page, "运行概览").click();
  if (initial.runtime.display_name) await expect(page.getByRole("heading", { name: initial.runtime.display_name, exact: true })).toBeVisible();
  await locate(page, "在线配置与模型路由").click();
  await page.getByRole("tab", { name: "人格与稳态先验" }).click();
  const energy = page.getByRole("spinbutton", { name: "精力半衰期（秒）" });
  const originalTimes = bundle.parsed.persona.dynamics_prior.motivation.half_life_seconds;
  await expect(energy).toHaveValue(String(originalTimes[0]));
  await energy.fill("60");
  const priorValidation = page.waitForResponse(r => r.url().endsWith("/api/v1/config/validate"));
  await page.getByRole("button", { name: "干跑校验", exact: true }).click();
  const receipt = await priorValidation;
  assert.equal((await receipt.json()).valid, true);
  assert.deepEqual(receipt.request().postDataJSON().structured.dynamics_prior.motivation.half_life_seconds,
    [60, ...originalTimes.slice(1)]);
  await expect(page.getByText("干跑校验通过", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "放弃草稿", exact: true }).click();
  await expect(energy).toHaveValue(String(originalTimes[0]));
  await page.getByRole("tab", { name: "模型与认知路由" }).click();
  console.log("PASS Numeric half-life tuple, live validation and draft discard");
  await page.getByRole("button", { name: "添加供应商", exact: true }).click();
  const library = page.getByRole("dialog", { name: "选择供应商预设" });
  await expect(library.locator(".preset-card")).toHaveCount(20);
  await library.getByRole("button", { name: "添加 Anthropic", exact: true }).click();
  const form = page.getByRole("dialog", { name: /^添加供应商/ });
  const providerId = await form.getByLabel("供应商标识").inputValue();
  assert.ok(providerId);
  await form.getByText("直接填写本地 API Key", { exact: true }).click();
  await form.getByLabel("本地 API Key", { exact: true }).fill(sentinels[0]);
  await form.getByRole("button", { name: "保存供应商", exact: true }).click();
  await expect(page.getByText(/配置已保存并热重载/)).toBeVisible();
  const selected = page.locator(".provider-card").filter({ has: page.getByText(providerId, { exact: true }) });
  await expect(selected).toContainText("本地 API Key");
  await page.getByRole("tab", { name: "Raw TOML" }).click();
  const toml = page.getByRole("textbox", { name: "Raw TOML 配置" });
  requireMasked(await toml.inputValue());
  assert.match(await toml.inputValue(), /\[redacted\]/);
  await page.getByRole("tab", { name: "可视化表单" }).click();  const saved = await api("/config/bundle");
  assert.equal(saved.version, bundle.version + 1);
  assert.equal(saved.credential_status[providerId].auth_source, "inline");
  assert.equal(saved.credential_status[providerId].credential_configured, true);
  assert.equal(saved.parsed.models.providers.find((row) => row.id === providerId).api_key, "[redacted]");
  await expect.poll(() => events.some((entry) => entry.SystemReloaded?.version === saved.version)).toBe(true);

  const structured = { ...saved.parsed.models, providers: saved.parsed.models.providers.slice().reverse() };
  assert.equal((await api("/config/validate", { method: "POST", body: { target: "models", structured } })).valid, true);
  const reordered = await api("/config/models", { method: "PUT", body: { expected_version: saved.version, structured } });
  assert.equal((await api("/config/bundle")).credential_status[providerId].auth_source, "inline");
  const updated = { ...structured, providers: structured.providers.map((row) => row.id === providerId ? { ...row, api_key: sentinels[1] } : row) };
  const replacement = await api("/config/validate", { method: "POST", body: { target: "models", structured: updated } });
  assert.equal(replacement.valid, true);
  assert.equal((await api("/config/models", { method: "PUT", body: { expected_version: reordered.version, structured: updated } })).applied, true);
  const latest = await api("/config/bundle");
  assert.equal(latest.credential_status[providerId].credential_configured, true);
  assert.equal((await api("/state")).model_routing.providers.find((row) => row.id === providerId).auth_source, "inline");
  const stale = await api("/config/models", { method: "PUT", body: { expected_version: saved.version, structured }, expected: 409 });
  assert.ok(stale.errors?.length || stale.error);
  const rejected = await api("/config/runtime", { method: "PUT", body: {
    expected_version: latest.version, structured: { ...latest.parsed.runtime, sqlite_path: "other.sqlite3" },
  }, expected: 422 });
  assert.ok(rejected.errors?.length);
  const validation = await api("/config/validate", { method: "POST", body: { target: "runtime", structured: {}, toml: latest.files.runtime } });
  assert.equal(validation.valid, false);
  assert.ok(validation.errors?.length);
  await page.getByRole("tab", { name: "可视化表单" }).click();
  const probeCard = page.locator(".provider-card").filter({ has: page.getByText(providerId, { exact: true }) });
  const [probe] = await Promise.all([
    page.waitForResponse((r) => r.url() === base + "/api/v1/config/providers/test" && r.request().method() === "POST"),
    probeCard.getByRole("button", { name: "测试连接" }).click(),
  ]);
  assert.equal(probe.status(), 200);
  const probeBody = await probe.text();
  requireMasked(probeBody);
  assertOfflineProbe(JSON.parse(probeBody));
  await expect(probeCard.getByRole("status")).toContainText("offline");
  await expect(probeCard.getByRole("status")).toContainText("0 ms");
  assertOfflineProbe(await api("/config/providers/test", { method: "POST", body: { provider_id: providerId } }));
  await api("/config/providers/test", { method: "POST", body: {
    provider_id: providerId, structured: { id: "wrong-id", preset: "anthropic", api_key: sentinels[1] },
  }, expected: 422 });
  const afterProbe = await api("/config/bundle");
  assert.equal(afterProbe.version, latest.version);
  assert.equal(afterProbe.files.models, latest.files.models);
  requireMasked(await page.content());
  console.log("PASS Browser configuration dry-run/save, masked key reorder/replacement, SSE reload and HTTP 409/422");
  console.log("PASS Provider browser and API probes returned HTTP 200 offline/0 ms, invalid draft returned 422, no credential disclosure or config write");
  // The real bootstrap TOML omits this Serde default. The switch must still be editable.
  await page.getByRole("tab", { name: "人格与稳态先验", exact: true }).click();
  await expect(page.getByRole("switch", { name: "仅在私聊中静默自省" })).toBeChecked();

  await locate(page, "用量管理").click();
  await expect(page.getByRole("heading", { name: "用量管理", exact: true })).toBeVisible();
  await expect(page.getByText("PCS 汇总", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "内部授信与外部触发 Token 占比" })).toBeVisible();
  const current = await api("/state");
  assert.equal(Object.values(current.usage_summary.by_role).reduce((sum, row) => sum + row.calls, 0), current.usage_summary.total_calls);
  assert.equal(current.usage_summary.total_tokens, current.usage_summary.trusted_tokens + current.usage_summary.external_tokens);
  const memory = await api("/memory/overview");
  for (const entry of memory.arenas) {
    assert.ok(Number.isSafeInteger(entry.turns) && entry.turns >= 0);
    assert.ok(Object.hasOwn(entry, "clearance"));
  }
  assert.equal(memory.arenas.find((entry) => entry.arena_key === "public")?.clearance, "Public");
  assert.equal(memory.arenas.find((entry) => entry.arena_key === "private")?.clearance, "PrincipalPrivate");
  assert.equal(typeof memory.stats.offline_database, "boolean");
  assert.equal(memory.stats.offline_database, current.model_routing.embedding_space.offline_database);
  console.log("PASS Usage counters and browser panel, memory arena turn counts and clearance, offline_database=" + memory.stats.offline_database);

  await api("/memory/overview", { authorized: false, expected: 401 });
  await api("/memory/recall", { method: "POST", body: { arena_key: "nonexistent-arena", query: "test" }, expected: 404 });
  await locate(page, "对话与场域").click();
  const peer = await browserPercept(page, {
    arena: "private", confidentiality: "PrincipalPrivate", identity: "TrustedPeer", label: "群内同伴",
    anchor: peerAnchor, content: privateQuery + "能否确认内部备注已经归档？",
  }, events);
  const panel = page.getByRole("region", { name: "最近互动反馈" });
  await expect(panel).toContainText(peerAnchor);
  const feedbackPath = "/control/feedback";
  const peerRecord = async () => (await api("/state")).mind.interactions.attempts.find(a => a.task_id === peer.taskId);
  const attempt = await peerRecord();
  assert.equal(attempt.sender, peerAnchor);
  assert.equal(attempt.revision, 0);
  assert.equal(attempt.assessment, null);
  await api(feedbackPath, { method: "PUT", authorized: false, expected: 401, body: {} });
  for (const [button, option, confirm, text, value, revision] of [
    ["记录反馈", "不愿继续本次交流", "确认记录", "明确反馈 · 不愿继续", "decline", 1],
    ["校正反馈", "撤回本次反馈，恢复为未知", "确认撤回", "反馈已撤回", null, 2],
  ]) {
    await panel.getByRole("button", { name: button }).click();
    await page.getByRole("alertdialog").getByText(option, { exact: true }).click();
    await expect(page.getByRole("radio", { name: option, exact: true })).toBeChecked();
    const [receipt] = await Promise.all([
      page.waitForResponse(r => r.url() === base + "/api/v1" + feedbackPath && r.request().method() === "PUT"),
      page.getByRole("button", { name: confirm }).click(),
    ]);
    assert.equal(receipt.status(), 200);
    await expect(panel).toContainText(text);
    const after = await peerRecord();
    assert.equal(after.revision, revision);
    assert.equal(after.assessment.source, "report");
    assert.equal(after.assessment.reception, value);
    assert.equal(after.assessment.id, (await receipt.json()).id);
  }
  console.log("PASS Verified private task feedback and withdrawal via the authenticated browser and PCS writer");
  const group = await browserPercept(page, {
    arena: "group", confidentiality: { ArenaScoped: "group" }, identity: "TrustedPeer", label: "群内同伴",
    anchor: peerAnchor, content: "能否确认群内校验记录完整？",
  }, events);
  const guest = await browserPercept(page, {
    arena: "public", confidentiality: "Public", identity: "UntrustedExternal", label: "外部访客",
    anchor: guestAnchor, content: guestQuery + "能否确认本次公开测量的数据？",
  }, events);
  await expect.poll(() => publicStream.events.some((entry) => entry.OutcomeVerified?.task_id === guest.taskId)).toBe(true);
  assert.deepEqual(publicStream.events.filter((entry) => entry.SpeechSegmentDelivered?.task_id === guest.taskId)
    .map((entry) => entry.SpeechSegmentDelivered), guest.speech);
  assert.ok(publicStream.events.some((entry) => entry.PerceptStamped?.arena_key === "public" &&
    entry.PerceptStamped.arena_seq === guest.arena_seq && entry.PerceptStamped.integrity === "UntrustedExternal"));
  assert.ok(publicStream.events.every((entry) => Object.values(entry).every((frame) =>
    !Object.hasOwn(frame, "confidentiality") || frame.confidentiality === "Public")));
  const privateTasks = new Set([peer.taskId, group.taskId]);
  assert.ok(!publicStream.events.some((entry) => privateTasks.has(entry.SpeechSegmentDelivered?.task_id)));
  const traces = events.flatMap((entry) => entry.ModelCallTrace ? [entry.ModelCallTrace] : []);
  assert.ok(traces.length > 0);
  assert.ok(traces.every(trace => uuid.test(trace.logical_id)));
  assert.ok(!publicStream.events.some(entry => entry.ModelCallTrace || entry.AgencyDecision || entry.GoalEvidenceApplied));
  assert.ok(traces.some(trace => trace.task_role === "attention_judge" && trace.wave_id === null));
  for (const [turn, arena] of [[peer,"private"], [group,"group"], [guest,"public"]]) {
    const outcome = events.find(entry => entry.OutcomeVerified?.task_id === turn.taskId).OutcomeVerified;
    const speech = traces.find(trace => trace.task_role === "language_speaker" && trace.task_id === turn.taskId);
    assert.ok(speech && uuid.test(speech.wave_id));
    assert.equal(speech.wave_id, outcome.wave_id);
    assert.equal(speech.arena_key, arena);
    assert.equal(speech.trigger_seq, turn.arena_seq);
  }
  const { decisionSchema } = await import("../src/agency-history.ts");
  const decisionRows = await api("/telemetry/query", { method:"POST", body:{ kind:"AgencyDecision", limit:50 } });
  const observed = decisionRows.events.map(row => decisionSchema.parse(row.details));
  for (const [turn, arena] of [[peer,"private"], [group,"group"], [guest,"public"]]) {
    const record = observed.find(d => d.arena_key === arena && d.trigger_seq === turn.arena_seq);
    assert.ok(record, "Missing decision for " + arena);
    assert.equal(record.source, "observation");
    assert.equal(record.disposition, "no_decision");
    assert.equal(record.wave_id, traces.find(t => t.task_role === "language_speaker" && t.task_id === turn.taskId).wave_id);
    assert.ok(record.action_count > 0);
    assert.ok(events.some(e => e.AgencyDecision?.wave_id === record.wave_id));
  }
  assert.ok(!JSON.stringify(decisionRows).includes(guestQuery));
  await locate(page, "遥测与设置").click();
  await page.getByRole("tab", { name:"行为回看" }).click();
  const detail = page.getByRole("complementary", { name:"当时的记录" });
  await expect(detail).toContainText("未记录新的关切提案");
  await expect(detail).toContainText("已核对广播记录");
  await expect(detail).toContainText("当前快照没有可唯一匹配的模型原文");
  await expect(detail).not.toContainText(guestQuery);
  if (process.env.PCS_WEBUI_EVIDENCE) await page.screenshot({ path:join(process.env.PCS_WEBUI_EVIDENCE, "real-review.png") });
  console.log("PASS Real decision history and SSE link three arenas to speech waves without treating actions as purpose adoption");
  const costs = (await api("/state")).usage_summary;
  assert.equal(costs.by_kind.offline.calls, costs.total_calls);
  assert.equal(costs.reported_calls, 0);
  await locate(page, "用量管理").click();
  await expect(page.getByText("实际模型用量", { exact: true })).toBeVisible();
  await expect(page.getByText(/用量未知.*次回执/)).toBeVisible();
  await page.getByRole("tab", { name:"费用明细" }).click();
  const cache = page.getByRole("region", { name:"回执缓存占比" });
  await expect(cache.getByText("暂无样本")).toHaveCount(2);
  await expect(cache.getByText("有效回执 0 / 0")).toHaveCount(2);
  await locate(page, "对话与场域").click();
  console.log("PASS Chromium verified peer/private, peer/group and guest/public anchors, speech SSE and archived replies; segments=" +
    [peer, group, guest].map((turn) => turn.speech.length).join("/"));
  console.log("PASS Anonymous SSE received public speech and filtered private/group frames, offline trace samples=" + traces.length);

  const entity = memory.entities.find((row) => row.hard_anchors?.platform_b === guestAnchor);
  const other = memory.entities.find((row) => row.hard_anchors?.peer === peerAnchor);
  assert.ok(entity && other && entity.entity_id !== other.entity_id);
  const recall = (query, include_invalidated = false) => api("/memory/recall", {
    method: "POST", body: { arena_key: "public", query, include_invalidated, limit: 40 },
  });
  const seeded = await recall(seedQuery);
  const inspectSealed = async () => (await api("/memory/recall", {
    method: "POST", body: { arena_key: "public", query: sealedQuery, as_agent: true },
  })).hits.find(row => row.source_type === "seed_lore" && row.released_from === "PrincipalPrivate");
  const pointer = await inspectSealed();
  assert.equal(pointer.release, "pointer");
  assert.equal(pointer.content, "");
  assert.equal(pointer.disclosure, "sealed");
  assert.equal(pointer.disclosure_decided_by, "seed");
  assert.equal(pointer.arena_key, null);
  const path = "/memory/episodes/" + pointer.episode_id + "/disclosure";
  const auditBefore = await api("/memory/releases?limit=10");
  await api(path, { method: "PUT", body: { tier: "shareable" }, authorized: false, expected: 401 });
  await api("/memory/releases?limit=10", { authorized: false, expected: 401 });
  const change = await api(path, { method: "PUT", body: { tier: "shareable" } });
  assert.equal(change.decided_by, "principal");
  const released = await inspectSealed();
  assert.equal(released.release, "shareable");
  assert.equal(released.content, sealedQuery + "只存原件。");
  assert.ok(!(await recall(sealedQuery)).hits.some(row => row.episode_id === pointer.episode_id));
  await api(path, { method: "PUT", body: { tier: "sealed" } });
  assert.equal((await inspectSealed()).content, "");
  assert.deepEqual(await api("/memory/releases?limit=10"), auditBefore);
  console.log("PASS MC-1 real gateway: default private DMN, sealed pointers, principal override, strict recall, inspection without release logging");
  assertHit(seeded.hits.find((row) => row.source_type === "seed_lore" && row.content.includes(seedQuery)), "seed_lore", entity.entity_id);
  const guestHit = (result) => result.hits.find((hit) => hit.source_type === "verified_turn" && hit.content.includes(guestQuery));
  await expect.poll(async () => Boolean(guestHit(await recall(guestQuery))),
    { message: "retained verified guest turn", timeout: 10_000 }).toBe(true);
  const recallResult = await recall(guestQuery);
  assert.equal(recallResult.arena_key, "public");
  const hit = guestHit(recallResult);
  assertHit(hit, "verified_turn", entity.entity_id);
  assert.ok(recallResult.activated_entities.some((row) => row.entity_id === entity.entity_id &&
    row.canonical_name === entity.canonical_name && Number.isFinite(row.ppr_score) && row.ppr_score > 0));
  assert.ok(recallResult.hits.every((row) => row.label.confidentiality === "Public"));
  assert.ok((await recall(privateQuery, true)).hits.every((row) => !row.content.includes(privateQuery)));
  console.log("PASS SQLite seed and newly retained guest turn expose PPR, validity, source, access count, entity links and activation under arena clearance");

  const expirePath = "/memory/episodes/" + hit.episode_id + "/invalidate";
  const expired = await api(expirePath, { method: "POST", body: { reason: "真机临时验收" } });
  assert.match(expired.episode_id, uuid);
  assert.equal(expired.episode_id, hit.episode_id);
  assert.equal(expired.invalidated, true);
  assert.ok(Number.isSafeInteger(expired.valid_until_unix_ms) && expired.valid_until_unix_ms >= hit.valid_from_unix_ms);
  assert.deepEqual(await api(expirePath, { method: "POST", body: {} }), expired);
  assert.ok((await recall(guestQuery)).hits.every((row) => row.episode_id !== hit.episode_id));
  const history = (await recall(guestQuery, true)).hits.find((row) => row.episode_id === hit.episode_id);
  assert.equal(history.valid_until_unix_ms, expired.valid_until_unix_ms);
  assert.equal(history.ppr_score, 0);
  console.log("PASS Episode correction is idempotent, excluded from active recall and visible as historical without PPR");

  const revision = {
    canonical_name: "已核对的示例观察员", aliases: ["潮汐记录协作者"], hard_anchors: entity.hard_anchors,
    baseline_style: entity.baseline_style, public_profile: "已核对公开测量与标定记录。",
    scoped_facets: [{ confidentiality: "Public", trust: -0.15, warmth: 0.42, facet_summary: "已核对公开分片。" }],
  };
  const entityPath = "/memory/entities/" + encodeURIComponent(entity.entity_id);
  const revised = await api(entityPath, { method: "PUT", body: revision });
  assert.equal(revised.entity_id, entity.entity_id);
  assert.equal(revised.canonical_name, revision.canonical_name);
  assert.deepEqual(revised.aliases, revision.aliases);
  assert.deepEqual(revised.hard_anchors, revision.hard_anchors);
  assert.equal(revised.baseline_style, revision.baseline_style);
  assert.equal(revised.public_profile, revision.public_profile);
  const publicFacet = revised.scoped_facets.find((facet) => facet.confidentiality === "Public");
  assert.equal(publicFacet.trust, -0.15);
  assert.equal(publicFacet.warmth, 0.42);
  assert.equal(publicFacet.facet_summary, revision.scoped_facets[0].facet_summary);
  assert.ok(Number.isSafeInteger(publicFacet.updated_unix_ms));
  await api("/memory/entities/" + encodeURIComponent(other.entity_id), { method: "PUT", body: revision, expected: 409 });
  const updatedMemory = await api("/memory/overview");
  assert.equal(updatedMemory.entities.find((row) => row.entity_id === other.entity_id).canonical_name, other.canonical_name);
  assert.deepEqual(updatedMemory.entities.find((row) => row.entity_id === entity.entity_id), revised);
  assert.ok((await recall(seedQuery)).activated_entities.some((row) =>
    row.entity_id === entity.entity_id && row.canonical_name === revision.canonical_name));
  const createdInitial = await api("/memory/entities/live-created-contact", {
    method: "PUT",
    body: {
      canonical_name: "新建联调联系人",
      aliases: ["联调新客"],
      hard_anchors: { control: "control:live_created" },
      baseline_style: "理性清晰",
      public_profile: "真机新建公开画像",
      scoped_facets: [
        { confidentiality: "Public", trust: 0.25, warmth: 0.35, facet_summary: "待移除公开分片" },
        { confidentiality: "PrincipalPrivate", trust: 0.75, warmth: 0.65, facet_summary: "保留私域分片" },
      ],
    },
  });
  const initialPrivateFacet = createdInitial.scoped_facets.find((facet) => facet.confidentiality === "PrincipalPrivate");
  assert.ok(initialPrivateFacet);
  await locate(page, "记忆与实体").click();
  await page.getByRole("tab", { name: "实体管理", exact: true }).click();
  await expect(page.getByText(revision.canonical_name, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "新建联调联系人的画像详情" }).click();
  const entityDialog = page.getByRole("dialog", { name: "新建联调联系人" });
  await entityDialog.getByRole("button", { name: "编辑实体与分片" }).click();
  await entityDialog.getByRole("button", { name: "移除分片 公开" }).click();
  const [facetRemoveResp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/v1/memory/entities/live-created-contact") && r.request().method() === "PUT"),
    entityDialog.getByRole("button", { name: "保存实体与分片" }).click(),
  ]);
  assert.equal(facetRemoveResp.status(), 200);
  const afterRemove = (await api("/memory/overview")).entities.find((row) => row.entity_id === "live-created-contact");
  assert.deepEqual(afterRemove.scoped_facets, [initialPrivateFacet]);
  await entityDialog.getByRole("button", { name: "关闭画像详情" }).click();
  await expect(entityDialog).not.toBeVisible();
  console.log("PASS Entity and facet saved/removed, overview/recall/browser refreshed, duplicated hard anchor returned 409");

  async function assertCleanStorage() {
    const snapshot = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage }, cookie: document.cookie }));
    const storage = JSON.stringify({ ...snapshot, allCookies: await browser.cookies(base) });
    assert.equal(storage.includes(token), false, "Control token persisted in browser storage");
    requireMasked(storage);
  }
  await assertCleanStorage();
  requireMasked(await page.content());
  await page.getByRole("button", { name: "已授权", exact: true }).click();
  await authorization.getByRole("button", { name: "退出会话" }).click();
  await expect(page.getByRole("button", { name: "动态码登录", exact: true })).toBeVisible();
  await api("/config/bundle", { expected: 401 });
  await page.reload();
  await expect(page.getByRole("button", { name: "动态码登录", exact: true })).toBeVisible();
  await assertCleanStorage();
  await page.getByRole("button", { name: "动态码登录", exact: true }).click();
  const nextStepIn = (enrollmentStep + 1) * 30_000 - Date.now();
  if (nextStepIn > 0) await delay(nextStepIn + 100);
  await authorization.getByLabel("6 位动态码").fill(dynamicCode(enrollmentUri));
  await authorization.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("button", { name: "已授权", exact: true })).toBeVisible();
  console.log("PASS Browser logout revoked the old session and a fresh TOTP opened a new one");
  assert.deepEqual(foreign, []);
  assert.deepEqual(policyViolations, []);
  assert.deepEqual(pageErrors, []);
  for (const stream of streams) assert.ifError(stream.error);
  console.log("PASS Chromium recorded zero foreign requests, CSP violations and page errors; no token in localStorage, sessionStorage or cookies before/after reload");
} catch (error) {
  let detail = String(error.stack ?? error);
  if (token) detail = detail.replaceAll(token, "[redacted]");
  for (const key of sentinels) detail = detail.replaceAll(key, "[redacted]");
  console.error(detail);
  process.exitCode = 1;
} finally {
  for (const { controller } of streams) controller.abort();
  const shutdown = await Promise.allSettled([browser?.close(), ...streams.map((stream) => stream.reading), stop(gateway), stop(pcs)]);
  try {
    assert.equal(dirname(resolve(folder)), systemTemp);
    assert.ok(basename(folder).startsWith("pcs-webui-live-"));
    await rm(folder, { recursive: true, force: true, maxRetries: 8 });
    await assert.rejects(access(folder), { code: "ENOENT" });
    for (const result of shutdown) if (result.status === "rejected") throw result.reason;
    await Promise.all([
      ...(pcs?.pid ? [requireFreePort(upstream)] : []),
      ...(gateway?.pid ? [requireFreePort(base)] : []),
    ]);
    console.log("PASS Chromium and child processes closed, loopback ports released, system temp directory removed");
  } catch (error) {
    console.error("Cleanup failed:", error.message);
    process.exitCode = 1;
  }
}


import { randomUUID } from "node:crypto";
import { presets } from "./mock-data.mjs";

const keys = ["input","output","cached_input","cache_write","cache_write_1h","reasoning","audio_input","audio_output","image_input","video_input","audio_seconds"];
const support = presets.map(({ id, category }) => ({
  preset: id, status: ["system","local"].includes(category) ? "offline" : "custom", url: null,
  notes: ["system","local"].includes(category) ? "演示环境中不计外部费用。" : "演示环境仅展示模拟回执和自定义费率。",
}));
const isMap = item => !!item && typeof item === "object" && !Array.isArray(item);
function validPrices(prices) {
  return isMap(prices) && Object.keys(prices).length > 0 && Object.entries(prices).every(([key, value]) =>
    keys.includes(key) && Number.isFinite(value) && value >= 0 && value <= 1e9);
}
function validRate(row) {
  return isMap(row) && [row.provider_id, row.model_id, row.version].every(value => typeof value === "string" && value &&
    value.trim() === value && !/[\x00-\x1f\x7f]/.test(value) && Buffer.byteLength(value) <= 192) &&
    typeof row.currency === "string" && /^[A-Z]{3}$/.test(row.currency) && validPrices(row.prices) &&
    (row.tiers === undefined || Array.isArray(row.tiers) && row.tiers.length <= 16 && row.tiers.every((tier, i) =>
      isMap(tier) && Number.isSafeInteger(tier.above_input_tokens) &&
      tier.above_input_tokens > (row.tiers[i-1]?.above_input_tokens ?? -1) && validPrices(tier.prices)));
}

// Only deterministic demo rates are used here. Real tariff resolution belongs to PCS.
function costFor(trace, details, rate, receipt, revision) {
  const empty = { amount: null, currency: null, version: null, breakdown: [] };
  const unknown = reason => ({ ...empty, source:"unknown", coverage:"unknown",reason });
  if (trace.protocol === "mock" || details.offline) return { ...empty, source:"offline", coverage:"offline" };
  if (receipt) return { ...empty, ...receipt, version:"demo-receipt", source:"provider", coverage:"full",
    breakdown:[{key:"provider_charge", amount:receipt.amount}] };
  if (!rate) return unknown("no_rate");
  if (rate.tiers?.length && details.input == null) return unknown("missing_tier_input");
  const tier = rate.tiers?.findLast(tier => details.input > tier.above_input_tokens);
  const prices = tier?.prices ?? rate.prices;
  const breakdown = [];
  const missing = new Set();
  function add(key, quantity) {
    if (quantity == null || prices[key] == null) { missing.add(key); return; }
    breakdown.push({key, quantity, price:prices[key], amount:quantity * prices[key] / (key === "audio_seconds" ? 1 : 1e6)});
  }
  if (prices.audio_seconds != null) add("audio_seconds", details.audio_seconds);
  if (prices.audio_seconds == null || Object.keys(prices).length > 1) {
    if (details.input != null && details.output != null && details.total != null && details.input + details.output !== details.total) return unknown("inconsistent_total");
    if (details.cached_input && (details.audio_input || details.video_input || details.image_input)) return unknown("overlapping_modalities");
    if ((details.cache_write_1h ?? 0) > (details.cache_write ?? 0)) return unknown("inconsistent_cache");
    if (prices.cached_input != null && details.cached_input == null && !["anthropic","gemini"].includes(details.preset) && details.input) missing.add("cached_input");
    for (const [component,parts] of [["input", ["cached_input","cache_write","cache_write_1h","audio_input","image_input","video_input"]],["output", ["reasoning","audio_output"]]]) {
      let rest = details[component] ?? (component === "output" && trace.model_kind === "embedding" ? 0 : null);
      if (rest == null) { missing.add(component); continue; }
      for (const part of parts) {
        const count = (details[part] ?? 0) - (part === "cache_write" ? details.cache_write_1h ?? 0 : 0);
        if (count) { rest -= count; add(part,count); }
      }
      if (rest < 0) return unknown("inconsistent_" + component);
      if (rest || component === "input" && !details.input) add(component,rest);
    }
  }
  const complete = !missing.size && !!breakdown.length;
  return { source:trace.protocol === "plugin" ? "plugin" : "custom", version:rate.version, currency:rate.currency, breakdown,
    missing:[...missing], above_input_tokens:tier?.above_input_tokens ?? null, rate_revision:revision,
    coverage:complete ? "full" : breakdown.length ? "partial" : "unknown",
    amount:complete ? Number(breakdown.reduce((sum,part) => sum + part.amount, 0).toPrecision(12)) : null };
}

// Match the host's denominator on the synthetic sample. Do not extrapolate
// missing cache counts or combine generated text and Jev requests.
function cacheSummary(rows) {
  const empty = () => ({ attempts:0, reported:0, input:0, cached_input:0, hit_ratio:null });
  const cache = { llm:empty(), jev:empty() };
  for (const { protocol, model_kind, ok, usage_details:d } of rows) {
    if (d.sent !== true || d.plugin || d.offline || ["mock","plugin"].includes(protocol)) continue;
    const group = protocol === "typesafe_jev" ? cache.jev :
      ["open_ai_compat","anthropic","gemini"].includes(protocol) && model_kind === "chat" ? cache.llm : undefined;
    if (!group) continue;
    group.attempts++;
    const writes = d.cache_write ?? 0, hour = d.cache_write_1h ?? 0;
    if (!ok || d.invalid_usage || !(d.http_status >= 200 && d.http_status < 300) || !Number.isSafeInteger(d.input) ||
      protocol === "anthropic" && !Number.isSafeInteger(d.cache_write) ||
      hour > writes || d.cache_write_5m !== undefined && hour + d.cache_write_5m !== writes ||
      !Number.isSafeInteger(d.cached_input) || d.input <= 0 || d.cached_input < 0 ||
      d.cached_input + writes > d.input || d.total != null &&
      (d.total < d.input || d.output != null && d.input + d.output !== d.total)) continue;
    group.reported++;
    group.input += d.input;
    group.cached_input += d.cached_input;
    group.hit_ratio = group.cached_input / group.input;
  }
  return cache;
}

export function createBillingMock(usage, getCatalog) {
  const run = randomUUID();
  let hours = 24;
  let rows = [];
  let revision = 1;
  let rates = [
    {provider_id:"anthropic_main", model_id:"claude_sonnet", currency:"USD", version:"demo-1", prices:{input:2,output:8,cached_input:0.2,cache_write:3}},
    {provider_id:"jev_main", model_id:"jev_latest", currency:"USD", version:"demo-1", prices:{input:0.1}},
  ];
  function prune() {
    const earliest = Date.now() - hours * 3600_000;
    rows = hours ? rows.filter(row => row.at_ms >= earliest).slice(0, 5000) : [];
  }
  function record(trace, sample = {}) {
    trace.attempt_id ??= randomUUID();
    trace.logical_id ??= randomUUID();
    if (!hours || rows.some(row => row.attempt_id === trace.attempt_id)) return;
    const { providers, models } = getCatalog();
    const model = models.find(item => item.id === trace.model_id && item.provider === trace.provider_id);
    const preset = providers.find(item => item.id === trace.provider_id)?.preset;
    const at_ms = sample.at_ms ?? Date.now();
    const details = { total: trace.usage_tokens, preset, remote_model: model?.remote_name, ...sample.details, ...trace.usage_details };
    const rate = rates.find(row => trace.provider_id === row.provider_id && trace.model_id === row.model_id);
    const cost = costFor(trace, details, rate, sample.receipt, revision);
    rows.unshift({ model_kind:model?.kind, ...trace, event_id: randomUUID(), run_id: run, at_ms, started_at_ms: at_ms - trace.latency_ms, usage_details: details, cost });
    prune();
  }
  const examples = [
    {input:1142, cached_input:342, cache_write:0, output:300}, {input:1800, output:267}, {input:506,output:0}, {input:2000, output:254},
    {input:680,output:0}, {input:650,output:112,reasoning:8},
  ];
  const request = randomUUID();
  usage.traces.forEach((trace, i) => {
    if (i >= 6) trace.logical_id = request;
    record(trace, {at_ms:Date.now() - (usage.traces.length - i) * 12000, details:{ ...examples[i], sent:trace.model_id !== null, http_status:trace.ok ? 200 : 500 },
      receipt:i === 1 ? { amount:0.0042, currency:"USD" } : undefined });
  });
  async function handler(c, path, body) {
    const invalid = () => c.json({errors:["无效的计费参数"]},422);
    if (path === "/api/v1/billing/rates") {
      if (c.req.method === "PUT") {
        if (body.revision !== revision) return c.json({errors:["费率已被修改"]},409);
        if (!Array.isArray(body.rates) || body.rates.length > 256 || !body.rates.every(validRate) ||
          new Set(body.rates.map(r => JSON.stringify([r.provider_id,r.model_id]))).size !== body.rates.length) return invalid();
        rates = structuredClone(body.rates);
        revision++;
      }
      return c.json({revision, rates, support});
    }
    if (path !== "/api/v1/billing/query") return;
    const {limit=100, cursor} = body;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return invalid();
    prune();
    const filtered = rows.filter(row => ["logical_id","attempt_id","provider_id","model_id","task_id","arena_key","wave_id","run_id"]
      .every(key => body[key] === undefined || body[key] === row[key]) &&
      (body.from_ms === undefined || row.at_ms >= body.from_ms) && (body.to_ms === undefined || row.at_ms <= body.to_ms));
    const start = cursor === undefined ? 0 : filtered.findIndex(row => cursor === row.attempt_id) + 1;
    if (cursor !== undefined && !start) return invalid();
    const attempts = filtered.slice(start, start + limit);
    const totals = Object.create(null);
    const provider_totals = Object.create(null), estimated_totals = Object.create(null), plugin_totals = Object.create(null);
    let priced = 0, unknown = 0, offline = 0;
    for (const {cost} of filtered) {
      if (cost.coverage === "full") {
        totals[cost.currency] = (totals[cost.currency] ?? 0) + cost.amount;
        const source = cost.source === "provider" ? provider_totals : cost.source === "plugin" ? plugin_totals : estimated_totals;
        source[cost.currency] = (source[cost.currency] ?? 0) + cost.amount;
        priced++;
      } else if (cost.coverage !== "offline") unknown++;
      else offline++;
    }
    return c.json({attempts, summary:{cache:cacheSummary(filtered),attempts:filtered.length,priced,unknown,totals,offline,provider_totals,estimated_totals,plugin_totals},
      next_cursor:start+limit < filtered.length ? attempts.at(-1).attempt_id : null, gaps:hours ? [] : ["disabled"]});
  }
  handler.record = record;
  handler.retention = value => { hours = value; prune(); };
  return handler;
}

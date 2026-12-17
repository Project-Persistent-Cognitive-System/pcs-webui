import { z } from "zod";

// Monetary arithmetic stays in integer units. No conversion or tariff inference in the browser.
export type ChargeStatus = "reported" | "estimated" | "unknown" | "offline" | "partial" | "plugin";
export type Attempt = {
  attempt_id: string;
  logical_id?: string;
  at: number;
  provider_id: string;
  model_id: string;
  remote_name?: string;
  instance?: string;
  role?: string;
  ok?: boolean;
  status: ChargeStatus;
  currency?: string;
  amount?: string;
  source?: string;
  version?: string;
  reason?: string;
  details: { label: string; value: string }[];
};

export const chargeNames: Record<ChargeStatus, string> = {
  reported: "平台扣款", estimated: "估算", unknown: "费用未知", offline: "离线", partial: "部分计价", plugin: "插件自报",
};

export const unitLabels: Record<string,string> = {
  input: "输入", output: "输出", cached_input: "缓存读取", cache_write: "缓存写入", reasoning: "推理",
  cache_write_1h: "缓存写入（1 小时）", audio_input: "音频输入", audio_output: "音频输出",
  image_input: "图像输入", video_input: "视频输入", audio_seconds: "音频时长",
};

const decimalFormat = new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 15 });
export function decimalAmount(value: number) {
  return decimalFormat.format(value);
}

export function money(value: string, currency: string) {
  const [integer, fraction = ""] = value.split(".");
  const digits = fraction.replace(/0+$/, "").padEnd(2, "0");
  return currency + " " + integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + digits;
}

function combine(values: string[]) {
  const scale = Math.max(0, ...values.map(value => (value.split(".")[1] ?? "").length));
  const sum = values.reduce((total, value) => {
    const [integer, fraction = ""] = value.split(".");
    return total + BigInt(integer + fraction.padEnd(scale, "0"));
  }, 0n);
  const digits = String(sum).padStart(scale + 1, "0");
  return scale ? digits.slice(0, -scale) + "." + digits.slice(-scale) : digits;
}

export function summarizeCharges(rows: Attempt[]) {
  const reported = new Map<string, string[]>();
  const estimated = new Map<string, string[]>();
  const plugin = new Map<string, string[]>();
  let unknown = 0;
  let offline = 0;
  let measured = 0;
  for (const row of rows) {
    if (row.status === "offline") { offline++; continue; }
    const { amount, currency } = row;
    if (!["reported","estimated","plugin"].includes(row.status) || !currency || !amount || !/^\d+(\.\d+)?$/.test(amount)) { unknown++; continue; }
    const category = row.status === "reported" ? reported : row.status === "plugin" ? plugin : estimated;
    if (!category.has(currency)) category.set(currency, []);
    category.get(currency)!.push(amount);
    measured++;
  }
  function totals(map: Map<string, string[]>) {
    return Array.from(map, ([currency, values]) => money(combine(values), currency));
  }
  return { reported: totals(reported), estimated: totals(estimated), plugin:totals(plugin), unknown, offline, measured };
}

// Pagination boundaries can overlap while the stream is active. Logical requests may
// contain retries, so only physical attempt identities are safe for deduplication.
export function distinctAttempts(pages: { rows: Attempt[] }[]) {
  const seen = new Map<string, Attempt>();
  for (const page of pages) {
    for (const row of page.rows) if (!seen.has(row.attempt_id)) seen.set(row.attempt_id, row);
  }
  return [...seen.values()];
}

const price = z.number().nonnegative();
const values = z.record(z.string(), price);
const count = z.number().int().nonnegative();
const tier = z.object({ above_input_tokens: count, prices: values });
const rate = z.object({ provider_id: z.string(), model_id: z.string(), currency: z.string(),
  version: z.string(), prices: values, tiers: z.array(tier).optional() });
const support = z.object({preset:z.string(),status:z.string(),url:z.string().nullable(),notes:z.string()});
export const ratesSchema = z.object({ revision:count, rates:z.array(rate), support:z.array(support) });
export type Rate = z.infer<typeof rate>;
export type RateBook = z.infer<typeof ratesSchema>;

const fields = z.record(z.string(), z.unknown());
const attempt = z.object({
  event_id:z.string(), run_id:z.string(), attempt_id:z.string().min(1), at_ms:count,
  instance:z.string().nullish(), arena_key:z.string().nullish(), protocol:z.string().nullish(),
  logical_id:z.string().nullish(), provider_id:z.string().nullish(), model_id:z.string().nullish(),
  task_role:z.string().nullish(), ok:z.boolean().nullish(), usage_tokens:count.nullish(),
  usage_details:fields.nullish(), fallback_index:count.nullish(), latency_ms:count.nullish(),
  cost:z.object({ amount:price.nullable(), currency:z.string().nullable(), version:z.string().nullable(),
    source:z.enum(["provider","official","custom","plugin","unknown","offline"]),
    coverage:z.enum(["full","partial","unknown","offline"]), breakdown:z.array(fields),
    missing:z.array(z.string()).optional(), above_input_tokens:count.nullish(), rate_revision:count.nullish(), reason:z.string().optional() }),
});
const cacheReceipts = z.object({
  attempts: count, reported: count, input: count, cached_input: count, hit_ratio: z.number().min(0).max(1).nullable(),
}).refine(group => group.reported <= group.attempts && group.cached_input <= group.input &&
  (group.reported === 0 ? group.input === 0 && group.hit_ratio === null :
    group.input > 0 && group.hit_ratio !== null && Math.abs(group.hit_ratio - group.cached_input / group.input) < 1e-6));
const cache = z.object({ llm: cacheReceipts, jev: cacheReceipts });
export type CacheReceipts = z.infer<typeof cache>;

export const costSchema = z.object({ attempts:z.array(attempt), next_cursor:z.string().nullable(), gaps:z.array(z.string()),
  summary:z.object({ cache:cache.optional().catch(undefined), attempts:count, priced:count, unknown:count, totals:values, offline:count.optional(),
    provider_totals:values.optional(), estimated_totals:values.optional(), plugin_totals:values.optional() }) });

export function fullSummary(summary: z.infer<typeof costSchema>["summary"]) {
  if (!summary.provider_totals || !summary.estimated_totals || !summary.plugin_totals || summary.offline === undefined) return;
  function totals(values:Record<string,number>) {
    return Object.entries(values).map(([currency,amount]) => money(decimalAmount(amount),currency));
  }
  return {reported:totals(summary.provider_totals),estimated:totals(summary.estimated_totals),
    plugin:totals(summary.plugin_totals),unknown:summary.unknown,measured:summary.priced,offline:summary.offline};
}

const reasons = new Map([
  ["not_dispatched","调用未发送。"],["incomplete_usage","流式调用中断或用量回执不完整。"],
  ["no_verified_rate","无法匹配已核验的官方费率。"],["no_rate","未匹配到适用费率。"],
  ["missing_tier_input","缺少输入总量，无法判断适用阶梯。"],["inconsistent_total","总用量与输入、输出分项不符。"],
  ["inconsistent_cache","缓存写入与时长分项不符。"],["overlapping_modalities","缓存命中与媒体用量可能重叠，无法拆分。"],
  ["inconsistent_input","输入分项超出总量。"],["inconsistent_output","输出分项超出总量。"],["unexpected_output","嵌入请求返回了意外的输出用量。"],
]);

const sources = { provider:"平台回执", official:"官方费率", custom:"自定义费率", plugin:"插件自报", unknown:"未知", offline:"离线" };
export function normalizeAttempt(row: z.infer<typeof attempt>): Attempt {
  const { cost, usage_details: usage } = row;
  const amount = cost.amount !== null && cost.currency ? decimalAmount(cost.amount) : undefined;
  let status: ChargeStatus = "unknown";
  if (cost.coverage === "offline" || cost.source === "offline") status = "offline";
  else if (cost.coverage === "partial") status = "partial";
  else if (cost.coverage === "full" && amount !== undefined) {
    if (cost.source === "provider") status = "reported";
    else if (cost.source === "plugin") status = "plugin";
    else if (cost.source === "official" || cost.source === "custom") status = "estimated";
  }
  const details: Attempt["details"] = [];
  if (row.instance) details.push({label:"插件实例",value:row.instance});
  if (row.arena_key) details.push({label:"场域",value:row.arena_key});
  if (row.protocol) details.push({label:"协议",value:row.protocol});
  if (typeof usage?.units === "number" && usage?.audio_seconds == null) details.push({label:"插件自报量",value:decimalAmount(usage.units)});
  if (typeof usage?.cost_in_usd_ticks === "number" && cost.source === "provider") details.push({label:"原始回执",value:usage.cost_in_usd_ticks + " ticks"});
  if (cost.rate_revision != null) details.push({label:"费率表版本", value:String(cost.rate_revision)});
  if (cost.above_input_tokens != null) details.push({label:"命中阶梯",value:"输入超过 " + cost.above_input_tokens + " Token"});
  if (cost.missing?.length) details.push({label:"缺少用量或单价",value:cost.missing.map(k => unitLabels[k] ?? k).join("、")});
  if (typeof usage?.official_endpoint === "boolean") details.push({label:"官方端点匹配",value:usage.official_endpoint ? "是" : "否"});
  const total = usage?.total ?? row.usage_tokens;
  if (typeof total === "number") details.push({label:"总 Token", value:total.toLocaleString("zh-CN")});
  for (const [key,label] of Object.entries(unitLabels)) {
    const value = usage?.[key];
    if (typeof value === "number") details.push({label, value:decimalAmount(value) + (key === "audio_seconds" ? " 秒" : " Token")});
  }
  if (row.latency_ms != null) details.push({label:"耗时",value:row.latency_ms + " ms"});
  if (row.fallback_index) details.push({label:"回退序号",value:String(row.fallback_index)});
  for (const [index, item] of cost.breakdown.entries()) {
    const key = String(item.key ?? item.component ?? item.kind ?? "");
    const unit = key === "audio_seconds" ? "秒" : "百万 Token";
    const rate = item.price ?? item.rate;
    const parts = [];
    if (typeof item.quantity === "number") parts.push(decimalAmount(item.quantity) + (key === "audio_seconds" ? " 秒" : " Token"));
    if (typeof rate === "number") parts.push(decimalAmount(rate) + " / " + unit);
    if (typeof item.amount === "number" && cost.currency) parts.push(money(decimalAmount(item.amount), cost.currency));
    if (parts.length) details.push({label:key === "provider_charge" ? "回执金额" : (unitLabels[key] || "分项 " + (index+1)) + "费用", value:parts.join(" · ")});
  }
  return {
    attempt_id: row.attempt_id, logical_id:row.logical_id ?? undefined, at:row.at_ms, role:row.task_role ?? undefined,
    model_id:row.model_id ?? "", provider_id:row.provider_id ?? "", ok:row.ok ?? undefined, status, details,
    remote_name:typeof usage?.remote_model === "string" ? usage.remote_model : undefined, instance:row.instance ?? undefined,
    currency:cost.currency ?? undefined, amount:status === "unknown" || status === "offline" ? undefined : amount,
    source:sources[cost.source], version:cost.version ?? undefined,
    reason:status === "partial" ? "仅部分用量能匹配费率，已知小计未纳入合计。" :
      status === "unknown" ? reasons.get(cost.reason ?? "") ?? "缺少完整的计费依据，无法确认本次费用。" :
      status === "plugin" ? "插件自报的用量或费用未经平台核验，单独展示。" : undefined,
  };
}

export type RateDraft = {
  currency: string; version: string; prices: Record<string,string>;
  tiers: { threshold: string; prices: Record<string,string> }[];
};

export function editRate(rate?: Rate): RateDraft {
  function strings(prices: Record<string,number>) {
    return Object.fromEntries(Object.entries(prices).map(([key,value]) => [key, decimalAmount(value)]));
  }
  return {
    currency:rate?.currency ?? "", version:rate?.version ?? "", prices:strings(rate?.prices ?? {}),
    tiers:rate?.tiers?.map(t => ({threshold:String(t.above_input_tokens), prices:strings(t.prices)})) ?? [],
  };
}

export function parseRate(draft: RateDraft, provider_id: string, model_id: string): Rate {
  const { currency, version } = draft;
  if ([provider_id,model_id].some(id => !id || id !== id.trim() || new TextEncoder().encode(id).length > 192 || /[\x00-\x1f\x7f]/.test(id))) {
    throw new Error("请填写有效的供应商与模型标识，最多各 192 字节。");
  }
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("请填写三位大写字母的币种代码，例如 CNY 或 USD。");
  if (!version.trim() || new TextEncoder().encode(version.trim()).length > 192 || /[\x00-\x1f\x7f]/.test(version)) {
    throw new Error("请填写有效的费率版本，最多 192 字节。");
  }
  function parsePrices(fields: Record<string,string>, label: string) {
    const result: Record<string,number> = {};
    for (const [key,value] of Object.entries(fields)) {
      if (!value.trim()) continue;
      const amount = Number(value);
      if (!Object.hasOwn(unitLabels,key) || !/^(?:\d+\.?\d*|\.\d+)$/.test(value.trim()) || !(amount >= 0 && amount <= 1e9) ||
          (amount === 0 && /[1-9]/.test(value))) throw new Error(label + "的「" + (unitLabels[key] ?? key) + "」须为 0 到 10 亿之间的十进制数。");
      result[key] = amount;
    }
    if (!Object.keys(result).length) throw new Error(label + "至少需填写一项单价。");
    return result;
  }
  const prices = parsePrices(draft.prices, "基础费率");
  if (draft.tiers.length > 16) throw new Error("最多可设置 16 个阶梯。");
  let last = -1;
  const tiers = draft.tiers.map(({threshold,prices}, i) => {
    const above_input_tokens = Number(threshold);
    if (!/^\d+$/.test(threshold.trim()) || !Number.isSafeInteger(above_input_tokens) || above_input_tokens <= last) {
      throw new Error("请按递增顺序填写各阶梯的输入阈值，使用非负整数。");
    }
    last = above_input_tokens;
    return {above_input_tokens,prices:parsePrices(prices, "阶梯 " + (i+1))};
  });
  return {provider_id,model_id,currency,version:version.trim(),prices,tiers};
}

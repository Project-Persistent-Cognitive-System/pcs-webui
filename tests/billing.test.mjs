import assert from "node:assert/strict";
import test from "node:test";
import { costSchema, decimalAmount, distinctAttempts, editRate, fullSummary, money, normalizeAttempt, parseRate, ratesSchema, summarizeCharges } from "../src/billing-data.ts";
import { createBillingMock } from "../server/mock-billing.mjs";
import { createUsage } from "../server/mock-usage.mjs";
import { initialConfig } from "../server/mock-data.mjs";

function fixture() {
  const usage = createUsage();
  const config = initialConfig();
  const handler = createBillingMock(usage, () => config.models);
  const ask = (path,method,body = {}) => handler({req:{method},json:(data,status=200) => ({data,status})},"/api/v1/billing/" + path, body);
  return {
    usage,handler,
    query:async body => costSchema.parse((await ask("query","POST",body)).data),
    get:async () => ratesSchema.parse((await ask("rates","GET")).data),
    put:body => ask("rates","PUT",body),
  };
}

test("金额保留微小扣费和真实的零，分开汇总币种、回执、估算与插件", () => {
  assert.equal(money(decimalAmount(1e-10),"USD"),"USD 0.0000000001");
  assert.equal(money("0","USD"),"USD 0.00");
  const rows = [
    ["reported","USD","0.1"],["reported","USD","0.2"],["reported","CNY","0"],
    ["estimated","USD","0.5"],["plugin","USD","0.002"],["unknown"],["partial","USD","12"],["offline"],
  ].map(([status,currency,amount]) => ({status,currency,amount}));
  assert.deepEqual(summarizeCharges(rows),{
    reported:["USD 0.30","CNY 0.00"],estimated:["USD 0.50"],plugin:["USD 0.002"],unknown:2,offline:1,measured:5,
  });
});

test("编辑费率保留分项和空值，拒绝越界单价及乱序阶梯", () => {
  const draft = editRate({currency:"USD", version:"initial", prices:{input:0,cache_write_1h:1.25,video_input:5},tiers:[{above_input_tokens:500,prices:{input:4}}]});
  const parse = () => parseRate(draft,"provider","model");
  draft.prices.audio_seconds = "";
  assert.deepEqual(parse().prices,{input:0,cache_write_1h:1.25,video_input:5});
  for (const bad of ["-1","0x42","1e5","1000000001","NaN"]) {
    draft.prices.audio_seconds = bad;
    assert.throws(parse,/十进制数/);
  }
  draft.prices.audio_seconds = "0.000003";
  draft.tiers.push({threshold:"499",prices:{output:"0.12"}});
  assert.throws(parse,/递增/);
  draft.tiers[1].threshold = "501";
  assert.equal(parse().tiers[1].prices.output,0.12);
  draft.tiers[1].prices.output = " ";
  assert.throws(parse,/至少/);
});

test("物理尝试只按 attempt_id 去重，逻辑回退不重复合并，摘要覆盖所有分页", async () => {
  const { query,usage } = fixture();
  const initial = await query({limit:1});
  assert.equal(initial.attempts.length,1);
  assert.equal(initial.summary.attempts,8);
  assert.equal(initial.attempts[0].cost.coverage,"offline");
  const next = await query({cursor:initial.next_cursor});
  const rows = distinctAttempts([initial,next,next].map(page => ({rows:page.attempts.map(normalizeAttempt)})));
  assert.equal(rows.length,8);
  assert.deepEqual(summarizeCharges(rows), fullSummary(initial.summary));
  assert.equal(rows.find(row => row.status === "reported").amount,"0.0042");
  assert.equal(rows.find(row => row.status === "partial").amount,undefined);
  assert.equal((await query({logical_id:usage.traces.at(-1).logical_id})).attempts.length,2);
});

test("费率乐观锁和计费快照相互独立，缓存只计一次，使用严格超过阈值的阶梯", async () => {
  const {handler,query,get,put} = fixture();
  const {revision,rates,support} = await get();
  assert.equal(support.length,20);
  const history = await query();
  const rate = {provider_id:"openai_main",model_id:"gpt4o",currency:"CNY",version:"custom-2",
    prices:{input:10,cached_input:1,output:20},tiers:[{above_input_tokens:1000,prices:{input:20,cached_input:2,output:25}}]};
  assert.equal((await put({revision,rates:[rate,rate]})).status,422);
  assert.equal((await put({revision,rates:[...rates,rate]})).status,200);
  assert.equal((await put({revision,rates:[]})).status,409);
  assert.deepEqual(await query(),history);
  for (const input of [1000,1001]) {
    handler.record({model_id:"gpt4o",provider_id:"openai_main",protocol:"open_ai_compat",
      usage_details:{input,cached_input:100,output:20},usage_tokens:input+20,latency_ms:10});
  }
  const [tier,base,old] = (await query({model_id:"gpt4o"})).attempts;
  assert.equal(base.cost.amount,0.0095);
  assert.equal(tier.cost.amount,0.01872);
  assert.equal(tier.cost.rate_revision,revision+1);
  assert.equal(tier.cost.above_input_tokens,1000);
  assert.equal(old.cost.source,"provider");
  assert.equal(old.cost.currency,"USD");
  handler.retention(0);
  assert.deepEqual((await query()).gaps,["disabled"]);
  handler.retention(24);
  assert.equal((await query()).summary.attempts,0);
  assert.equal((await get()).revision,revision+1);
});

test("缓存占比按输入量加权，排除不可靠用量，区分旧宿主、未报和零命中", async () => {
  const { handler, query } = fixture();
  const first = await query({limit:1});
  assert.deepEqual(first.summary.cache.jev, { attempts:2, reported:0, input:0, cached_input:0, hit_ratio:null });
  assert.deepEqual(first.summary.cache.llm, { attempts:5, reported:1, input:1142, cached_input:342, hit_ratio:342/1142 });
  const sample = { protocol:"typesafe_jev", provider_id:"jev_main", model_id:"jev_latest", ok:true, latency_ms:4 };
  const details = { input:50, cached_input:0, sent:true, http_status:200 };
  handler.record({ ...sample, usage_details:details });
  assert.equal((await query()).summary.cache.jev.hit_ratio,0);
  for (const delta of [{input:30,cached_input:20},{http_status:429},{sent:false},{invalid_usage:true},{cached_input:51},{total:3}]) {
    handler.record({ ...sample, usage_details:{ ...details, ...delta } });
  }
  assert.deepEqual((await query({limit:1})).summary.cache.jev, { attempts:8, reported:2, input:80, cached_input:20, hit_ratio:0.25 });
  delete first.summary.cache;
  assert.equal(costSchema.parse(first).summary.cache,undefined);
});

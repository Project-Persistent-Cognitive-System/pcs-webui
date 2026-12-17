import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../server/runtime.mjs";
import { changedSettings, fieldError, fieldsOf, pluginCatalog, pluginDefaults, pluginSettingsSchema,
  settingsPayload, updateField } from "../src/plugin-schema.ts";

const origin = "http://127.0.0.1:18806";
function gateway() {
  const app = createApp({mode:"mock",port:18806,upstream:new URL(origin),dist:"dist"});
  return (path, method = "GET", body, auth = true) => app.request(origin + "/api/v1/" + path,{
    method, headers:{Host:new URL(origin).host, Origin:origin, "Content-Type":"application/json",
      ...(auth ? {Authorization:"Bearer pcs-demo"} : {})},
    body:body === undefined ? undefined : JSON.stringify(body),
  });
}
const path = "plugins/instances/studio/";
const load = async (get, id) => pluginSettingsSchema.parse(await (await get("plugins/instances/"+id+"/settings")).json());

test("plugin gateway rejects invalid operations, paths, query strings, oversized secrets and anonymous reads",async () => {
  const get = gateway();
  assert.equal((await get("plugins/instances","GET",undefined,false)).status,401);
  for(const [route, method] of [[path+"settings?key=a","GET"],[path+"credentials","GET"],[path+"settings","POST"],
    ["plugins/instances/studio%2Fother/settings","GET"],["plugins/instances","PUT"],["plugins/install","POST"],
    ["billing/rates?key=a","GET"],["telemetry/query","GET"],["memory/episodes/other/revisions","POST"]]) {
    assert.equal((await get(route,method)).status,404);
  }
  assert.equal((await get(path+"credentials","POST",{value:"x".repeat(135000)})).status,413);
});

test("declarations resolve dependencies in order, isolate catalogs and reject broken schemas",async () => {
  const doc = await load(gateway(),"digest");
  const fields = fieldsOf(doc);
  const byKey = k => fields.find(f => f.key === k);
  let draft = updateField(doc,pluginDefaults(doc),"published",true);
  draft = updateField(doc,draft,"provider","openai_main");
  assert.deepEqual(pluginCatalog(doc,byKey("fallback"),draft).models.map(m=>m.id),["local-fast","local-long"]);
  assert.ok(pluginCatalog(doc,byKey("model"),draft).models.every(m=>m.provider === "openai_main"));
  assert.ok(fieldError(doc,byKey("chain"),{...draft,chain:["gpt4o","gpt4o"]}));
  assert.ok(fieldError(doc,byKey("chain"),{...draft,chain:["local-fast"]}));
  assert.ok(fieldError(doc,byKey("generation"),{...draft,generation:{top_p:1.01}}));
  assert.ok(fieldError(doc,byKey("generation"),{...draft,generation:{seed:0.5}}));
  assert.equal(fieldError(doc,byKey("generation"),{...draft,generation:{temperature:0,top_p:1}}),undefined);
  draft = updateField(doc,{...draft,model:"gpt4o"},"provider","gemini_main");
  assert.equal(draft.model,undefined);
  assert.ok(fieldError(doc,byKey("model"),draft));
  const malformed = structuredClone(doc);
  fieldsOf(malformed).find(f=>f.key==="model").provider_field="missing";
  assert.equal(pluginSettingsSchema.safeParse(malformed).success,false);
  const duplicate = structuredClone(doc);
  fieldsOf(duplicate)[1].key = fieldsOf(duplicate)[0].key;
  assert.equal(pluginSettingsSchema.safeParse(duplicate).success,false);
});

test("voice settings omit hidden values, require new credentials on changes and never echo private bytes",async () => {
  const get = gateway();
  const doc = await load(get,"studio");
  const secret = "synthetic-only-secret";
  const reply = await (await get(path+"credentials","POST",{field:"credential_file",revision:doc.revision,value:secret})).json();
  assert.equal(reply.configured,true);
  assert.ok(!JSON.stringify(reply).includes(secret));
  const live = updateField(doc,pluginDefaults(doc),"provider","gpt-live");
  assert.equal(live.voice,"marin");
  live.credential_file=reply.reference;
  const switched = updateField(doc,live,"provider","moss-live");
  assert.equal(switched.credential_file,undefined);
  assert.equal(switched.voice,undefined);
  assert.equal(changedSettings(doc,live).some(f=>f.key==="credential_file"),true);
  const offline = updateField(doc,live,"provider","replay-moss");
  assert.deepEqual(settingsPayload(doc,{...offline,unauthorized:"extra",credential_file:reply.reference}),{provider:"replay-moss"});
  const draft={revision:doc.revision,settings:{provider:"replay-gpt"}};
  assert.equal((await get(path+"settings","PUT",draft)).status,422);
  assert.equal((await get(path+"settings","PUT",{...draft,confirm:true})).status,200);
  assert.equal((await get(path+"settings/validate","POST",draft)).status,409);
});

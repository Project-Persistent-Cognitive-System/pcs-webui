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

test("connector routes keep the instance, verb, authority and private session separate", async () => {
  const get = gateway();
  const root = "plugins/instances/chat/";
  for (const [suffix,method] of [["status","PUT"],["status?leak=yes","GET"],["access","GET"],
    ["interactions","GET"],["interactions/abc","PUT"],["interactions/abc/other","POST"],
    ["interactions/abc/respond","DELETE"],["interactions/a%2Fb","GET"],["access/more","PUT"]]) {
    assert.equal((await get(root+suffix,method)).status,404);
  }
  for (const [suffix,method] of [["status","GET"],["access","PUT"],["interactions","POST"],
    ["interactions/abc","GET"],["interactions/abc","DELETE"],["interactions/abc/respond","POST"]]) {
    assert.equal((await get(root+suffix,method,undefined,false)).status,401);
  }
  const status = async () => (await get(root+"status")).json();
  const {generation} = await status();
  assert.equal((await get(root+"interactions","POST",{generation:"old",kind:"login"})).status,409);
  const response = await get(root+"interactions","POST",{generation,kind:"login"});
  assert.equal(response.headers.get("cache-control"),"no-store");
  const login = await response.json();
  assert.ok(login.qr_png && login.expires_ms > Date.now());
  assert.ok(!JSON.stringify(await status()).includes(login.qr_png));
  const session = root+"interactions/"+login.session;
  assert.equal((await get(path+"interactions/"+login.session)).status,404);
  assert.equal((await get(session+"/respond","POST",{generation:"old",action:"cancel"})).status,409);
  for (const state of ["waiting","waiting","scanned","online"]) {
    const update = await (await get(session)).json();
    assert.equal(update.state,state);
    assert.equal(Boolean(update.qr_png),state === "waiting");
  }
  assert.equal((await get(session,"DELETE",{})).status,204);
  assert.equal((await get(session)).status,404);
  const {peers,revision,state} = await status();
  assert.equal(state,"online");
  const save = (rows,voice=null) => get(root+"access","PUT",{generation,revision,peers:rows,voice});
  assert.equal((await save(peers.slice(1))).status,422);
  assert.equal((await save(peers,"missing")).status,422);
  assert.equal((await save(peers.map(p => ({...p,dial:true})))).status,422);
  const saved = await (await save(peers.map(p => ({...p,reply:p.id==="p2"})),"studio")).json();
  assert.equal(saved.revision,revision+1);
  assert.deepEqual(saved.peers.filter(p=>p.reply).map(p=>p.id),["p2"]);
  assert.equal((await save(peers)).status,409);
  assert.deepEqual(await status(),saved);
});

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
  const gpt = fieldsOf(doc).find(f => f.key === "voice");
  const options = doc.settings_schema.properties.voice.enum;
  assert.ok(options.length > 32);
  assert.ok(options.includes("bailin") && options.includes("tanyang"));
  for (const voice of options) assert.equal(fieldError(doc,gpt,{...live,voice}),undefined);
  assert.ok(fieldError(doc,gpt,{...live,voice:"unknown-voice"}));
  const switched = updateField(doc,{...live,gpt_voice_id:"voice_example"},"provider","moss-live");
  assert.equal(switched.credential_file,undefined);
  assert.equal(switched.voice,undefined);
  assert.equal(switched.gpt_voice_id,undefined);
  assert.equal(switched.moss_voice,"服务默认");
  const back = updateField(doc,{...switched,moss_voice:"暖暖",moss_voice_id:"example"},"provider","gpt-live");
  assert.equal(back.voice,"marin");
  assert.equal(back.moss_voice,undefined);
  assert.equal(back.moss_voice_id,undefined);
  assert.equal(changedSettings(doc,live).some(f=>f.key==="credential_file"),true);
  const offline = updateField(doc,live,"provider","replay-moss");
  assert.deepEqual(settingsPayload(doc,{...offline,unauthorized:"extra",credential_file:reply.reference,
    voice:"bailin",gpt_voice_id:"hidden"}),{provider:"replay-moss",realtime:false,moss_voice:"服务默认"});
  const draft={revision:doc.revision,settings:{provider:"replay-gpt"}};
  assert.equal((await get(path+"settings","PUT",draft)).status,422);
  assert.equal((await get(path+"settings","PUT",{...draft,confirm:true})).status,200);
  assert.equal((await get(path+"settings/validate","POST",draft)).status,409);
});

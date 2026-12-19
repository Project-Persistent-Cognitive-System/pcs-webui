import { createHash, randomUUID } from "node:crypto";
import voice from "./voice-manifest.json" with { type: "json" };
import { createConnectionMock } from "./mock-connection.mjs";

// Exercise the same schema as the packaged voice plugin plus an independent AI catalog.
const assistant = {
  id: "summarizer", version: "1.0",
  settings_schema: {
    type: "object", required: ["provider", "model", "chain"],
    properties: {
      published: {type:"boolean", default:false}, enabled: {type:"boolean", default:true}, title: {type:"string", maxLength:48},
      provider:{type:"string"}, model:{type:"string"}, chain:{type:"array"},
      generation:{type:"object"}, formats:{type:"array", enum:["text","image","audio"]},
      fallback:{type:"array"}, price:{type:"string", enum:["standard","batch"]},
    },
  },
  ui_schema: {
    catalog: {providers:[{id:"local",label:"插件本地推理"}], models:[
      {id:"local-fast",provider:"local",kind:"chat",label:"本地快速摘要"},
      {id:"local-long",provider:"local",kind:"chat",label:"本地长文摘要"},
    ]},
    pages:[
      {id:"models",title:"模型与路由",groups:[
        {title:"摘要模型",fields:[
          {key:"published",label:"引用 PCS 已发布目录",widget:"switch",help:"开启后可选择供应商、首选模型和备用候选链。"},
          {key:"provider",label:"供应商",widget:"provider-picker",source:"pcs",visible_if:{field:"published",equals:true}},
          {key:"model",label:"首选模型",widget:"model-picker",source:"pcs",visible_if:{field:"published",equals:true},provider_field:"provider"},
          {key:"chain",label:"备用候选链",widget:"route-editor",source:"pcs",visible_if:{field:"published",equals:true},help:"按顺序尝试。引用不会授予 PCS 密钥或调用权限。"},
        ]},
        {title:"插件专属目录",fields:[{key:"fallback",label:"本地候选链",widget:"route-editor",source:"private"}]},
      ]},
      {id:"generation",title:"生成选项",groups:[{title:"摘要设置",fields:[
        {key:"title",label:"摘要标题",widget:"text"},{key:"price",label:"计价方案",widget:"pricing-profile"},
        {key:"formats",label:"输入模态",widget:"modality-selector"},
        {key:"generation",label:"生成参数",widget:"generation-parameters"},
        {key:"enabled",label:"启用摘要",widget:"switch"},
      ]}]},
    ],
  },
};

export function createPluginMock(getModels) {
  const instances = new Map([
    ["studio",{manifest:voice,arena:"private",generation:"019b6000-1000-7000-8000-000000000003",settings:{provider:"replay-moss"}}],
    ["digest",{manifest:assistant,arena:"group",generation:randomUUID(),settings:{title:"每日摘要",published:false,
      fallback:["local-fast","local-long"],formats:["text"],generation:{temperature:0.5},price:"standard"}}],
    ["chat",{manifest:{id:"demo-connector",version:"1.0"},arena:"private",generation:randomUUID()}],
  ]);
  const connection = createConnectionMock(instances.get("chat").generation, ["studio"]);
  const refs = new Map();
  function describe(instance, item) {
    return {instance,id:item.manifest.id,arena:item.arena,version:item.manifest.version,generation:item.generation,state:"active",configurable:Boolean(item.settings)};
  }
  function document(instance,item) {
    const {manifest,settings} = item;
    const current = getModels();
    const catalog = {providers:current.providers.map(({id,preset}) => ({id,label:id,preset})),
      models:current.models.map(({id,provider,kind}) => ({id,label:id,provider,kind})),private:manifest.ui_schema.catalog};
    const revision = createHash("sha256").update(JSON.stringify([item.generation,catalog])).digest("hex");
    return {...describe(instance,item),revision,settings,settings_schema:manifest.settings_schema,ui_schema:{pages:manifest.ui_schema.pages},catalog};
  }
  function handle(c,path,body) {
    if (path === "/api/v1/plugins/instances") return c.json({instances:Array.from(instances,([id,item]) => describe(id,item))});
    const [,instance,action] = path.match(/^\/api\/v1\/plugins\/instances\/([^/]+)\/(.+)$/) ?? [];
    const item = instances.get(instance);
    if (!item) return c.body(null,404);
    if (instance === "chat") return connection(c,action,body);
    if (action === "status") return c.json({generation:item.generation,state:"offline",features:[],
      peers:[],voices:[],voice:null,revision:0});
    if (action === "access" || action.startsWith("interactions")) return c.body(null,404);
    const doc = document(instance,item);
    if (c.req.method === "GET") return c.json(doc);
    if (body.revision !== doc.revision) return c.body(null,409);
    const reject = () => c.json({errors:["设置无效"]},422);
    if (action === "credentials" || action === "resources") {
      if (item.manifest !== voice) return reject();
      if (action === "credentials") {
        if (body.field !== "credential_file" || typeof body.value !== "string" || !body.value.trim() || Buffer.byteLength(body.value) > 4096) return reject();
      } else {
        if (body.field !== "input_pcm" || body.media_type !== "audio/pcm" || typeof body.data_base64 !== "string") return reject();
        const data = Buffer.from(body.data_base64,"base64");
        if (!data.length || data.length % 2 || data.length > 10*1024*1024 || data.toString("ascii",0,4) === "RIFF") return reject();
      }
      const reference = "pcs-ref:" + randomUUID();
      refs.set(reference,{instance,field:body.field});
      return c.json({reference,configured:true});
    }
    const next = body.settings;
    if (!next || typeof next !== "object" || Array.isArray(next) || Object.keys(next).some(k => !Object.hasOwn(doc.settings_schema.properties,k))) return reject();
    const errors = [];
    if (item.manifest === voice) {
      if (!doc.settings_schema.properties.provider.enum.includes(next.provider)) return reject();
      if (next.realtime !== undefined && typeof next.realtime !== "boolean") return reject();
      if (next.realtime && next.input_pcm !== undefined) errors.push("实时会话前请先解绑回放音频。");
      if (next.provider.endsWith("-live")) {
        for (const field of next.realtime ? ["credential_file"] : ["credential_file","input_pcm"]) {
          const ref = refs.get(next[field]);
          if (ref?.instance !== instance || ref.field !== field) errors.push(field === "input_pcm" ?
            "云端文件回放需要本实例托管的音频。" : "云端模式需要本实例托管的密钥。");
        }
        if (next.provider !== item.settings.provider && next.credential_file === item.settings.credential_file) errors.push("请为新供应商设置专用密钥。");
      }
    } else {
      const {models,private:local} = doc.catalog;
      const eligible = (id) => models.some(m => m.id === id);
      if (next.published && !models.some(m => m.provider === next.provider && m.id === next.model && eligible(m.id))) errors.push("请选择兼容模型。");
      if (next.published && (!Array.isArray(next.chain) || !next.chain.length || !next.chain.every(eligible) || new Set(next.chain).size !== next.chain.length)) errors.push("候选链无效。");
      if (next.fallback && (!Array.isArray(next.fallback) || !next.fallback.every(id => local.models.some(m => m.id === id)))) errors.push("本地候选链无效。");
    }
    const changes = ["将重新加载 " + instance + "，其他实例不受影响。"];
    if (next.provider !== item.settings.provider) changes.push("provider");
    if (action === "settings/validate") return c.json({valid:!errors.length,errors,changes,requires_confirmation:true});
    if (errors.length || body.confirm !== true) return reject();
    item.settings = next;
    item.generation = randomUUID();
    return c.json(document(instance,item));
  }
  handle.impacts = next => {
    const before = getModels();
    const impacts = [];
    for (const [instance, item] of instances) {
      const {settings,manifest} = item;
      if (!settings) continue;
      for (const f of manifest.ui_schema.pages.flatMap(page => page.groups.flatMap(group => group.fields))) {
        if (f.source !== "pcs" || !settings[f.key]) continue;
        const kind = f.widget === "provider-picker" ? "provider" : "model";
        const collection = kind + "s";
        for (const id of [settings[f.key]].flat()) {
          const existing = before[collection].find(entry => entry.id === id);
          const updated = next[collection].find(entry => entry.id === id);
          if (existing && JSON.stringify(updated) !== JSON.stringify(existing)) {
            impacts.push({instance,field:f.key,kind,id,change:updated ? "changed" : "removed"});
          }
        }
      }
    }
    if (!impacts.length) return {};
    const removed = impacts.some(item => item.change === "removed");
    const hash = createHash("sha256").update(JSON.stringify([next,impacts,Array.from(instances.values(),i => i.generation)])).digest("hex");
    return {plugin_impacts:impacts,...(removed ? {valid:false,errors:["插件仍在引用待移除的目录项。"]} : {plugin_confirmation:hash})};
  };
  handle.generation = () => instances.get("studio").generation;
  return handle;
}

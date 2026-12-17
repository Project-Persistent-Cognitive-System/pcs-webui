import { z } from "zod";

// Only the host supplies data. A manifest cannot register executable code, URLs or styles.
const instanceName = z.string().regex(/^[a-z][a-z0-9_-]{0,23}$/);
const key = z.string().min(1).max(128).refine(id => !["constructor","prototype","__proto__"].includes(id));
const label = z.string().min(1).max(512);
const instance = z.object({
  instance: instanceName, id: label, arena: label, version: z.string(), state: z.string(),
  generation: z.string().nullish(), configurable: z.boolean(),
});
export const instancesSchema = z.object({ instances: z.array(instance).max(128) });
export type PluginInstance = z.infer<typeof instance>;

const field = z.object({
  key, label, widget: key, help: z.string().max(2048).nullish(),
  source: z.enum(["pcs","private"]).nullish(), provider_field: key.nullish(),
  visible_if: z.object({ field: key, equals: z.unknown().optional(), in: z.array(z.unknown()).nullish() }).nullish(),
});
const property = z.object({
  type: z.string(), enum: z.array(z.string()).nullish(), minimum: z.number().nullish(),
  maximum: z.number().nullish(), maxLength: z.number().int().nonnegative().nullish(), default: z.unknown().optional(),
});
const provider = z.object({ id: key, label: z.string().optional(), preset: z.string().nullish() });
const model = provider.extend({provider: key, kind: z.string().optional()});
const catalog = z.object({ providers: z.array(provider), models: z.array(model) });
const page = z.object({ id: key, title: label, groups: z.array(z.object({
  title: z.string(), fields: z.array(field).max(128),
})).max(64) });

export const pluginSettingsSchema = z.object({
  instance: instanceName, revision: z.string().min(1), generation: z.string().nullish(), state: z.string(),
  settings: z.record(key, z.unknown()),
  settings_schema: z.object({type: z.literal("object"), properties: z.record(key, property), required: z.array(key)}),
  ui_schema: z.object({ pages: z.array(page).min(1).max(32) }),
  catalog: catalog.extend({private: catalog.nullish()}),
}).refine(doc => {
  const pages = doc.ui_schema.pages;
  const fields = pages.flatMap(p => p.groups.flatMap(group => group.fields));
  const seen = new Map<string,PluginField>();
  if (new Set(pages.map(p => p.id)).size !== pages.length || fields.length !== Object.keys(doc.settings_schema.properties).length) return false;
  for (const f of fields) {
    if (seen.has(f.key) || !Object.hasOwn(doc.settings_schema.properties,f.key)) return false;
    if (f.visible_if && !seen.has(f.visible_if.field)) return false;
    if (f.provider_field) {
      const owner = seen.get(f.provider_field);
      if (owner?.widget !== "provider-picker" || (owner.source ?? "pcs") !== (f.source ?? "pcs")) return false;
    }
    seen.set(f.key,f);
  }
  return doc.settings_schema.required.every(id => seen.has(id));
}, "设置声明与字段不匹配");
export const validationSchema = z.object({valid: z.boolean(), errors: z.array(z.string()), changes: z.array(z.string()), requires_confirmation: z.boolean()});
export const pluginResourceSchema = z.object({reference:z.string().min(1),configured:z.literal(true)});
export type PluginSettings = z.infer<typeof pluginSettingsSchema>;
export type PluginPreview = z.infer<typeof validationSchema>;
export type PluginField = z.infer<typeof field>;
export type PluginDraft = Record<string, unknown>;

export function fieldsOf(doc: PluginSettings) {
  return doc.ui_schema.pages.flatMap(p => p.groups.flatMap(g => g.fields));
}
export function visibleField(f: PluginField, values: PluginDraft) {
  const rule = f.visible_if;
  if (!rule) return true;
  const choice = values[rule.field];
  return rule.in ? rule.in.includes(choice) : Object.hasOwn(rule,"equals") && choice === rule.equals;
}
export function pluginCatalog(doc: PluginSettings, f: PluginField, values: PluginDraft) {
  const source = f.source === "private" ? doc.catalog.private : doc.catalog;
  const owner = f.provider_field ? values[f.provider_field] : undefined;
  return {
    providers: source?.providers ?? [],
    models: (source?.models ?? []).filter(model =>
      (!f.provider_field || owner === model.provider)),
  };
}

export function pluginDefaults(doc: PluginSettings) {
  const result:PluginDraft = {};
  for (const f of fieldsOf(doc)) {
    if (!visibleField(f, result)) continue;
    if (Object.hasOwn(doc.settings,f.key)) result[f.key] = doc.settings[f.key];
    const initial = doc.settings_schema.properties[f.key].default;
    if (result[f.key] === undefined && initial !== undefined && !["credential","media-resource"].includes(f.widget)) {
      result[f.key] = initial;
    }
  }
  return result;
}

export function changedSettings(doc: PluginSettings, draft: PluginDraft) {
  const base = settingsPayload(doc, pluginDefaults(doc));
  const next = settingsPayload(doc, draft);
  return fieldsOf(doc).filter(f => JSON.stringify(base[f.key]) !== JSON.stringify(next[f.key]));
}

// A field may only depend on earlier fields in the declaration. Never carry a secret to another provider.
export function updateField(doc: PluginSettings, values: PluginDraft, key: string, value: unknown) {
  if (values[key] === value) return values;
  const next = {...values, [key]:value};
  for (const f of fieldsOf(doc)) {
    if (f.widget === "credential" && (f.visible_if?.field === key || f.provider_field === key)) delete next[f.key];
    if (f.widget === "model-picker" && f.provider_field === key &&
      !pluginCatalog(doc,f,next).models.some(model => model.id === next[f.key])) delete next[f.key];
    if (!visibleField(f, next)) delete next[f.key];
    else if (!visibleField(f, values) && f.widget !== "credential" && f.widget !== "media-resource") {
      next[f.key] = doc.settings_schema.properties[f.key].default;
    }
  }
  return next;
}

// Only send declared, active values. The host preserves non-WebUI parameters.
export function settingsPayload(doc: PluginSettings, draft: PluginDraft) {
  const values:PluginDraft = {};
  for (const f of fieldsOf(doc)) {
    if (visibleField(f, values) && draft[f.key] !== undefined) values[f.key] = draft[f.key];
  }
  return values;
}

export function fieldError(doc: PluginSettings, f: PluginField, draft: PluginDraft): string | undefined {
  if (!visibleField(f, draft)) return;
  const v = draft[f.key];
  const prop = doc.settings_schema.properties[f.key];
  const required = doc.settings_schema.required.includes(f.key);
  if (v == null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length)) return required ? "请填写必填项" : undefined;
  if (Array.isArray(v) && (v.length > 32 || new Set(v).size !== v.length)) return "最多可选 32 项，不能重复";
  if (typeof v === "number") {
    if (!Number.isFinite(v) || (prop.type === "integer" && !Number.isInteger(v))) return "请输入有效的" + (prop.type === "integer" ? "整数" : "数值");
    if (prop.minimum != null && v < prop.minimum) return "不能低于 " + prop.minimum;
    if (prop.maximum != null && v > prop.maximum) return "不能超过 " + prop.maximum;
  }
  if (typeof v === "string" && prop.maxLength != null && Array.from(v).length > prop.maxLength) return "最多 " + prop.maxLength + " 个字符";
  if (prop.enum?.length && typeof v === "string" && !prop.enum.includes(v)) return "此选项已不可用";
  if (f.widget === "generation-parameters" && typeof v === "object") {
    const limits:Record<string,[number, number, boolean?]> = {temperature:[0,2], top_p:[0,1], presence_penalty:[-2,2],
      frequency_penalty:[-2,2], seed:[-2147483648,2147483647,true], max_tokens:[1,1048576,true],max_output_tokens:[1,1048576,true]};
    for (const [name, x] of Object.entries(v)) {
      if (!Object.hasOwn(limits,name)) continue;
      const [min,max,integer] = limits[name];
      if (typeof x !== "number" || !Number.isFinite(x) || x < min || x > max || (integer && !Number.isInteger(x))) return name + " 需在 " + min + " 至 " + max + " 之间" + (integer ? "，且为整数" : "");
    }
  }
  const { providers, models } = pluginCatalog(doc, f, draft);
  if (f.widget === "provider-picker" && !providers.some(p => p.id === v)) return "供应商 " + String(v) + " 已不可用，请重新选择";
  if (f.widget === "model-picker" && !models.some(m => m.id === v)) return "模型 " + String(v) + " 不可用，请重新选择";
  if (f.widget === "route-editor" && (!Array.isArray(v) || new Set(v).size !== v.length || v.some(id => !models.some(m => m.id === id)))) return "请检查候选模型的可用性与顺序";
}

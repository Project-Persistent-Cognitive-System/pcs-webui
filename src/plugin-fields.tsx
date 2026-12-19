import { Button, Chip, FieldError, Input, Label, NumberField, TextField, ToggleButton } from "@heroui/react";
import { FileTrigger } from "react-aria-components";
import { KeyRound, Upload, X } from "lucide-react";
import { useRef, useState, type ReactElement } from "react";
import { CatalogPicker, CandidateChain, GenerationParameters } from "./ai-fields";
import { api, ApiError, num, record, str } from "./contracts";
import { Picker } from "./picker";
import { FieldSwitch } from "./field-switch";
import { pluginCatalog, pluginResourceSchema, type PluginDraft, type PluginField, type PluginSettings } from "./plugin-schema";

interface FieldProps {
  doc: PluginSettings; field: PluginField; values: PluginDraft; token: string; disabled: boolean;
  error?: string; onChange: (value: unknown) => void; onTransfer: (busy: boolean) => void;
  onConflict: () => void;
}
function Text({doc, field, values, disabled, onChange}: FieldProps) {
  return <TextField fullWidth isDisabled={disabled} value={str(values[field.key])} onChange={onChange}>
    <Label>{field.label}</Label><Input maxLength={doc.settings_schema.properties[field.key].maxLength ?? 2048} />
  </TextField>;
}
function Numeric({doc, field, values, disabled, onChange, error}: FieldProps) {
  const prop = doc.settings_schema.properties[field.key];
  if (prop.type === "number") return <TextField fullWidth isDisabled={disabled} isInvalid={Boolean(error)}>
    <Label>{field.label}</Label><Input type="number" step="any" min={prop.minimum ?? undefined} max={prop.maximum ?? undefined}
      value={num(values[field.key]) ?? ""} onChange={e => onChange(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : undefined)} />
    {error && <FieldError>{error}</FieldError>}</TextField>;
  return <NumberField fullWidth isDisabled={disabled} value={num(values[field.key]) ?? NaN}
    onChange={value => onChange(Number.isFinite(value) ? value : undefined)} minValue={prop.minimum ?? undefined}
    maxValue={prop.maximum ?? undefined} step={1} isInvalid={Boolean(error)}
    formatOptions={{maximumFractionDigits:prop.type === "integer" ? 0 : 8, useGrouping:false}}>
    <Label>{field.label}</Label><NumberField.Group><NumberField.DecrementButton /><NumberField.Input />
      <NumberField.IncrementButton /></NumberField.Group>{error && <FieldError>{error}</FieldError>}
  </NumberField>;
}
function Flag({field, values, disabled, onChange}: FieldProps) {
  return <FieldSwitch label={field.label} isSelected={values[field.key] === true} isDisabled={disabled} onChange={onChange} />;
}
function Choice({doc, field, values, disabled, onChange}: FieldProps) {
  const options = doc.settings_schema.properties[field.key].enum ?? [];
  return <CatalogPicker label={field.label} disabled={disabled} value={str(values[field.key])} placeholder="请选择"
    choices={options.map(id => ({id, label:id}))} onChange={onChange} />;
}
function Modalities({doc, field, values, disabled, onChange}: FieldProps) {
  const selected = arrayOfStrings(values[field.key]);
  const names: Record<string,string> = { audio:"音频", text:"文字", image:"图片", video:"视频" };
  return <fieldset className="stack gap-2"><legend className="mb-2 text-sm font-medium">{field.label}</legend>
    <div className="wrap-actions">{doc.settings_schema.properties[field.key].enum?.map(id =>
      <ToggleButton key={id} size="sm" isDisabled={disabled} isSelected={selected.includes(id)}
        onChange={on => onChange(on ? [...selected,id] : selected.filter(item => item !== id))}>
        {Object.hasOwn(names, id) ? names[id] : id}
      </ToggleButton>)}</div></fieldset>;
}
function arrayOfStrings(value: unknown) {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}
function CatalogField({doc, field, values, disabled, onChange}: FieldProps) {
  const { providers, models } = pluginCatalog(doc, field, values);
  const isProvider = field.widget === "provider-picker";
  const providerChoices = providers.map(p => ({id:p.id, label:p.label || p.id, preset:p.preset || p.id}));
  const modelChoices = models.map(m => ({
    id:m.id, label:m.label || m.id, preset:m.preset || providers.find(p => p.id === m.provider)?.preset || m.provider,
    detail:[m.provider, m.kind].filter(Boolean).join(" · "),
  }));
  const choices = isProvider ? providerChoices : modelChoices;
  const placeholder = !isProvider && field.provider_field && !values[field.provider_field] ? "请先选择供应商" :
    choices.length ? "按名称查找" : "暂无兼容选项";
  return <div className="grid min-w-0 gap-1.5">
    {field.widget === "route-editor" ? <><strong className="text-sm font-medium">{field.label}</strong>
      <CandidateChain label={"添加候选 · " + field.label} catalog={modelChoices} eligible={modelChoices}
        order={arrayOfStrings(values[field.key])} disabled={disabled} onChange={onChange} /></> :
      <CatalogPicker label={field.label} searchable choices={choices} value={str(values[field.key])}
        placeholder={placeholder} disabled={disabled} onChange={onChange} />}
    {(!field.provider_field || field.widget === "route-editor") &&
      <small className="text-muted">{field.source === "private" ? "插件专属目录" : "PCS 已发布目录 · 仅引用配置"}</small>}
  </div>;
}

function Generation({field, values, disabled, onChange}: FieldProps) {
  const params = record(values[field.key]);
  const update = (patch: PluginDraft) => onChange(Object.fromEntries(Object.entries({...params, ...patch}).filter(([,v]) => v !== undefined)));
  const legacy = params.max_tokens !== undefined && params.max_output_tokens === undefined;
  return <fieldset className="min-w-0"><legend className="mb-3 text-sm font-medium">{field.label}</legend>
    <div className="form-flow"><GenerationParameters value={{...params, max_output_tokens:params.max_output_tokens ?? params.max_tokens}} disabled={disabled}
      onChange={patch => update(legacy && "max_output_tokens" in patch ? {max_tokens:patch.max_output_tokens} : patch)} />
      <TextField fullWidth isDisabled={disabled}><Label>Top P</Label><Input type="number" min="0" max="1" step="0.01" placeholder="默认"
        value={num(params.top_p) ?? ""} onChange={e => update({top_p:Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : undefined})} /></TextField>
      {([["presence_penalty","存在惩罚"],["frequency_penalty","频率惩罚"],["seed","随机种子"]] as const).map(([key,label]) =>
        <TextField fullWidth key={key} isDisabled={disabled}><Label>{label}</Label>
          <Input type="number" step={key === "seed" ? 1 : 0.1} placeholder="默认" value={num(params[key]) ?? ""}
            onChange={e => update({[key]:Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : undefined})} /></TextField>)}
      <Picker label="推理强度" value={str(params.reasoning_effort, "default")} disabled={disabled}
        onChange={id => update({reasoning_effort:id === "default" ? undefined : id})}
        options={[["default","默认"],["none","关闭"],["minimal","最低"],["low","低"],["medium","中"],["high","高"],["xhigh","极高"]]} />
    </div></fieldset>;
}

async function encodeAudio(file: File) {
  if (!file.size || file.size > 10 * 1024 * 1024 || file.size % 2 !== 0) throw new Error("invalid");
  const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (String.fromCharCode(...header) === "RIFF") throw new Error("invalid");
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("read"));
    reader.readAsDataURL(file);
  });
}

function ManagedField({doc, field, values, token, disabled, onChange, onTransfer, onConflict}: FieldProps) {
  const credential = field.widget === "credential";
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const secret = useRef<HTMLInputElement>(null);
  const reference = str(values[field.key]);
  const configured = Boolean(reference);
  const Icon = credential ? KeyRound : Upload;
  const title = field.label;
  async function upload(file?: File) {
    setError("");
    if (pending || disabled) return;
    const value = secret.current?.value.trim();
    if (credential && !value) { setError("请输入密钥"); return; }
    if (!credential && !file) return;
    if (secret.current) secret.current.value = "";
    setPending(true);
    onTransfer(true);
    try {
      const payload = credential ? {value} : {media_type:"audio/pcm", data_base64:await encodeAudio(file!)};
      const result = await api("/plugins/instances/" + doc.instance + (credential ? "/credentials" : "/resources"), {
        schema:pluginResourceSchema, token, body:{revision:doc.revision, field:field.key, ...payload},
      });
      onChange(result.reference);
      setEditing(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) onConflict();
      else setError(credential ? "密钥未保存，请核对内容和授权后重试。" : "无法上传，请核对 PCM 格式、大小与授权。");
    } finally { setPending(false); onTransfer(false); }
  }
  return <div className="plugin-managed">
    <div className="wrap-actions"><strong className="text-sm font-medium">{title}</strong>
      <Chip size="sm" variant="soft" color={configured ? "success" : "default"}>{configured ? "已配置" : "未配置"}</Chip>
      {/^pcs-ref:[0-9a-f-]{36}$/i.test(reference) && <code className="text-xs text-muted">…{reference.slice(-8)}</code>}
      {reference === "operator-managed" && <small className="text-muted">由管理员提供</small>}
    </div>
    <div className="wrap-actions">
      {credential ? editing ? <>
        <TextField className="min-w-0 flex-1" aria-label={title} isDisabled={disabled}>
          <Input type="password" ref={secret} autoComplete="new-password" maxLength={4096} placeholder="输入插件专用密钥"
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void upload(); } }} />
        </TextField>
        <Button size="sm" variant="secondary" isPending={pending} isDisabled={disabled} onPress={() => void upload()}>保存密钥</Button>
        <Button size="sm" variant="ghost" isIconOnly aria-label="取消输入" isDisabled={disabled} onPress={() => setEditing(false)}><X /></Button>
      </> : <Button variant="secondary" size="sm" isDisabled={disabled} onPress={() => setEditing(true)}><Icon />{configured ? "更换密钥" : "新建密钥"}</Button>
      : <FileTrigger acceptedFileTypes={[".pcm","audio/pcm"]} onSelect={files => void upload(files?.[0])}>
        <Button size="sm" variant="secondary" isPending={pending} isDisabled={disabled}><Icon />{configured ? "替换音频" : "上传音频"}</Button>
      </FileTrigger>}
      {configured && !editing && <Button variant="ghost" size="sm" aria-label={"解绑" + title} isDisabled={disabled}
        onPress={() => {setError(""); onChange(undefined);}}>解绑</Button>}
    </div>
    <small className="text-muted">{credential ? "由宿主托管，仅此实例使用。密钥不回显。" : "原始 PCM16LE · 16 kHz 单声道 · 最大 10 MiB"}</small>
    {error && <small className="text-danger-soft-foreground" role="alert">{error}</small>}
  </div>;
}

const widgets = new Map<string, (props: FieldProps) => ReactElement>([
  ["text",Text], ["number",Numeric], ["switch",Flag], ["select",Choice],
  ["provider-picker",CatalogField], ["model-picker",CatalogField], ["route-editor",CatalogField],
  ["generation-parameters",Generation], ["modality-selector",Modalities], ["voice-picker",Choice],
  ["credential",ManagedField], ["media-resource",ManagedField], ["pricing-profile",Choice],
]);

export function PluginControl(props: FieldProps) {
  const {field, error} = props;
  const Widget = widgets.get(field.widget);
  return <div className="plugin-field" data-widget={field.widget}>
    {Widget ? <Widget {...props} /> : <p role="alert" className="text-warning">{field.label} · 需要更新 WebUI 才能编辑</p>}
    {field.help && <small className="text-muted">{field.help}</small>}
    {error && field.widget !== "number" && <small role="alert" className="text-danger-soft-foreground">{error}</small>}
  </div>;
}

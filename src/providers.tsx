import { FieldSwitch } from "./field-switch";
import { StringMapEditor } from "./string-map-editor";
import { Accordion, Alert, Button, ButtonGroup, Card, Chip, Description, Dropdown, Fieldset, Input, InputGroup, Label, Modal, SearchField, Surface, Tabs, TextField, toast } from "@heroui/react";
import { ProviderMark } from "./provider-mark";
import { InfoTip } from "./presentation";
import { Picker } from "./picker";
import { useState } from "react";
import { ChevronDown, ExternalLink, FlaskConical, KeyRound, Layers3, LockKeyhole, PackageSearch, Pencil, Plus, Trash2 } from "lucide-react";
import { ApiError, api, modelKindNames, providerTestSchema, record, str, type ConfigBundle, type Fields, type Principal } from "./contracts";
import { countByKind, detectPreset, effectiveKind, kindSummary, providerImpact, providerProtocol, uniqueId } from "./model-catalog";
import { presetCategories, protocolAuthScheme, protocolNames, type Preset } from "./presets";

export const REDACTED = "[redacted]";
export type CredentialEdit = { replace: string } | { remove: true };
type Probe = { text: string; ok: boolean; mode?: string; latency?: number };

function getStatus(bundle: ConfigBundle, provider: Fields, principal?: Principal, preset?: Preset) {
  const statuses = bundle.credential_status;
  const id = str(provider.id);
  const state = principal?.model_routing?.providers.find((item) => item.id === id);
  const env = str(provider.api_key_env) || state?.api_key_env || "";
  const row = Array.isArray(statuses) ? statuses.find((item) => record(item).provider_id === id || record(item).id === id ||
    (env && record(item).api_key_env === env)) : statuses[id] ?? (env ? statuses[env] : undefined);
  const data = record(row);
  const savedEnv = str(data.api_key_env, state?.api_key_env ?? preset?.default_api_key_env ?? "");
  const draftEnv = typeof provider.api_key_env === "string" ? provider.api_key_env : savedEnv;
  const source = str(data.auth_source ?? state?.auth_source);
  const inline = provider.api_key === REDACTED;
  const configured = provider.credential_configured === true || data.credential_configured === true || source === "inline";
  return {
    env: draftEnv, savedEnv,
    inline, configured, source,
    mode: inline && (typeof provider.api_key_env !== "string" || !provider.api_key_env || (source === "inline" && draftEnv === savedEnv)) ? "inline" : "env",
    required: provider.auth_required ?? data.auth_required ?? state?.auth_required ?? preset?.auth_required,
    ready: draftEnv !== savedEnv ? undefined : typeof row === "boolean" ? row : data.env_present ?? state?.credential_ready,
    protocol: state?.protocol,
    endpoint: state?.endpoint,
  };
}

const dialectChoices: Record<string, string[]> = {
  api_mode: ["chat_completions", "responses"], system_role: ["system", "developer"],
  token_field: ["max_tokens", "max_completion_tokens"], structured_mode: ["json_schema", "json_object", "prompt_only"],
  supports_stream_usage: ["true", "false"], supports_temperature: ["true", "false"], strip_reasoning_content: ["true", "false"],
};
const authSchemes = ["bearer", "api_key_header", "x_api_key", "x_goog_api_key", "none"];
const customProtocols = ["open_ai_compat", "anthropic", "gemini", "typesafe_jev"] as const;
const safeDocs = (url: string) => /^https:\/\/[^\s]+$/.test(url) ? url : "";

type Submit = "apply" | "save" | "discover";

function ProviderForm({ base, isNew, presets, takenIds, status, result, busy, onSubmit, onTest }: {
  base: Fields; isNew: boolean; presets: Preset[]; takenIds: string[]; busy: boolean; result?: Probe;
  status: { env: string; savedEnv: string; mode: string; ready: unknown; savedInline: boolean };
  onSubmit: (next: Fields, credential: CredentialEdit | undefined, kind: Submit) => void;
  onTest: (next: Fields, requestKey: string) => void;
}) {
  const [presetId, setPresetId] = useState(str(base.preset));
  const preset = presets.find((row) => row.id === presetId);
  const [id, setId] = useState(str(base.id));
  const [displayName, setDisplayName] = useState(str(base.display_name));
  const [protocol, setProtocol] = useState(str(base.protocol) || preset?.protocol || "open_ai_compat");
  const [endpoint, setEndpoint] = useState(str(base.endpoint) || preset?.default_endpoint || "");
  const [custom, setCustom] = useState(() => Boolean(str(base.endpoint) && str(base.endpoint) !== preset?.default_endpoint &&
    !preset?.endpoint_variants.some((variant) => variant.endpoint === str(base.endpoint))));
  const [timeout, setTimeoutMs] = useState<number | undefined>(typeof base.timeout_ms === "number" ? base.timeout_ms : preset?.timeout_ms);
  const [apiVersion, setApiVersion] = useState(str(base.api_version) || preset?.api_version || "");
  const [authScheme, setAuthScheme] = useState(str(base.auth_scheme) || preset?.auth_scheme || protocolAuthScheme[protocol] || "bearer");
  const [authRequired, setAuthRequired] = useState(typeof base.auth_required === "boolean" ? String(base.auth_required) : "");
  const [dialect, setDialect] = useState<Fields>({ ...(preset?.dialect ?? {}), ...record(base.dialect) });
  const [headers, setHeaders] = useState(record(base.extra_headers) as Record<string, string>);
  const [mode, setMode] = useState(isNew && status.env === "" ? "env" : status.mode);
  const [env, setEnv] = useState(status.env);
  const [removeInline, setRemoveInline] = useState(false);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const savedInline = status.savedInline;
  const requiresAuth = authRequired === "" ? preset?.auth_required !== false : authRequired === "true";
  const suggestion = !preset ? detectPreset(endpoint, presets, protocol) : undefined;
  const docs = safeDocs(preset?.docs_url ?? "");
  const variants = preset?.endpoint_variants ?? [];
  const dialectBase = preset?.dialect ?? {};

  function build(): { next: Fields; credential?: CredentialEdit } | string {
    const name = id.trim();
    if (!name || /\s/.test(name)) return "供应商标识不能为空或包含空白。";
    if (isNew && takenIds.includes(name)) return "供应商标识已存在。";
    if (displayName.length > 200) return "显示名称不能超过 200 个字符。";
    if (!endpoint.trim() && protocol !== "mock") return "请填写端点。";
    const next: Fields = { ...base, id: name };
    const set = (key: string, value: unknown, inherited: unknown) => {
      if (value === undefined || value === "" || value === inherited) delete next[key]; else next[key] = value;
    };
    set("display_name", displayName.trim(), undefined);
    if (preset) next.preset = preset.id; else { delete next.preset; next.protocol = protocol; }
    set("endpoint", endpoint.trim(), preset?.default_endpoint ?? "");
    set("timeout_ms", timeout, preset?.timeout_ms);
    set("api_version", apiVersion.trim(), preset?.api_version ?? "");
    set("auth_scheme", authScheme, preset?.auth_scheme || protocolAuthScheme[protocol]);
    if (authRequired === "") delete next.auth_required; else next.auth_required = authRequired === "true";
    const overrides = Object.fromEntries(Object.entries(dialect).filter(([key, value]) => value !== undefined && value !== dialectBase[key]));
    if (protocol === "open_ai_compat" && Object.keys(overrides).length) next.dialect = overrides; else delete next.dialect;
    if (Object.keys(headers).length) next.extra_headers = headers; else delete next.extra_headers;
    let credential: CredentialEdit | undefined;
    if (!requiresAuth) {
      delete next.api_key; delete next.api_key_env;
      if (savedInline) credential = { remove: true };
    } else if (mode === "inline") {
      if ((!savedInline && !secret.trim()) || secret.trim() === REDACTED) return "请输入新的 API Key。";
      next.api_key = REDACTED;
      // A blank variable stops the preset's default env var from overriding the inline key.
      if (preset?.default_api_key_env) next.api_key_env = ""; else delete next.api_key_env;
      if (secret.trim()) credential = { replace: secret.trim() };
    } else {
      if (removeInline) delete next.api_key;
      // Environment mode always writes the variable name explicitly (PMC-1 §6.3).
      if (env.trim()) next.api_key_env = env.trim(); else delete next.api_key_env;
      if (removeInline && savedInline) credential = { remove: true };
    }
    return { next, credential };
  }

  function submit(kind: Submit) {
    const built = build();
    if (typeof built === "string") { setError(built); return; }
    setError("");
    onSubmit(built.next, built.credential, kind);
    setSecret("");
  }

  function probe() {
    const built = build();
    if (typeof built === "string") { setError(built); return; }
    setError("");
    const key = mode === "inline" && secret.trim() ? secret.trim() : "";
    onTest(key ? { ...built.next, api_key: key } : built.next, key);
  }

  function chooseEndpoint(key: string) {
    if (key === "__custom") { setCustom(true); return; }
    setCustom(false);
    setEndpoint(key);
  }

  const envReady = env === status.savedEnv && typeof status.ready === "boolean" ? status.ready : undefined;
  return <>
    <Modal.Header><Modal.Heading>{isNew ? "添加供应商 · " + (preset?.title ?? "自定义") : "编辑 " + str(base.id)}</Modal.Heading></Modal.Header>
    <Modal.Body className="stack">
      {preset && <p className="small-note">{preset.description}{docs && <> · <a className="doc-link" href={docs} target="_blank" rel="noopener noreferrer">官方文档<ExternalLink size={12} aria-hidden="true" /></a></>}</p>}
      <div className="form-flow provider-edit-fields">
        <TextField isReadOnly={!isNew} value={id} onChange={setId}><Label>供应商标识</Label><Input /></TextField>
        <TextField value={displayName} onChange={setDisplayName}><Label>显示名称（可选）</Label><Input placeholder={preset?.title ?? "仅用于展示"} /></TextField>
        {!preset && <Picker label="协议" value={protocol} options={customProtocols.map((key) => [key, protocolNames[key]] as const)}
          onChange={(key) => { setProtocol(key); setAuthScheme(protocolAuthScheme[key] ?? "bearer"); }} />}
        {variants.length > 0 && <Picker label="站点 / 地域" value={custom ? "__custom" : endpoint}
          options={[...variants.map((variant) => [variant.endpoint, variant.label] as const), ["__custom", "自定义端点"] as const]} onChange={chooseEndpoint} />}
        {(variants.length === 0 || custom) && <TextField className="field-wide" value={endpoint} onChange={setEndpoint}>
          <Label>端点{!preset && "（必填）"}</Label>
          <Input placeholder={preset?.endpoint_placeholder || preset?.default_endpoint || "https://host/v1"} /></TextField>}
      </div>
      {suggestion && <Alert status="accent"><Alert.Indicator /><Alert.Content>
        <Alert.Title>检测到 {suggestion.title} 端点，切换为该预设？</Alert.Title>
        <Alert.Description><Button size="sm" variant="secondary" onPress={() => {
          setPresetId(suggestion.id); setProtocol(suggestion.protocol); setDialect({ ...(suggestion.dialect ?? {}), ...record(base.dialect) });
          setAuthScheme(suggestion.auth_scheme); setTimeoutMs(suggestion.timeout_ms); setApiVersion(suggestion.api_version);
          if (mode === "env" && !env) setEnv(suggestion.default_api_key_env);
          setCustom(!suggestion.endpoint_variants.some((variant) => variant.endpoint === endpoint.trim()) && suggestion.default_endpoint !== endpoint.trim());
        }}>切换为 {suggestion.title}</Button></Alert.Description></Alert.Content></Alert>}
      {requiresAuth && <Fieldset className="credential-box">
        <Fieldset.Legend>供应商凭证</Fieldset.Legend>
        <Fieldset.Group>
          <FieldSwitch label="直接填写本地 API Key" isSelected={mode === "inline"} onChange={(enabled) => {
            setMode(enabled ? "inline" : "env"); setRemoveInline(!enabled && savedInline); setSecret(""); setError("");
            if (!enabled && !env) setEnv(preset?.default_api_key_env ?? "");
          }} />
          {mode === "inline" ? <TextField><Label>{savedInline ? "替换本地 API Key" : "本地 API Key"}</Label>
            <InputGroup fullWidth><InputGroup.Prefix><KeyRound size={16} /></InputGroup.Prefix><InputGroup.Input type="password" autoComplete="new-password" value={secret} placeholder={savedInline ? REDACTED : "输入 API Key"}
              onChange={(event) => { setSecret(event.target.value); setError(""); }} /></InputGroup>
            {savedInline && <Description className="small-note"><LockKeyhole className="lock-icon" />留空保留当前凭证。</Description>}
          </TextField> : <TextField value={env} onChange={setEnv}><Label>凭证环境变量</Label>
            <Input placeholder={preset?.default_api_key_env || "输入变量名"} />
            <Description className="small-note" role="status">{envReady === undefined ? "保存后可确认该环境变量是否存在。" : envReady ? "PCS 进程中已检测到该环境变量。" : "PCS 进程中未检测到该环境变量。"}</Description>
          </TextField>}
          {savedInline && mode === "env" && <div className="flex items-center justify-between gap-2 text-sm">
            <span>{removeInline ? "发布时移除已存的本地 Key" : "已存本地备用 Key"}</span>
            <Button variant={removeInline ? "secondary" : "danger-soft"} size="sm" onPress={() => setRemoveInline(!removeInline)}>{removeInline ? "撤销移除" : "移除本地 Key"}</Button>
          </div>}
        </Fieldset.Group>
      </Fieldset>}
      <div className="provider-test-panel">
        <Button size="sm" variant="outline" isDisabled={busy} onPress={probe}><FlaskConical />测试连接</Button>
        {result ? <p role="status" className="small-note" data-ok={result.ok}>{result.text}</p> :
          <span className="small-note">使用当前表单测试，不保存更改</span>}
      </div>
      <Accordion variant="surface" className="studio-accordion"><Accordion.Item id="advanced"><Accordion.Heading><Accordion.Trigger>高级设置<Accordion.Indicator /></Accordion.Trigger></Accordion.Heading>
        <Accordion.Panel><Accordion.Body className="stack">
          <div className="form-flow provider-edit-fields">
            <TextField><Label>超时（ms）</Label><Input type="number" min={1} value={timeout ?? ""} placeholder="使用默认值"
              onChange={(event) => setTimeoutMs(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined)} /></TextField>
            <TextField value={apiVersion} onChange={setApiVersion}><Label>API 版本</Label><Input placeholder="使用默认值" /></TextField>
            <Picker label="鉴权方式" value={authScheme} options={Array.from(new Set([authScheme, ...authSchemes]), (key) => [key, key] as const)} onChange={setAuthScheme} />
            <Picker label="鉴权要求" value={authRequired} options={[["", "继承预设"], ["true", "需要鉴权"], ["false", "无需鉴权"]]} onChange={setAuthRequired} />
          </div>
          {protocol === "open_ai_compat" && <fieldset className="field-group-body"><legend>OpenAI 方言</legend>
            <div className="form-flow provider-edit-fields">{Object.entries(dialectChoices).map(([key, options]) => {
              const current = dialect[key] === undefined ? "" : String(dialect[key]);
              const inherited = dialectBase[key] === undefined;
              return <Picker key={key} label={key} value={current} options={[...(inherited ? [["", "继承默认"] as const] : []),
                ...Array.from(new Set([current, ...options].filter(Boolean)), (option) => [option, option] as const)]}
                onChange={(choice) => {
                  const next = { ...dialect };
                  if (choice) next[key] = choice === "true" ? true : choice === "false" ? false : choice; else delete next[key];
                  setDialect(next);
                }} />;
            })}</div>
            <Button size="sm" variant="outline" className="justify-self-start" onPress={() => setDialect({ ...dialectBase })}>恢复预设</Button>
          </fieldset>}
          <StringMapEditor label="附加请求头引用" entries={headers} onChange={setHeaders} />
        </Accordion.Body></Accordion.Panel></Accordion.Item></Accordion>
      {error && <p role="alert" className="field-error">{error}</p>}

    </Modal.Body>
    <Modal.Footer className="provider-form-actions">
      <Button size="sm" variant="ghost" slot="close">取消</Button>
      <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => submit("apply")}>应用到草稿</Button>
      <ButtonGroup size="sm">
        <Button isDisabled={busy} onPress={() => submit("save")}>保存供应商</Button>
        <Dropdown><Button isIconOnly size="sm" variant="primary" aria-label="更多保存方式" isDisabled={busy}><ButtonGroup.Separator /><ChevronDown /></Button>
          <Dropdown.Popover placement="top end"><Dropdown.Menu aria-label="更多保存方式" onAction={() => submit("discover")}>
            <Dropdown.Item id="discover" textValue="保存并获取模型"><PackageSearch />保存并获取模型</Dropdown.Item>
          </Dropdown.Menu></Dropdown.Popover>
        </Dropdown>
      </ButtonGroup>
    </Modal.Footer>
  </>;
}

type FormState = { base: Fields; isNew: boolean };

export function ProviderSection({ providers, models, routes, savedIds, bundle, principal, token, busy, presets, onChange, onSave, onRemove, onDiscover, testPayload, scrub }: {
  providers: Fields[]; models: Fields[]; routes: Fields; savedIds: string[]; bundle: ConfigBundle; principal?: Principal;
  token: string; busy: boolean; presets: Preset[];
  onChange: (next: Fields[], providerId: string, credential?: CredentialEdit) => void;
  onSave: (next: Fields[]) => Promise<boolean>;
  onRemove: (providerId: string, cascade: boolean) => Promise<void>;
  onDiscover: (providerId: string) => void;
  testPayload: (id: string) => Fields; scrub: (value: string, requestKey?: string) => string;
}) {
  const [dialog, setDialog] = useState<"presets" | "form" | "remove">();
  const [form, setForm] = useState<FormState>();
  const [removing, setRemoving] = useState("");
  const [testing, setTesting] = useState<string>();
  const [results, setResults] = useState<Record<string, Probe>>({});
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const matches = presets.filter((p) => (category === "all" || category === p.category) &&
    [p.title, p.id, p.protocol, p.default_endpoint, p.default_api_key_env, p.description].join(" ").toLowerCase().includes(query));
  const modelsFor = (id: string) => models.filter((model) => model.provider === id && str(model.id));
  const protocolOf = (provider: Fields) => providerProtocol(provider, presets, principal?.model_routing?.providers.find((item) => item.id === provider.id)?.protocol);
  const formPreset = form ? presets.find((row) => row.id === form.base.preset) : undefined;
  const formStatus = form ? getStatus(bundle, form.base, principal, formPreset) : undefined;
  const removeImpact = providerImpact(removing, models, routes);
  const removeSaved = savedIds.includes(removing);

  function open(base: Fields, isNew: boolean) {
    setForm({ base, isNew });
    setDialog("form");
  }
  function add(preset?: Preset) {
    const id = uniqueId(preset?.id || "provider", providers.map((row) => str(row.id)));
    open(preset ? { id, preset: preset.id } : { id, protocol: "open_ai_compat" }, true);
  }

  async function run(structured: Fields, requestKey = "", hintFrom?: Fields) {
    const id = str(structured.id);
    setTesting(id);
    const safeMessage = (text: string) => scrub(text, requestKey || str(structured.api_key));
    try {
      const protocol = protocolOf(hintFrom ?? structured);
      // Only a chat model may carry the probe request; an embedding model must never be sent a generation call.
      const hint = modelsFor(id).find((model) => effectiveKind(model, protocol) === "chat");
      const result = await api("/config/providers/test", { token, body: { provider_id: id, structured, model_hint: str(hint?.remote_name) || undefined }, schema: providerTestSchema });
      const text = safeMessage(result.message ?? (result.ok ? "连接测试通过" : "连接测试失败"));
      const mode = ["live", "offline", "mock"].find((value) => value === result.mode);
      setResults((all) => ({ ...all, [id]: { ok: result.ok, text, mode, latency: result.latency_ms } }));
      if (result.ok) toast.success(text); else toast.warning(text);
    } catch (error) {
      const reason = error instanceof Error ? safeMessage(error.message) : "连接测试失败。";
      const message = error instanceof ApiError && error.status === 404 ? "请确认 PCS 版本支持连接测试。" + reason : reason;
      toast.warning(message);
      setResults((all) => ({ ...all, [id]: { text: message, ok: false } }));
    } finally { setTesting(undefined); }
  }

  async function submit(next: Fields, credential: CredentialEdit | undefined, kind: Submit) {
    if (!form) return;
    const id = str(next.id);
    const list = form.isNew ? [...providers, next] : providers.map((row) => row.id === form.base.id ? next : row);
    onChange(list, id, credential);
    setResults((all) => { const copy = { ...all }; delete copy[id]; return copy; });
    if (kind === "apply") { setDialog(undefined); return; }
    // The draft now owns the edit. If validation fails the user can correct that same row.
    setDialog(undefined);
    if (await onSave(list) && kind === "discover") onDiscover(id);
  }

  return <section className="form-section"><div className="section-title">
    <div><h3>供应商</h3><small>{providers.length} 已配置 · {presets.length} 套可用预设</small></div>
    <Button isDisabled={busy} onPress={() => setDialog("presets")}><Plus />添加供应商</Button>
  </div>
    {providers.length === 0 && <p className="empty-copy">添加供应商后，可在模型目录中为它发现并添加模型。</p>}
    <div className="provider-grid">{providers.map((provider, index) => {
      const id = str(provider.id);
      const preset = presets.find((row) => row.id === provider.preset);
      const status = getStatus(bundle, provider, principal, preset);
      const supplied = status.mode === "inline";
      const protocol = protocolOf(provider);
      const endpoint = str(provider.endpoint) || preset?.default_endpoint || status.endpoint;
      const linked = modelsFor(id);
      const summary = kindSummary(countByKind(linked, protocol));
      const ready = status.required === false || (supplied ? status.configured && status.source === "inline" : status.ready === true);
      const saved = savedIds.includes(id);
      const title = str(provider.display_name) || id;
      return <Card className="provider-card relative" variant="secondary" key={id || index}>
        <Card.Header className="provider-card-header">
          <ProviderMark id={str(provider.preset) || id} />
          <div><Card.Title>{title || "新供应商"}</Card.Title><Card.Description>{[title !== id ? id : "", preset?.title || "自定义供应商"].filter(Boolean).join(" · ")}</Card.Description></div>
          <div className="provider-manage">
          <Button size="sm" isIconOnly variant="ghost" aria-label={"编辑 " + id} isDisabled={busy} onPress={() => open(provider, false)}><Pencil /></Button>
          <Button size="sm" isIconOnly variant="ghost" aria-label={"移除 " + id} isDisabled={busy} onPress={() => { setRemoving(id); setDialog("remove"); }}><Trash2 /></Button>
          </div>
          <Chip size="sm" color={ready ? "success" : "default"} variant="soft"><span className="status-dot" data-on={ready} /><Chip.Label>{status.required === false && !supplied ? "无需鉴权" : ready ? (supplied ? "本地直填 Key" : "环境变量就绪") : supplied ? "待验证" : status.ready === false ? "凭证缺失" : "待验证"}</Chip.Label></Chip>
        </Card.Header>
        <Card.Content className="provider-card-content">
          <div className="provider-meta"><span>{protocolNames[protocol] || protocol || "继承协议"}</span><span><KeyRound />{status.required === false && !supplied ? "无需凭证" : supplied ? "本地 API Key · [redacted]" : "环境变量引用"}</span>{!saved && <span>未保存</span>}</div>
          <div className="provider-endpoint">{endpoint || (preset?.endpoint_placeholder ? "需填写端点" : "未填写端点")}</div>
          {status.env && !supplied && <code className="small-note">{status.env}</code>}
          {status.inline && !supplied && <small className="small-note">已设置本地备用凭证</small>}
          <div className="provider-models">{summary ? <span className="kind-summary">{summary}</span> : <small>尚未关联模型</small>}</div>
          <div role="status" className="probe-result">{results[id] && <>
            {results[id].mode && <Chip size="sm" variant="soft" data-mode={results[id].mode} color={results[id].ok ? "success" : "warning"}>
              {results[id].mode === "mock" ? "Mock 检查" : results[id].mode}
            </Chip>}
            {results[id].latency !== undefined && <span>{results[id].latency} ms</span>}
            <small>{results[id].text}</small><InfoTip label={id + "连接测试结果"}>{results[id].text}</InfoTip>
          </>}</div>
        </Card.Content>
        <Card.Footer className="provider-card-footer">
          <Button size="sm" variant="ghost" isDisabled={busy || Boolean(testing)} onPress={() => void run(testPayload(id), "", provider)}><FlaskConical />{testing === id ? "测试中…" : "测试连接"}</Button>
          <Button size="sm" variant="secondary" isDisabled={busy || !saved} aria-label={"获取模型 " + id} onPress={() => onDiscover(id)}><PackageSearch />获取模型</Button>
        </Card.Footer>
      </Card>;
    })}</div>
    <Surface variant="secondary" className="catalog-banner"><div className="catalog-marks">{["openai", "anthropic", "gemini", "deepseek", "ollama"].filter((id) => presets.some((preset) => preset.id === id)).map((id) => <ProviderMark key={id} id={id} />)}</div>
      <div className="flex-1"><h3>供应商预设库</h3><p>{presets.length} 套模板 · 选择后自动预填端点、鉴权与方言，通常只需填写密钥</p></div>
      <Button size="sm" variant="secondary" onPress={() => setDialog("presets")}>浏览预设</Button></Surface>
    <Modal.Backdrop isOpen={dialog !== undefined} onOpenChange={(open) => { if (!open) setDialog(undefined); }}>
      <Modal.Container size={dialog === "remove" ? "sm" : "lg"}>
        <Modal.Dialog className={dialog === "presets" ? "preset-dialog" : dialog === "form" ? "provider-dialog" : undefined}><Modal.CloseTrigger aria-label="关闭" />
          {dialog === "presets" && <>
            <Modal.Header><Modal.Heading>选择供应商预设</Modal.Heading></Modal.Header>
            <Modal.Body className="preset-library">
              <div className="grid grid-cols-1 items-center gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(420px,1.5fr)]">
                <SearchField aria-label="搜索预设" value={search} onChange={setSearch}><SearchField.Group><SearchField.SearchIcon /><SearchField.Input placeholder="搜索名称、端点或说明" /><SearchField.ClearButton /></SearchField.Group></SearchField>
                <Tabs selectedKey={category} onSelectionChange={(key) => setCategory(String(key))}><Tabs.ListContainer><Tabs.List aria-label="预设分类">
                  {[["all", "全部"], ...presetCategories].map(([key, name]) => <Tabs.Tab key={key} id={key}>{name}<Tabs.Indicator /></Tabs.Tab>)}
                </Tabs.List></Tabs.ListContainer></Tabs>
              </div>
              <div className="preset-results" role="region" aria-label="预设结果" tabIndex={0}><div className="preset-grid">{matches.map((preset) => <Card key={preset.id} className="preset-card" variant="secondary">
                <Card.Header className="split-header"><ProviderMark id={preset.id} /><small>{protocolNames[preset.protocol] || preset.protocol}</small></Card.Header>
                <Card.Content><Card.Title>{preset.title}</Card.Title><Card.Description>{preset.description}</Card.Description>
                  <div className="kind-chips">{preset.kinds.map((kind) => <Chip key={kind} size="sm" variant="soft">{modelKindNames[kind as keyof typeof modelKindNames] ?? kind}</Chip>)}</div>
                  <code title={preset.default_endpoint}>{preset.default_endpoint || "需填写端点"}</code><small title={preset.default_api_key_env}>{preset.default_api_key_env || "无需环境变量"}</small></Card.Content>
                <Card.Footer><Button size="sm" variant="secondary" aria-label={"添加 " + preset.title} onPress={() => add(preset)}><Plus />添加</Button></Card.Footer>
              </Card>)}</div>{!matches.length && <p className="empty-state">没有匹配的预设</p>}</div>
            </Modal.Body>
            <Modal.Footer><Button variant="outline" onPress={() => add()}><Layers3 />自定义供应商</Button></Modal.Footer>
          </>}
          {dialog === "form" && form && formStatus && <ProviderForm key={str(form.base.id) + String(form.isNew)} base={form.base} isNew={form.isNew} presets={presets}
            takenIds={providers.map((row) => str(row.id))} busy={busy} result={results[str(form.base.id)]}
            status={{ env: formStatus.env, savedEnv: formStatus.savedEnv, mode: formStatus.mode, ready: formStatus.ready, savedInline: form.base.api_key === REDACTED }}
            onSubmit={(next, credential, kind) => void submit(next, credential, kind)} onTest={(next, key) => void run(next, key)} />}
          {dialog === "remove" && <>
            <Modal.Header><Modal.Heading>移除 {removing}？</Modal.Heading></Modal.Header>
            <Modal.Body className="stack">{removeImpact.removedModels.length ? <>
              <p>该供应商关联了 {removeImpact.removedModels.length} 个模型，确认后将一并移除：</p>
              <ul className="impact-list" aria-label="将被移除的模型">{removeImpact.removedModels.map((id) => <li key={id}><code>{id}</code></li>)}</ul>
              {removeImpact.touchedRoutes.length > 0 && <><p>以下路由候选也会被移除：</p>
                <ul className="impact-list" aria-label="受影响的路由候选">{removeImpact.touchedRoutes.map((row) => <li key={row.role}>{row.role}：<code>{row.models.join("、")}</code></li>)}</ul></>}
              <p className="small-note">{removeSaved ? "确认后会一次性保存供应商、模型与任务路由三段配置。" : "该供应商尚未保存，将只修改本地草稿。"}</p>
            </> : <p>供应商将从当前草稿移除，保存供应商分区后生效。</p>}</Modal.Body>
            <Modal.Footer><Button variant="outline" slot="close">取消</Button><Button variant="danger-soft" isDisabled={busy} onPress={() => {
              const cascade = removeImpact.removedModels.length > 0;
              setDialog(undefined);
              void onRemove(removing, cascade);
            }}>{removeImpact.removedModels.length && removeSaved ? "确认级联删除并保存" : "移除供应商"}</Button></Modal.Footer>
          </>}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  </section>;
}

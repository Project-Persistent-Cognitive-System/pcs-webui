import { FieldSwitch } from "./field-switch";
import { Accordion, Button, Chip, Input, Label, Modal, NumberField, SearchField, Tabs, Tag, TagGroup, TextField, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useRef, useState } from "react";
import { ListFilter, LockKeyhole, PackageSearch, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { items, modelKindNames, num, record, str, taskRoleName, type Fields } from "./contracts";
import { effectiveKind, formatTokens, hasMetadata, kindLabels, metadataLabels, modalityTags, providerSupportsKind, modelKinds, routeImpact, sourceLabels, type ModelKind, type SchemaLike } from "./model-catalog";
import { MetadataReview, type Listing, type Lookup } from "./discovery-dialog";
import { Picker } from "./picker";
import { ProviderMark } from "./provider-mark";

type ResolvedProvider = Fields & { id: string; protocol: string };
const list = (value: unknown) => items(value).filter((item): item is string => typeof item === "string");
const triState = [["unknown", "未知"], ["true", "支持"], ["false", "不支持"]] as const;
const flagKeys = ["supports_tools", "supports_reasoning", "supports_structured_output"] as const;
const invalidTags = (tags: string[]) => tags.length > 16 || tags.some(tag => [...tag].length > 32);
const identity = (row: Fields) => JSON.stringify([row.provider, str(row.remote_name).trim(), row.kind]);

function Modalities({ label, tags, onChange }: { label: string; tags: string[]; onChange: (next: string[]) => void }) {
  const [text, setText] = useState("");
  const composing = useRef(false);
  function commit(input: string) {
    const next = modalityTags(input).filter(tag => !tags.includes(tag));
    if (next.length) onChange([...new Set(tags), ...next]);
    setText("");
  }
  return <div className="modality-tags">
    <TextField value={text} onChange={raw => {
      if (!composing.current && /[,，、]/u.test(raw)) commit(raw);
      else setText(raw);
    }} isInvalid={invalidTags(tags)}>
      <Label>{label}</Label>
      <Input placeholder="输入 text、image 等" onBlur={() => commit(text)}
        onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
        onPaste={event => {
          const pasted = event.clipboardData.getData("text/plain");
          if (!/[,，、\n]/u.test(pasted)) return;
          event.preventDefault();
          const field = event.currentTarget;
          commit(text.slice(0, field.selectionStart ?? 0) + pasted + text.slice(field.selectionEnd ?? text.length));
        }}
        onKeyDown={event => {
          if (event.key === "Enter" && !composing.current && !event.nativeEvent.isComposing) {
            event.preventDefault();
            commit(text);
          }
        }} />
    </TextField>
    {!!tags.length && <TagGroup size="sm" aria-label={label + "已选项"} onRemove={keys => onChange(tags.filter(tag => !keys.has(tag)))}>
      <TagGroup.List>{[...new Set(tags)].map(tag => <Tag id={tag} key={tag} textValue={tag}>{tag}
        <Tag.RemoveButton aria-label={"移除 " + tag} /></Tag>)}</TagGroup.List>
    </TagGroup>}
    {invalidTags(tags) && <p className="field-error">最多 16 项，每项最多 32 个字符。</p>}
  </div>;
}

type CatalogLookup = { discovered: Map<string, Listing>; lookup: Lookup; savedIds: string[] };

function ModelEditor({ model, providers, schema, lockedDimension, dimensionLocked, discovered, savedIds, lookup, busy, onApply }: CatalogLookup & {
  model: Fields; providers: ResolvedProvider[]; schema: SchemaLike; lockedDimension?: number; dimensionLocked: boolean;
  busy: boolean; onApply: (next: Fields) => void;
}) {
  const [value, setValue] = useState<Fields>(model);
  const [original] = useState(model);
  const remoteChange = JSON.stringify(original) !== JSON.stringify(model);
  const [error, setError] = useState("");
  const [metadataFor, setMetadataFor] = useState(identity(model));
  const [reviewing, setReviewing] = useState<{ initial?: Listing; version: number }>();
  const [expanded, setExpanded] = useState(false);
  const provider = providers.find((row) => row.id === value.provider);
  const kind = effectiveKind(value, provider?.protocol);
  const eligible = providers.filter((row) => providerSupportsKind(schema, kind, row));
  const kindOptions = modelKinds.filter((item) => item === kind || providerSupportsKind(schema, item, provider));
  const caps = list(value.capabilities);
  const metadata = record(value.metadata);
  const canFetch = provider && savedIds.includes(provider.id);
  const cached = discovered.get(str(value.provider));
  const listing = canFetch && cached?.version === lookup.version ? cached : undefined;
  const found = listing?.data.models.filter(row => row.kind === kind) ?? [];
  const stale = hasMetadata(metadata) && metadataFor !== identity(value);
  const embedding = kind === "embedding";

  function patch(changes: Fields) {
    const next = { ...value };
    for (const [key, change] of Object.entries(changes)) {
      if (change === undefined || change === "") delete next[key]; else next[key] = change;
    }
    if (identity(next) !== identity(value) && !hasMetadata(metadata)) delete next.metadata;
    setValue(next);
    setError("");
  }
  function setCaps(next: string[]) { patch({ capabilities: next.length ? next : undefined }); }
  function changeKind(next: ModelKind) {
    const changes: Fields = { kind: next };
    let remaining = caps;
    if (next === "embedding") {
      remaining = caps.filter((cap) => cap !== "text" && cap !== "system_one");
      changes.dimension = dimensionLocked ? lockedDimension : num(value.dimension);
      changes.temperature = undefined; changes.max_output_tokens = undefined;
    } else {
      remaining = caps.filter((cap) => cap !== "embedding");
      changes.dimension = undefined; changes.request_dimension = undefined;
      if (next === "judge") { changes.temperature = undefined; changes.max_output_tokens = undefined; }
    }
    changes.capabilities = remaining.length ? remaining : undefined;
    const compatible = providerSupportsKind(schema, next, provider) ? provider : providers.find((row) => providerSupportsKind(schema, next, row));
    if (compatible) changes.provider = compatible.id;
    patch(changes);
  }
  function editMetadata(changes: Fields) {
    const next = { ...metadata };
    for (const [key, change] of Object.entries(changes)) {
      if (change === undefined || change === "" || (Array.isArray(change) && !change.length)) delete next[key]; else next[key] = change;
    }
    next.source = "manual";
    setMetadataFor(identity(value));
    patch({ metadata: next });
  }
  function apply() {
    if (!str(value.remote_name).trim()) { setError("请填写远端模型名。"); return; }
    if (!provider) { setError("请选择支持该模型形态的供应商。"); return; }
    if (embedding && !(Number.isInteger(value.dimension) && Number(value.dimension) > 0)) { setError("嵌入模型需要正整数向量维度。"); return; }
    if (str(value.display_name).length > 200) { setError("显示名称不能超过 200 个字符。"); return; }
    if (invalidTags(list(metadata.input_modalities)) || invalidTags(list(metadata.output_modalities))) {
      setExpanded(true);
      setError("请检查输入和输出模态的数量与长度。"); return;
    }
    onApply({ ...value, remote_name: str(value.remote_name).trim() });
  }
  if (reviewing && canFetch && !stale && !remoteChange && reviewing.version === lookup.version) return <MetadataReview provider={provider} lookup={lookup} initial={reviewing.initial}
    models={[{ ...value, remote_name: str(value.remote_name).trim() }]} editing onCancel={() => setReviewing(undefined)}
    onApply={([next]) => { setValue(next); setMetadataFor(identity(next)); setReviewing(undefined); setExpanded(true); }} />;

  return <>
    <Modal.Header><Modal.Heading>编辑模型 {str(model.id)}</Modal.Heading></Modal.Header>
    <Modal.Body className="stack">
      {remoteChange ? <p role="alert" className="field-error">这个模型已在其他位置修改，请核对输入并重新打开编辑器。</p> :
        reviewing && reviewing.version !== lookup.version && <p role="status" className="small-note">配置版本已变化，请重新获取供应商资料。</p>}
      <div className="form-flow provider-edit-fields">
        <TextField isReadOnly value={str(value.id)}><Label>模型标识</Label><Input /></TextField>
        <Picker label="模型形态" value={kind} options={kindOptions.map((item) => [item, modelKindNames[item]] as const)} onChange={(next) => changeKind(next as ModelKind)} />
        <Picker label="关联供应商" value={str(value.provider)} options={eligible.map((row) => [row.id, row.id] as const)} disabled={!eligible.length}
          onChange={(id) => patch({ provider: id })} />
        {found.length > 0 && <Picker label="从发现结果选择" value="" placeholder="最近一次拉取的模型" options={found.map((row) => [row.remote_name, row.remote_name] as const)}
          onChange={(name) => {
            patch({ remote_name: name });
            if (!hasMetadata(metadata) || metadataFor === identity({ ...value, remote_name: name })) setReviewing({ initial: listing, version: lookup.version });
          }} />}
        <TextField value={str(value.remote_name)} onChange={(text) => patch({ remote_name: text })}><Label>远端模型名</Label><Input /></TextField>
        <TextField value={str(value.display_name)} onChange={(text) => patch({ display_name: text })}><Label>显示名称（可选）</Label><Input placeholder="仅用于展示" /></TextField>
      </div>
      {stale ? <div className="metadata-banner">
        <p>模型标识信息有变，原有资料可能已不适用。</p>
        <div className="wrap-actions">
          <Button size="sm" variant="outline" onPress={() => { patch({ metadata: undefined }); setMetadataFor(identity(value)); }}>清空旧资料</Button>
          <Button size="sm" variant="ghost" onPress={() => editMetadata({})}>确认沿用</Button>
        </div>
      </div> : <div className="metadata-banner">
        <span>{!canFetch ? "请先保存供应商，再获取模型资料。" : hasMetadata(metadata) ? "可先比较差异，再选择更新项。" : "尚无资料，可从已保存的供应商获取。"}</span>
        <Button size="sm" variant="secondary" isDisabled={busy || !canFetch || remoteChange || !str(value.remote_name).trim()}
          onPress={() => setReviewing({ version: lookup.version })}><RefreshCw />从供应商补全</Button>
      </div>}
      <h4 className="text-sm font-semibold">运行参数</h4>
      {embedding && <div className="stack">
        <TextField isRequired isReadOnly={dimensionLocked} isInvalid={!Number.isInteger(value.dimension) || Number(value.dimension) < 1}>
          <Label>向量维度 (dimension){dimensionLocked && <LockKeyhole className="lock-icon" />}</Label>
          <Input type="number" min="1" step="1" placeholder="输入正整数" value={num(value.dimension) ?? ""}
            onChange={(event) => patch({ dimension: num(event.target.valueAsNumber) })} />
          {dimensionLocked && <small className="small-note">当前 SQLite 向量空间已按 {lockedDimension ?? "现有"} 维初始化。更换维度需修改 sqlite_path 或清理旧库后重启。</small>}
        </TextField>
        <FieldSwitch label="请求维度（向量化时发送 dimensions 参数）" isSelected={value.request_dimension === true}
          onChange={(on) => patch({ request_dimension: on ? true : undefined })} />
      </div>}
      {kind === "chat" && <div className="form-flow">
        <NumberField minValue={0} step={0.05} value={num(value.temperature) ?? NaN} formatOptions={{ maximumFractionDigits: 4 }}
          onChange={n => patch({ temperature: num(n) })}><Label>温度</Label>
          <NumberField.Group><NumberField.DecrementButton /><NumberField.Input placeholder="默认" /><NumberField.IncrementButton /></NumberField.Group>
        </NumberField>
        <NumberField minValue={1} value={num(value.max_output_tokens) ?? NaN} onChange={n => patch({ max_output_tokens: num(n) })}>
          <Label>本次请求上限（Token）</Label><NumberField.Group><NumberField.Input placeholder="使用默认值" /></NumberField.Group>
        </NumberField>
        {provider?.protocol === "anthropic" && <FieldSwitch label="提示缓存断点" isSelected={caps.includes("prompt_cache_breakpoint")}
          onChange={(on) => setCaps(on ? [...caps, "prompt_cache_breakpoint"] : caps.filter((cap) => cap !== "prompt_cache_breakpoint"))} />}
      </div>}
      {kind === "judge" && (provider?.protocol === "typesafe_jev" ?
        <FieldSwitch label="允许实验性图像判别" isSelected={caps.includes("image_input")}
          onChange={enabled => setCaps(enabled ? [...caps, "image_input"] : caps.filter(cap => cap !== "image_input"))} /> :
        <p className="small-note">当前判别模型无需设置采样温度和输出上限。</p>)}
      <Accordion variant="surface" className="studio-accordion" expandedKeys={expanded && !stale ? ["metadata"] : []}
        onExpandedChange={keys => setExpanded(keys.has("metadata"))}><Accordion.Item id="metadata" isDisabled={stale}><Accordion.Heading><Accordion.Trigger>元数据<Accordion.Indicator /></Accordion.Trigger></Accordion.Heading>
        <Accordion.Panel><Accordion.Body className="stack">
          <p className="small-note">{sourceLabels[str(metadata.source)] ?? "未标注来源"}{num(metadata.fetched_at_unix_ms) !== undefined && " · 最近获取于 " + new Date(Number(metadata.fetched_at_unix_ms)).toLocaleString("zh-CN")}。仅用于展示，修改后来源记为手动。</p>
          <div className="form-flow provider-edit-fields">
            {(["context_window", "max_output"] as const).map(key =>
              <NumberField key={key} minValue={1} value={num(metadata[key]) ?? NaN} onChange={n => editMetadata({ [key]: num(n) })}>
                <Label>{metadataLabels[key]}</Label><NumberField.Group><NumberField.Input placeholder="未知" /></NumberField.Group>
              </NumberField>)}
            {(["input_modalities", "output_modalities"] as const).map(key =>
              <Modalities key={key} label={metadataLabels[key]} tags={list(metadata[key])} onChange={tags => editMetadata({ [key]: tags })} />)}
          </div>
          <small className="small-note">用逗号或回车添加模态。供应商未说明的能力请保留“未知”。</small>
          {flagKeys.map(key => <div className="metadata-flag" key={key}>
            <span>{metadataLabels[key]}</span>
            <ToggleButtonGroup size="sm" selectionMode="single" disallowEmptySelection aria-label={metadataLabels[key]}
              selectedKeys={[typeof metadata[key] === "boolean" ? String(metadata[key]) : "unknown"]}
              onSelectionChange={keys => editMetadata({ [key]: keys.has("unknown") ? undefined : keys.has("true") })}>
              {triState.map(([id, label]) => <ToggleButton id={id} key={id}>{label}</ToggleButton>)}
            </ToggleButtonGroup>
          </div>)}
        </Accordion.Body></Accordion.Panel></Accordion.Item></Accordion>
      {error && <p role="alert" className="field-error">{error}</p>}
    </Modal.Body>
    <Modal.Footer><Button variant="outline" slot="close">取消</Button><Button isDisabled={busy || stale || remoteChange} onPress={apply}>应用到草稿</Button></Modal.Footer>
  </>;
}

function Chips({ model, protocol }: { model: Fields; protocol: string }) {
  const metadata = record(model.metadata);
  const ctx = num(metadata.context_window);
  const out = num(metadata.max_output);
  const kind = effectiveKind(model, protocol);
  const flags: [string, boolean][] = [
    ["视觉", list(metadata.input_modalities).includes("image")], ["工具", metadata.supports_tools === true],
    ["推理", metadata.supports_reasoning === true], ["结构化", metadata.supports_structured_output === true],
  ];
  return <div className="model-chips">
    {ctx !== undefined && <Chip size="sm" variant="soft"><Chip.Label>上下文 {formatTokens(ctx)}</Chip.Label></Chip>}
    {out !== undefined && <Chip size="sm" variant="soft"><Chip.Label>输出 {formatTokens(out)}</Chip.Label></Chip>}
    {flags.filter(([, on]) => on).map(([name]) => <Chip key={name} size="sm" variant="soft">{name}</Chip>)}
    {kind === "embedding" && num(model.dimension) !== undefined && <Chip size="sm" variant="soft"><Chip.Label>维度 {num(model.dimension)}</Chip.Label></Chip>}
    {kind === "embedding" && model.request_dimension === true && <Chip size="sm" variant="soft">请求维度</Chip>}
    {typeof metadata.source === "string" && <Chip size="sm" variant="secondary">{sourceLabels[metadata.source] ?? metadata.source}</Chip>}
  </div>;
}

export function ModelCatalogSection({ models, providers, routes, schema, lockedDimension, dimensionLocked, discovered, lookup, savedIds, busy, onChange, onDelete, onDiscover, onUpdate }: CatalogLookup & {
  models: Fields[]; providers: ResolvedProvider[]; routes: Fields; schema: SchemaLike; lockedDimension?: number; dimensionLocked: boolean;
  busy: boolean; onUpdate: (changes: Fields[]) => void;
  onChange: (next: Fields[]) => void; onDelete: (modelId: string) => Promise<void>; onDiscover: () => void;
}) {
  const [kindFilter, setKindFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [review, setReview] = useState<{ id: string; models: Fields[]; version: number }>();
  const reviewProvider = providers.find(p => p.id === review?.id && savedIds.includes(p.id));
  const missing = models.filter(model => !hasMetadata(record(model.metadata)));
  const query = search.trim().toLowerCase();
  const protocolOf = (model: Fields) => providers.find((row) => row.id === model.provider)?.protocol;
  const visible = (missingOnly ? missing : models).filter((model) => (kindFilter === "all" || effectiveKind(model, protocolOf(model)) === kindFilter) &&
    [str(model.id), str(model.remote_name), str(model.display_name), str(model.provider)].join(" ").toLowerCase().includes(query));
  const groups = [...providers.map((provider) => ({ id: provider.id, preset: str(provider.preset), rows: visible.filter((model) => model.provider === provider.id) })),
    { id: "", preset: "", rows: visible.filter((model) => !providers.some((provider) => provider.id === model.provider)) }].filter((group) => group.rows.length);
  const target = models.find((model) => model.id === editing);
  const doomed = models.find((model) => model.id === removing);
  const refs = (id: string) => routeImpact([id], routes).map((row) => row.role);
  const replace = (next: Fields) => onChange(models.map((model) => model.id === editing ? next : model));

  return <section className="form-section"><div className="section-title">
    <div><h3>模型目录</h3><small>{models.length} 个模型</small></div>
    <Button isDisabled={busy} onPress={onDiscover}><PackageSearch />添加模型</Button></div>
    <div className="model-filters">
      <Tabs selectedKey={kindFilter} onSelectionChange={(key) => setKindFilter(String(key))}><Tabs.ListContainer><Tabs.List aria-label="模型形态筛选">
        {[["all", "全部"], ...modelKinds.map((kind) => [kind, kindLabels[kind]] as const)].map(([key, name]) => <Tabs.Tab key={key} id={key}>{name}<Tabs.Indicator /></Tabs.Tab>)}
      </Tabs.List></Tabs.ListContainer></Tabs>
      <SearchField aria-label="搜索模型" value={search} onChange={setSearch}><SearchField.Group><SearchField.SearchIcon /><SearchField.Input placeholder="搜索模型或供应商" /><SearchField.ClearButton /></SearchField.Group></SearchField>
      <ToggleButton size="sm" isSelected={missingOnly} onChange={setMissingOnly}><ListFilter />缺少资料 {missing.length}</ToggleButton>
    </div>
    {!models.length && <p className="empty-copy">模型目录为空。点击“添加模型”，从供应商拉取模型列表。</p>}
    {models.length > 0 && !groups.length && <p className="empty-state">没有符合筛选的模型</p>}
    {groups.map((group) => <div key={group.id || "orphan"} className="model-group" role="group" aria-label={"供应商 " + (group.id || "未关联")}>
      <h4><ProviderMark id={group.preset || group.id} /><span className="wrap-anywhere">{group.id || "未关联供应商"}</span>
        {!savedIds.includes(group.id) ? <small className="small-note">请先保存供应商，再补全资料</small> :
          group.rows.length > 1 && <Button className="ml-auto" variant="ghost" size="sm" isDisabled={busy}
            onPress={() => setReview({ id: group.id, models: group.rows, version: lookup.version })}>
            <RefreshCw />批量补全（{group.rows.length}）
          </Button>}
      </h4>
      <ul className="model-list">{group.rows.map((model) => {
        const id = str(model.id);
        const protocol = protocolOf(model);
        const kind = effectiveKind(model, protocol);
        const explicit = typeof model.kind === "string";
        const used = refs(id);
        const furnished = hasMetadata(record(model.metadata));
        const lookupLabel = furnished ? "比较资料" : "补全资料";
        return <li key={id} className="model-row" data-kind={kind}>
          <div className="model-main">
            <Chip size="sm" color={kind === "embedding" ? "accent" : kind === "judge" ? "warning" : "default"} variant="soft"><Chip.Label>{kindLabels[kind]}{explicit ? "" : " · 推断"}</Chip.Label></Chip>
            <strong>{str(model.display_name) || str(model.remote_name) || id}</strong>
            <code>{id}</code>
            {str(model.display_name) && <small>{str(model.remote_name)}</small>}
            {!explicit && <Button size="sm" variant="ghost" isDisabled={busy} aria-label={"写入显式 kind " + id}
              onPress={() => onChange(models.map((row) => row === model ? { ...row, kind } : row))}>写入显式 kind</Button>}
          </div>
          <Chips model={model} protocol={protocol ?? ""} />
          <small className="model-refs">{used.length ? "被引用：" + used.map(taskRoleName).join("、") : "未被路由引用"}</small>
          <div className="model-actions">
            {savedIds.includes(group.id) && <Button size="sm" variant={furnished ? "ghost" : "secondary"}
              aria-label={lookupLabel + " " + id} isDisabled={busy} onPress={() => setReview({ id: group.id, models: [model], version: lookup.version })}>
              {lookupLabel}</Button>}
            <Button size="sm" isIconOnly variant="ghost" aria-label={"编辑模型 " + id} isDisabled={busy} onPress={() => setEditing(id)}><Pencil /></Button>
            <Button size="sm" isIconOnly variant="ghost" aria-label={"删除模型 " + id} isDisabled={busy} onPress={() => setRemoving(id)}><Trash2 /></Button>
          </div>
        </li>;
      })}</ul>
    </div>)}
    <Modal.Backdrop isOpen={Boolean(review)} onOpenChange={open => { if (!open) setReview(undefined); }}>
      <Modal.Container size="lg"><Modal.Dialog className="metadata-dialog"><Modal.CloseTrigger aria-label="关闭" />
        {review && reviewProvider && lookup.version === review.version ?
          <MetadataReview provider={reviewProvider} models={review.models} lookup={lookup}
            onCancel={() => setReview(undefined)} onApply={changes => { onUpdate(changes); setReview(undefined); }} /> :
          <><Modal.Header><Modal.Heading>配置已变化</Modal.Heading></Modal.Header>
            <Modal.Body>请返回目录重新获取资料。</Modal.Body></>}
      </Modal.Dialog></Modal.Container>
    </Modal.Backdrop>
    <Modal.Backdrop isOpen={Boolean(target)} onOpenChange={(open) => { if (!open) setEditing(undefined); }}>
      <Modal.Container size="lg"><Modal.Dialog className="provider-dialog"><Modal.CloseTrigger aria-label="关闭" />
        {target && <ModelEditor key={editing} model={target} providers={providers} schema={schema} lockedDimension={lockedDimension} dimensionLocked={dimensionLocked}
          discovered={discovered} savedIds={savedIds} lookup={lookup} busy={busy} onApply={(next) => { replace(next); setEditing(undefined); }} />}
      </Modal.Dialog></Modal.Container>
    </Modal.Backdrop>
    <Modal.Backdrop isOpen={Boolean(doomed)} onOpenChange={(open) => { if (!open) setRemoving(undefined); }}>
      <Modal.Container size="sm"><Modal.Dialog><Modal.CloseTrigger aria-label="关闭" />
        {doomed && <>
          <Modal.Header><Modal.Heading>删除模型 {removing}？</Modal.Heading></Modal.Header>
          <Modal.Body className="stack">
            <p>将同时从所有路由候选中移除该模型，一次保存模型目录与任务路由两段配置。</p>
            {refs(str(removing)).length > 0 ? <ul className="impact-list" aria-label="受影响的路由候选">{refs(str(removing)).map((role) => <li key={role}>{taskRoleName(role)}（{role}）</li>)}</ul> :
              <p className="small-note">当前没有路由引用该模型。</p>}
          </Modal.Body>
          <Modal.Footer><Button variant="outline" slot="close">取消</Button><Button variant="danger-soft" isDisabled={busy} onPress={() => {
            const id = str(removing);
            setRemoving(undefined);
            void onDelete(id);
          }}>确认删除并保存</Button></Modal.Footer>
        </>}
      </Modal.Dialog></Modal.Container>
    </Modal.Backdrop>
  </section>;
}

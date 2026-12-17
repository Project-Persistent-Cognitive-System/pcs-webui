import { Alert, Button, Checkbox, Chip, Input, Label, Modal, SearchField, Tabs, TextField } from "@heroui/react";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import { ApiError, api, modelKindNames, providerModelsSchema, record, str, type DiscoveredModel, type Fields, type ProviderModels } from "./contracts";
import { buildModelSpec, effectiveKind, embeddingFit, formatTokens, hasMetadata, kindLabels, metadataChanges, metadataLabels, providerSupportsKind, modelIdFromRemoteName, modelKinds, sourceLabels, updateMetadata, type EmbeddingFit, type ModelKind, type SchemaLike } from "./model-catalog";
import { Picker } from "./picker";
import "./model-details.css";

type ResolvedProvider = Fields & { id: string; protocol: string };
export type Listing = { data: ProviderModels; fetchedAt: number; providerId: string; version: number };
export type Lookup = {
  token: string; version: number; scrub: (text: string) => string;
  onResult: (listing: Listing) => void;
};
type Load = { state: "loading" } | { state: "error"; text: string } | ({ state: "done" } & Listing);

const modeLabels: Record<string, string> = { live: "实时拉取", offline: "离线（仅内置目录）", mock: "Mock 数据", catalog: "内置目录" };
const unsupportedLabels: Record<string, string> = {
  rerank: "重排序模型", image: "图像模型", audio: "语音模型", moderation: "内容审核模型", realtime: "实时语音模型", video: "视频模型",
};
const fitLabels: Record<EmbeddingFit, string> = { native: "原生匹配", reducible: "可降维（将发送维度参数）", incompatible: "不兼容", unknown: "适配未知" };

function useListing(providerId: string, { token, version, onResult, scrub }: Lookup, initial?: Listing) {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const report = useEffectEvent(onResult);
  const clean = useEffectEvent(scrub);
  useEffect(() => {
    if (!providerId) return;
    if (!attempt && initial?.providerId === providerId && initial.version === version) {
      setLoad({ ...initial, state: "done" });
      return;
    }
    const controller = new AbortController();
    setLoad({ state: "loading" });
    api("/config/providers/models", { token, body: { provider_id: providerId }, schema: providerModelsSchema, signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        const listing = { data, providerId, version, fetchedAt: Date.now() };
        setLoad({ state: "done", ...listing });
        report(listing);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const text = error instanceof Error ? clean(error.message) : "获取模型列表失败。";
        setLoad({ state: "error", text: error instanceof ApiError && error.status === 404 ? "请确认 PCS 版本支持获取模型列表。" + text : text });
      });
    return () => controller.abort();
  }, [providerId, version, token, attempt, initial]);
  const stale = load.state === "done" && (load.providerId !== providerId || load.version !== version);
  return { load: stale ? { state: "loading" } as const : load, retry: () => setAttempt(n => n + 1) };
}

function ListingStatus({ load, scrub }: { load: Load; scrub: Lookup["scrub"] }) {
  if (load.state === "loading") return <p role="status" className="small-note">正在获取模型列表…</p>;
  if (load.state === "error") return <Alert status="danger" role="alert"><Alert.Indicator /><Alert.Content><Alert.Title>{load.text}</Alert.Title></Alert.Content></Alert>;
  const { data } = load;
  return <>
    <div className="discovery-status" role="status">
      <Chip size="sm" variant="soft" color={data.ok ? "success" : "warning"} data-mode={data.mode}>
        {data.source === "registry" && data.mode === "live" ? "回退到内置目录" : modeLabels[data.mode ?? ""] ?? "未知模式"}
      </Chip>
      <span>{new Date(load.fetchedAt).toLocaleTimeString("zh-CN")}</span>
      {data.latency_ms != null && <span>{data.latency_ms} ms</span>}
      {data.ok && <small>{scrub(data.message ?? "")}</small>}
    </div>
    {!data.ok && <Alert status="warning" role="alert"><Alert.Indicator /><Alert.Content><Alert.Title>{scrub(data.message ?? "获取失败，已列出内置目录")}</Alert.Title></Alert.Content></Alert>}
    {data.truncated && <p className="small-note">列表过长，仅返回部分条目。未匹配到的模型可能仍然可用。</p>}
  </>;
}

function fieldText(value: unknown) {
  if (typeof value === "boolean") return value ? "支持" : "不支持";
  if (typeof value === "number") return value.toLocaleString("zh-CN");
  if (Array.isArray(value) && value.length) return value.join("、");
  return "未知";
}

/** One discovery request per provider, including when the same remote name has several local aliases. */
export function MetadataReview({ provider, models, lookup, initial, onCancel, onApply, editing }: {
  provider: ResolvedProvider; models: Fields[]; lookup: Lookup; initial?: Listing;
  onCancel: () => void; onApply: (changed: Fields[]) => void; editing?: boolean;
}) {
  const { load, retry } = useListing(provider.id, lookup, initial);
  const status = <>
    <div className="split-header"><div className="metadata-scope"><b>{provider.id}</b> · 已保存的供应商</div>
      <Button variant="outline" size="sm" isDisabled={load.state === "loading"} onPress={retry}><RefreshCw />重新获取</Button>
    </div>
    <ListingStatus load={load} scrub={lookup.scrub} />
  </>;
  return <>
    <Modal.Header><Modal.Heading>补全模型资料</Modal.Heading></Modal.Header>
    {load.state === "done" ? <MetadataDiff key={load.fetchedAt} status={status}
      listing={load} models={models} provider={provider} onApply={onApply} editing={editing} onCancel={onCancel} /> :
      <><Modal.Body className="stack">{status}</Modal.Body>
        <Modal.Footer><Button variant="outline" onPress={onCancel}>返回</Button></Modal.Footer></>}
  </>;
}

function MetadataDiff({ listing, models, provider, onApply, onCancel, editing, status }: {
  listing: Listing; models: Fields[]; provider: ResolvedProvider; onCancel: () => void;
  onApply: (changed: Fields[]) => void; editing?: boolean; status: React.ReactNode;
}) {
  const [overrides, setOverrides] = useState(new Map<string, boolean>());
  const remote = useMemo(() => new Map(listing.data.models.map(row => [row.remote_name, row])), [listing.data]);
  const names = new Map<string, number>();
  for (const model of models) {
    const name = str(model.remote_name);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  const rows = models.map((model) => {
    const id = str(model.id);
    const name = str(model.remote_name);
    const item = remote.get(name);
    const duplicate = (names.get(name) ?? 0) > 1;
    const reason = !item ? "本次列表没有匹配项，原资料保留" :
      model.provider !== provider.id || effectiveKind(model, provider.protocol) !== item.kind ? "模型形态不匹配，已跳过" :
      !hasMetadata(item) ? "仅返回名称或形态，没有可补全的资料" : "";
    const changes = !item || reason ? [] : metadataChanges(record(model.metadata), item).map(change => {
      const key = id + ":" + change.key;
      return { ...change, keyId: key, checked: overrides.get(key) ?? (!change.conflict && !duplicate) };
    });
    return { id, name, item, model, changes, reason, duplicate };
  });
  const selected = rows.flatMap(row => row.changes.filter(change => change.checked));
  const conflicts = selected.filter(change => change.conflict).length;
  function commit() {
    const changed: Fields[] = [];
    for (const { model, item, changes } of rows) {
      if (!item) continue;
      const keys = new Set(changes.filter(c => c.checked).map(c => c.key));
      const next = updateMetadata(model, provider, item, keys, listing.fetchedAt);
      if (next !== model) changed.push(next);
    }
    if (changed.length) onApply(changed);
  }
  return <>
    <Modal.Body className="stack">
    {status}
    <p className="small-note">只更新勾选的展示资料。已有值默认保留，运行参数、能力开关和任务路由不变。</p>
    {rows.map(({ id, name, model, item, changes, reason, duplicate }) => <section className="metadata-comparison" key={id} aria-label={id + " 资料差异"}>
      <div className="metadata-identity"><strong>{id}</strong><span>{name}</span>
        {item?.metadata_source && <Chip size="sm" variant="soft">{listing.data.mode === "mock" ? "模拟数据" : sourceLabels[item.metadata_source]}</Chip>}
      </div>
      {duplicate && <small>同一远端名有多个本地配置，请按模型标识勾选。</small>}
      {record(model.metadata).source === "manual" && <small>含手动资料，保留的值将继续标为手动。</small>}
      {!changes.length ? <p className="small-note">{reason || "已知资料一致，无需更新"}</p> :
        <div className="metadata-fields">{changes.map(({ keyId, key, conflict, before, after, checked }) =>
          <Checkbox key={key} data-conflict={conflict} data-picked={checked} isSelected={checked}
            onChange={on => setOverrides(new Map(overrides).set(keyId, on))}>
            <Checkbox.Content className="metadata-choice">
              <Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
              <Label>{metadataLabels[key]}</Label>
              <span className="metadata-values"><span>{fieldText(before)}</span><ArrowRight aria-label="改为" /><strong>{fieldText(after)}</strong></span>
              <small>{conflict ? checked ? "覆盖原值" : "保留原值" : checked ? "补全" : "跳过"}</small>
            </Checkbox.Content>
          </Checkbox>)}</div>}
    </section>)}
    </Modal.Body>
    <Modal.Footer className="metadata-apply">
      <span role="status">补全 {selected.length - conflicts} 项 · 覆盖 {conflicts} 项</span>
      <Button variant="outline" size="sm" onPress={onCancel}>返回</Button>
      <Button size="sm" isDisabled={!selected.length} onPress={commit}>{editing ? "填入编辑器" : "应用到草稿"}</Button>
    </Modal.Footer>
  </>;
}

export function DiscoveryDialog({ providers, savedIds, models, schema, lockedDimension, lookup, initialProvider, onClose, onAdd, onUpdate }: {
  providers: ResolvedProvider[]; savedIds: string[]; models: Fields[]; schema: SchemaLike; lockedDimension?: number | null;
  lookup: Lookup; initialProvider?: string; onClose: () => void;
  onAdd: (specs: Fields[]) => void; onUpdate: (changed: Fields[]) => void;
}) {
  const saved = providers.filter((row) => savedIds.includes(row.id));
  const unsaved = providers.filter((row) => !savedIds.includes(row.id));
  const [providerId, setProviderId] = useState(initialProvider ? saved.find(row => row.id === initialProvider)?.id ?? "" : saved[0]?.id ?? "");
  const { load, retry } = useListing(providerId, lookup);
  const [reviewing, setReviewing] = useState<string>();
  const [kindFilter, setKindFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [manualName, setManualName] = useState("");
  const [manualKind, setManualKind] = useState<ModelKind>("chat");
  const provider = saved.find((row) => row.id === providerId);
  const protocol = provider?.protocol;

  const rows = load.state === "done" ? load.data.models : [];
  const query = search.trim().toLowerCase();
  const shown = rows.filter((row) => (kindFilter === "all" || row.kind === kindFilter) &&
    [row.remote_name, row.display_name ?? ""].join(" ").toLowerCase().includes(query));
  const added = (row: DiscoveredModel) => models.some((model) => model.provider === providerId && model.remote_name === row.remote_name);
  const fitOf = (row: DiscoveredModel) => row.kind === "embedding" ? embeddingFit({ ...row }, lockedDimension) : undefined;
  function blocker(row: DiscoveredModel) {
    if (added(row)) return "已添加";
    if (!row.kind) return "PCS 暂不支持：" + (unsupportedLabels[row.unsupported_reason ?? ""] ?? "无法使用的模型类型");
    if (!providerSupportsKind(schema, row.kind, provider)) return "该供应商协议不支持此形态";
    if (fitOf(row) === "incompatible" && lockedDimension) return "与锁定的 " + lockedDimension + " 维不兼容";
    return "";
  }
  const taken = () => models.map((model) => str(model.id));

  function addPicked() {
    const ids = taken();
    const specs = rows.filter((row) => picked.includes(row.remote_name) && !blocker(row)).map((row) => {
      const id = modelIdFromRemoteName(row.remote_name, ids);
      ids.push(id);
      return buildModelSpec(row, { id, provider: providerId, protocol, lockedDimension, now: Date.now() });
    });
    if (specs.length) { onAdd(specs); onClose(); }
  }
  function addManual() {
    const name = manualName.trim();
    if (!name || !provider || !effectiveManual) return;
    const spec = buildModelSpec({ remote_name: name, kind: effectiveManual }, { id: modelIdFromRemoteName(name, taken()), provider: providerId, protocol, lockedDimension, now: Date.now() });
    onAdd([spec]);
    onClose();
  }
  const manualKinds = modelKinds.filter((kind) => providerSupportsKind(schema, kind, provider));
  const effectiveManual = manualKinds.includes(manualKind) ? manualKind : manualKinds[0];

  return <Modal.Backdrop isOpen onOpenChange={(open) => { if (!open) onClose(); }}>
    <Modal.Container size="lg"><Modal.Dialog className={reviewing ? "metadata-dialog" : "discovery-dialog"}><Modal.CloseTrigger aria-label="关闭" />
      {reviewing && provider && load.state === "done" ? <MetadataReview provider={provider} lookup={lookup} initial={load}
        models={models.filter(model => model.provider === providerId && model.remote_name === reviewing)}
        onCancel={() => setReviewing(undefined)} onApply={changed => { onUpdate(changed); setReviewing(undefined); }} /> : <>
      <Modal.Header><Modal.Heading>添加模型</Modal.Heading></Modal.Header>
      <Modal.Body className="stack discovery-body">
        {!saved.length ? <p className="empty-copy">还没有已保存的供应商。请先在“供应商”分区保存供应商，再来获取模型。</p> : <>
          <div className="discovery-toolbar">
            <Picker label="供应商" value={providerId} options={saved.map((row) => [row.id, row.id] as const)} onChange={id => { setProviderId(id); setPicked([]); }} />
            <Button variant="outline" size="sm" isDisabled={!providerId || load.state === "loading"} onPress={() => { retry(); setPicked([]); }}><RefreshCw />重新获取</Button>
          </div>
          {unsaved.length > 0 && <p className="small-note">{unsaved.map((row) => row.id).join("、")} 尚未保存，请先在供应商分区保存后再获取模型。</p>}
          {providerId && <ListingStatus load={load} scrub={lookup.scrub} />}
          {load.state === "done" && <>
            <div className="model-filters">
              <Tabs selectedKey={kindFilter} onSelectionChange={(key) => setKindFilter(String(key))}><Tabs.ListContainer><Tabs.List aria-label="模型形态筛选">
                {[["all", "全部"], ...modelKinds.map((kind) => [kind, kindLabels[kind]] as const)].map(([key, name]) => <Tabs.Tab key={key} id={key}>{name}<Tabs.Indicator /></Tabs.Tab>)}
              </Tabs.List></Tabs.ListContainer></Tabs>
              <SearchField aria-label="搜索发现的模型" value={search} onChange={setSearch}><SearchField.Group><SearchField.SearchIcon /><SearchField.Input placeholder="搜索模型名" /><SearchField.ClearButton /></SearchField.Group></SearchField>
            </div>
            <ul className="discover-list" aria-label="可添加的模型">{shown.map((row) => {
              const reason = blocker(row);
              const fit = fitOf(row);
              return <li key={row.remote_name} className="discover-row" data-disabled={Boolean(reason && reason !== "已添加") || undefined} data-unsupported={!row.kind || undefined}>
                <Checkbox aria-label={"选择 " + row.remote_name} isDisabled={Boolean(reason)} isSelected={picked.includes(row.remote_name)}
                  onChange={(on) => setPicked(on ? [...picked, row.remote_name] : picked.filter((name) => name !== row.remote_name))}>
                  <Checkbox.Content aria-label={"选择 " + row.remote_name}><Checkbox.Control><Checkbox.Indicator /></Checkbox.Control></Checkbox.Content></Checkbox>
                <div className="discover-main">
                  <strong>{row.remote_name}</strong>
                  {row.display_name && row.display_name !== row.remote_name && <small>{row.display_name}</small>}
                  <div className="model-chips">
                    {row.kind && <Chip size="sm" variant="soft">{modelKindNames[row.kind]}</Chip>}
                    {row.kind_source && <Chip size="sm" variant="secondary">{sourceLabels[row.kind_source] ?? row.kind_source}</Chip>}
                    {row.context_window ? <Chip size="sm" variant="soft"><Chip.Label>上下文 {formatTokens(row.context_window)}</Chip.Label></Chip> : null}
                    {row.max_output ? <Chip size="sm" variant="soft"><Chip.Label>输出 {formatTokens(row.max_output)}</Chip.Label></Chip> : null}
                    {row.input_modalities?.includes("image") && <Chip size="sm" variant="soft">视觉</Chip>}
                    {row.supports_tools === true && <Chip size="sm" variant="soft">工具</Chip>}
                    {row.supports_reasoning === true && <Chip size="sm" variant="soft">推理</Chip>}
                    {row.supports_structured_output === true && <Chip size="sm" variant="soft">结构化</Chip>}
                    {row.kind === "embedding" && row.default_dimension ? <Chip size="sm" variant="soft"><Chip.Label>默认 {row.default_dimension} 维</Chip.Label></Chip> : null}
                    {row.deprecated === true && <Chip size="sm" color="warning" variant="soft">已弃用</Chip>}
                  </div>
                </div>
                <div className="discover-state">
                  {reason ? <small>{reason}</small> : fit && <small data-fit={fit}>{fitLabels[fit]}</small>}
                  {reason === "已添加" && row.kind && <Button size="sm" variant="secondary" aria-label={"补全资料 " + row.remote_name}
                    onPress={() => setReviewing(row.remote_name)}>补全资料</Button>}
                </div>
              </li>;
            })}</ul>
            {!shown.length && <p className="empty-state">没有符合筛选的模型。可在下方手动添加。</p>}
          </>}
          <fieldset className="manual-add field-group-body"><legend>手动添加</legend>
            <div className="form-flow">
              <TextField value={manualName} onChange={setManualName}><Label>远端模型名</Label><Input placeholder="如 my-model-v1 或部署名" /></TextField>
              <Picker label="模型形态" value={effectiveManual ?? ""} options={manualKinds.map((kind) => [kind, modelKindNames[kind]] as const)} onChange={(kind) => setManualKind(kind as ModelKind)} />
              <Button variant="outline" isDisabled={!manualName.trim() || !effectiveManual} onPress={addManual}>手动添加</Button>
            </div>
          </fieldset>
        </>}
      </Modal.Body>
      <Modal.Footer><Button variant="outline" slot="close">关闭</Button>
        <Button isDisabled={!picked.length} onPress={addPicked}>添加所选{picked.length ? "（" + picked.length + "）" : ""}</Button></Modal.Footer>
      </>}
    </Modal.Dialog></Modal.Container>
  </Modal.Backdrop>;
}

import { Alert, Button, Card, Chip, ListBox, Modal, Spinner, Tabs, toast } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowRight, Check, Puzzle, RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type Principal } from "./contracts";
import { PluginControl } from "./plugin-fields";
import { PluginConnection } from "./plugin-connection";
import { changedSettings, fieldError, fieldsOf, instancesSchema, pluginDefaults, pluginSettingsSchema,
  settingsPayload, updateField, validationSchema, visibleField, type PluginDraft, type PluginInstance, type PluginPreview,
  type PluginSettings } from "./plugin-schema";
import { useWorkspaceSearch } from "./routing";
import "./plugin-workspace.css";

type Draft = {doc: PluginSettings; values: PluginDraft};
const statusNames: Record<string,string> = { active:"运行中", ready:"就绪", pending:"等待生效", starting:"启动中",
  stopped:"已停止", failed:"启动失败", disabled:"已停用", error:"异常", offline:"离线" };
function stateName(state:string) { return Object.hasOwn(statusNames,state) ? statusNames[state] : state; }
const settingsKey = (id:string) => ["pcs", "plugins", "settings", id];
const listKey = ["pcs","plugins","instances"];

export function PluginWorkspace({ token, principal, onDraftChange, onRefresh, children }: {
  token:string; principal?: Principal; onDraftChange:(dirty:boolean) => void; onRefresh:()=>void; children:ReactNode;
}) {
  const client = useQueryClient();
  const [tab,setTab] = useState("instances");
  const search = useWorkspaceSearch();
  const [selected,select] = useState(search.get("instance") ?? "");
  useEffect(() => {
    const id = search.get("instance");
    if (id) { select(id); setTab("instances"); }
  }, [search]);
  const [drafts,setDrafts] = useState(new Map<string, Draft>());
  const [working,setWorking] = useState(false);
  const list = useQuery({
    queryKey:listKey, queryFn:({signal}) => api("/plugins/instances", {token,signal,schema:instancesSchema}),
    enabled:Boolean(principal), retry:false, gcTime:0, refetchInterval:query =>
      query.state.data?.instances.some(item => ["pending","starting"].includes(item.state)) ? 1800 : false,
  });
  useEffect(() => { onDraftChange(drafts.size > 0); }, [drafts.size, onDraftChange]);
  const items = list.data?.instances ?? [];
  const active = selected ? items.find(item => item.instance === selected) : items[0];
  const legacy = list.error instanceof ApiError && list.error.status === 404;
  if (!principal || legacy) return <>{legacy && <Button size="sm" variant="secondary" className="self-end" onPress={onRefresh}><RefreshCw />刷新目录</Button>}{children}</>;
  const tasks = principal.running_tasks;
  function update(instance:string, draft?: Draft) {
    setDrafts(all => {
      const next = new Map(all);
      if (draft) next.set(instance,draft);
      else next.delete(instance);
      return next;
    });
  }
  function refresh() {
    void client.invalidateQueries({queryKey:["pcs","plugins"]});
    onRefresh();
  }
  return <>
    <div className="plugin-toolbar">
      <Tabs className="studio-tabs" selectedKey={tab} isDisabled={working} onSelectionChange={key => setTab(String(key))}>
        <Tabs.ListContainer><Tabs.List aria-label="插件工作区">
          <Tabs.Tab id="instances">插件实例{drafts.size > 0 && <span aria-label="有未保存修改" className="draft-dot" />}<Tabs.Indicator /></Tabs.Tab>
          <Tabs.Tab id="actions">动作目录<Tabs.Indicator /></Tabs.Tab>
        </Tabs.List></Tabs.ListContainer>
      </Tabs>
      <Button size="sm" variant="secondary" isDisabled={working} isPending={list.isFetching} onPress={refresh}><RefreshCw />刷新目录</Button>
    </div>
    {tab === "actions" ? children : list.isPending ? <Spinner aria-label="读取插件实例" /> :
      list.isError ? <p role="alert">暂时无法读取实例。可重新同步，或切换到动作目录。</p> :
      !active ? <div className="empty-state"><Puzzle />
        <p>{selected ? "此插件实例已不可用。" : "尚无已授权的进程插件实例。"}</p>
        {selected && <Button variant="secondary" onPress={() => { update(selected); select(""); }}>
          {drafts.has(selected) ? "放弃此实例草稿并返回列表" : "返回列表"}</Button>}</div> :
      <Card className="plugin-workbench">
        <Card.Content>
          <ListBox aria-label="选择插件实例" className="plugin-instances" selectionMode="single" disallowEmptySelection
            disabledKeys={working ? items.map(item => item.instance) : []}
            selectedKeys={[active.instance]} onSelectionChange={keys => { if(keys !== "all" && keys.size) select(String([...keys][0])); }}>
            {items.map(item => <ListBox.Item key={item.instance} id={item.instance} textValue={item.instance}>
              <Puzzle aria-hidden="true" className="size-4 shrink-0" />
              <div className="grid min-w-0 flex-1 gap-1">
                <strong className="wrap-anywhere">{item.instance}</strong>
                <small className="text-muted wrap-anywhere">{item.id} · {item.arena}</small>
              </div>
              {drafts.has(item.instance) && <span className="draft-dot" aria-label="未保存" />}
              <ListBox.ItemIndicator />
            </ListBox.Item>)}
          </ListBox>
          <div className="plugin-detail" key={active.instance}>
            <header className="plugin-overview">
              <div><div className="wrap-actions"><h2>{active.instance}</h2>
                <Chip variant="soft" color={["active","ready"].includes(active.state) ? "success" : "default"}>{stateName(active.state)}</Chip>
              </div><p className="small-note">{active.id} · {active.version} · 场域 {active.arena}</p></div>
              <div className="small-note">{active.generation && <span title={active.generation}>代次 <code>{active.generation.slice(-8)}</code></span>}</div>
            </header>
            {active.generation && <PluginConnection key={active.generation} instance={active.instance}
              generation={active.generation} token={token} onRefresh={refresh} />}
            {active.configurable ? <SettingsEditor instance={active} token={token} draft={drafts.get(active.instance)}
              onDraft={draft => update(active.instance, draft)} onRefresh={refresh} onWorking={setWorking}
              running={tasks.filter(task => task.action_id.startsWith("ext." + active.instance + ".") && task.arena_key === active.arena).length} /> :
              <p className="small-note">此插件未声明可编辑设置。</p>}
          </div>
        </Card.Content>
      </Card>}
  </>;
}

function SettingsEditor({ instance, token, draft, onDraft, onRefresh, onWorking, running }: {
  instance: PluginInstance; token:string; draft?: Draft; onDraft:(draft?:Draft)=>void;
  onRefresh:()=>void; onWorking:(value:boolean)=>void; running:number;
}) {
  const id = instance.instance;
  const client = useQueryClient();
  const path = "/plugins/instances/" + id + "/settings";
  const key = settingsKey(id);
  const latest = useQuery({
    queryKey:key, queryFn:async ({signal}) => {
      const result = await api(path,{token,schema:pluginSettingsSchema,signal});
      if (result.instance !== id) throw new Error("实例标识不一致");
      return result;
    }, retry:false, gcTime:0, refetchOnWindowFocus:false,
  });
  const [selection, setSelection] = useState("");
  const [notice,setNotice] = useState("");
  const [attempted,setAttempted] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<PluginPreview>();
  const doc = draft?.doc ?? latest.data;
  if (!doc) return latest.isPending ? <Spinner aria-label="读取设置" /> : <div role="alert">
    <p className="mb-3 text-sm">暂时无法读取此插件的设置声明。</p>
    <Button size="sm" variant="secondary" onPress={() => void latest.refetch()}>重试</Button></div>;
  const values = draft?.values ?? pluginDefaults(doc);
  const changes = changedSettings(doc, values);
  const stale = conflict || Boolean(draft && latest.data && latest.data.revision !== doc.revision);
  const pages = doc.ui_schema.pages;
  const page = pages.find(p => p.id === selection) ?? pages[0];
  const payload = settingsPayload(doc, values);
  const errors = new Map(fieldsOf(doc).map(field => [field.key, fieldError(doc,field,values)]));
  const issue = pages.find(p => p.groups.some(group => group.fields.some(field => errors.get(field.key))));
  const saving = (value:boolean) => { setBusy(value); onWorking(value); };
  const outOfDate = () => { setPreview(undefined); setConflict(true); void latest.refetch(); };
  function discard() { setAttempted(false); setConflict(false); setNotice(""); setPreview(undefined); onDraft(); }
  async function submit(confirm: boolean) {
    if (busy || stale || !draft || !doc) return;
    if (issue) { setAttempted(true); setSelection(issue.id); setNotice("请检查「" + issue.title + "」中的字段。"); return; }
    setNotice("");
    saving(true);
    try {
      const body = {revision:doc.revision, settings:payload};
      if (!confirm) {
        const result = await api(path + "/validate",{token,body,schema:validationSchema});
        if (result.valid) setPreview(result);
        else setNotice(result.errors.join(" · ") || "请检查配置后重试。");
      } else {
        const result = await api(path,{token,body:{...body,confirm:true},method:"PUT",schema:pluginSettingsSchema});
        if (result.instance !== id || result.revision === doc.revision) throw new Error("回执不匹配");
        client.setQueryData(key,result);
        discard();
        toast.success("设置已保存 · " + stateName(result.state));
        onRefresh();
      }
    } catch (error) {
      setPreview(undefined);
      if (error instanceof ApiError && error.status === 409) outOfDate();
      else setNotice(confirm ? "未能确认保存结果，请同步实例并核对当前代次。" : "配置校验未通过，请检查字段和资源绑定。");
    } finally { saving(false); }
  }
  return <>
    {pages.length > 1 && <Tabs variant="secondary" className="studio-tabs" selectedKey={page.id} isDisabled={busy}
      onSelectionChange={key => setSelection(String(key))}>
      <Tabs.ListContainer><Tabs.List aria-label="插件设置页">
        {pages.map(p => <Tabs.Tab id={p.id} key={p.id}>{p.title}<Tabs.Indicator /></Tabs.Tab>)}
      </Tabs.List></Tabs.ListContainer>
    </Tabs>}
    <div className="plugin-page" key={page.id}>
      {!page.groups.some(g => g.fields.some(f => visibleField(f,values))) &&
        <div className="py-4"><p className="text-sm">当前选择的模式无需配置「{page.title}」。</p>
          <Button className="mt-3" size="sm" variant="secondary" onPress={() => setSelection(pages[0].id)}>返回{pages[0].title}</Button>
        </div>}
      {page.groups.map((group,i) => {
        const fields = group.fields.filter(field => visibleField(field,values));
        return fields.length ? <section className="plugin-group" key={i}>
          <h3>{group.title}</h3><div className="plugin-grid">
            {fields.map(field => <PluginControl key={field.widget === "credential" && field.visible_if ?
              field.key + "/" + String(values[field.visible_if.field]) : field.key} doc={doc} field={field} values={values} token={token}
              disabled={busy} error={attempted || values[field.key] != null || doc.settings[field.key] != null ?
                errors.get(field.key) : undefined} onTransfer={saving} onConflict={outOfDate}
              onChange={value => {
                const next = updateField(doc, values, field.key, value);
                setNotice("");
                onDraft(changedSettings(doc,next).length ? {doc,values:next} : undefined);
              }} />)}
          </div>
        </section> : null;
      })}
    </div>
    {stale && <Alert status="warning" role="alert"><Alert.Indicator><AlertCircle /></Alert.Indicator>
      <Alert.Content><Alert.Title>实例或关联目录已更改</Alert.Title><Alert.Description>草稿已保留。请核对变更，重新载入后再编辑。</Alert.Description>
        <Button className="mt-2" variant="secondary" size="sm" isDisabled={busy} onPress={async () => {
          if ((await latest.refetch()).isSuccess) discard();
        }}>放弃草稿并载入新版本</Button>
      </Alert.Content></Alert>}
    {notice && <p role="alert" className="text-sm text-danger-soft-foreground">{notice}</p>}
    <footer className="plugin-save">
      <span className="small-note" role="status">{draft ? "已修改 " + changes.length + " 项" : "已与实例配置同步"}</span>
      {draft && <Button size="sm" variant="ghost" isDisabled={busy} onPress={discard}>放弃修改</Button>}
      <Button size="sm" isDisabled={!draft || stale || busy} onPress={() => void submit(false)}>预览修改<ArrowRight /></Button>
    </footer>
    <Modal.Backdrop isOpen={Boolean(preview)} isDismissable={!busy} onOpenChange={open => { if(!open && !busy) setPreview(undefined); }}>
      <Modal.Container><Modal.Dialog><Modal.Header><Modal.Heading>确认更新 {id}</Modal.Heading></Modal.Header>
        <Modal.Body className="stack">
          <p className="text-sm">仅更新当前实例。{running ? "当前有 " + running + " 个在途任务，重载可能中断任务。" : "保存后请核对实例状态。"}</p>
          <ul className="divide-y divide-separator text-sm">{changes.map(f => <li className="flex flex-wrap justify-between gap-2 py-2" key={f.key}>
            <span>{f.label}</span><span className="wrap-anywhere text-muted">{!visibleField(f,values) ? "切换设置后停用" :
              ["credential","media-resource"].includes(f.widget) ? values[f.key] ? "已绑定新的引用" : "解除绑定" :
                previewValue(doc.settings[f.key], f.widget === "provider-picker" ? doc : undefined) + " → " +
                previewValue(values[f.key], f.widget === "provider-picker" ? doc : undefined)}</span></li>)}</ul>
          {preview?.changes.filter(message => !fieldsOf(doc).some(f => f.key === message)).map((message,i) =>
            <p key={i} className="small-note wrap-anywhere">{message}</p>)}
          {changes.some(f => f.widget === "provider-picker") &&
            <p className="small-note">已切换供应商，请核对关联的模型、密钥和数据发送范围。</p>}
        </Modal.Body><Modal.Footer>
          <Button variant="ghost" isDisabled={busy} onPress={() => setPreview(undefined)}>继续编辑</Button>
          <Button isPending={busy} isDisabled={busy || stale} onPress={() => void submit(true)}><Check />确认保存</Button>
        </Modal.Footer>
      </Modal.Dialog></Modal.Container>
    </Modal.Backdrop>
  </>;
}
function previewValue(value:unknown,doc?:PluginSettings) {
  if (value == null || value === "") return "未设置";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (Array.isArray(value)) return value.join("、") || "空";
  if (typeof value === "object") {
    const labels: Record<string,string> = {temperature:"温度",max_tokens:"最大输出",max_output_tokens:"最大输出",
      frequency_penalty:"频率惩罚", presence_penalty:"存在惩罚", top_p:"Top P", seed:"随机种子",reasoning_effort:"推理强度"};
    return Object.entries(value).map(([k,v]) => (Object.hasOwn(labels,k) ? labels[k] : k) + " " + String(v)).join("、") || "默认";
  }
  if (!doc) return String(value);
  return [...doc.catalog.providers,...(doc.catalog.private?.providers ?? [])].find(p => p.id === value)?.label ?? String(value);
}

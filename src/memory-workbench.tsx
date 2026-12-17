import { Button, Card, Chip, Label, SearchField, Spinner } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronLeft, ChevronRight, Crosshair, History, Pencil, Plus, RefreshCw, X } from "lucide-react";
import { useMemo, useState } from "react";
import { api, disclosureNames, disclosureTiers, type Arena, type DisclosureTier } from "./contracts";
import { FieldSwitch } from "./field-switch";
import { MemoryAtlas } from "./memory-atlas";
import { MemoryEditor, graphSchema, sourceNames, tierOptions, type Entity, type Episode, type MemoryPage } from "./memory-editor";
import { entityKey, episodeKey, memoryEvidence, visibleNetwork, type Evidence, type MemoryWave, type Network } from "./memory-network";
import { Picker } from "./picker";
import { dateTime, InfoTip, LabelChips } from "./presentation";
import { navigate, paths, useWorkspaceSearch } from "./routing";
import { queryTraces } from "./trace-history";
import "./memory-workbench.css";

type Props = {
  mode: "graph" | "episodes"; token: string; mock?: boolean; arenas: Arena[]; entities: Entity[];
  busy: boolean; onInvalidate: (id: string, afterExpire?: () => void) => void;
  onDisclosure: (change: { id: string; from: DisclosureTier; to: DisclosureTier }) => void;
  onSaved: (revised: boolean) => void;
};
const emptyPage: MemoryPage = { episodes: [], entities: [], edges: [], next_cursor: null };
const emptyWave = { wave: "" };
const waveKey = (item: MemoryWave) => item.wave ? JSON.stringify([item.wave, item.run]) : "none";
const names = (people: Entity[]) => new Map(people.map(person => [person.entity_id, person.canonical_name]));
const expired = (row: Episode) => row.valid_until_unix_ms !== null && row.valid_until_unix_ms <= Date.now();

function network(page: MemoryPage, term: string, proof: Map<string, Evidence>): Network {
  const search = term.trim().toLowerCase();
  const people = names(page.entities);
  const matches = page.episodes.filter(row => !search ||
    [row.episode_id, row.content, row.reason ?? "", ...row.entity_ids.flatMap(id => [id, people.get(id) ?? ""])]
      .some(value => value.toLowerCase().includes(search)));
  const linked = new Set(matches.flatMap(row => row.entity_ids));
  const nodes: Network["nodes"] = matches.map(row => ({
    key: episodeKey(row.episode_id), text: row.content, kind: "episode", expired: expired(row), ...proof.get(row.episode_id),
  }));
  for (const [id, text] of people) if (!search || linked.has(id)) nodes.push({ key: entityKey(id), text, kind: "entity" });
  const edges = page.edges.map(({ source, target, kind, score }) => ({
    kind, from: episodeKey(source), to: kind === "entity" ? entityKey(target) : episodeKey(target), score: score ?? undefined,
  }));
  return visibleNetwork({ nodes, edges }, "", true);
}

function WavePicker({ arena, token, selected, change, partial, missing }: {
  arena: string; token: string; selected: MemoryWave; change: (next: MemoryWave) => void;
  partial: boolean; missing: boolean;
}) {
  const recent = useQuery({
    queryKey: ["pcs", "memory", "waves", arena], gcTime: 0, retry: false,
    enabled: Boolean(arena), refetchOnWindowFocus: false,
    queryFn: ({ signal }) => queryTraces(token, { arena_key: arena, kind: "PlanningMemory", limit: 100 }, signal),
  });
  const options = new Map<string, { value: MemoryWave; name: string }>();
  options.set("none", { value: emptyWave, name: "不叠加波次" });
  for (const row of recent.data?.events ?? []) {
    if (row.kind !== "PlanningMemory" || !row.wave_id || row.arena_key !== arena) continue;
    const value = { wave: row.wave_id, run: row.run_id };
    options.set(waveKey(value), { value, name: dateTime(row.at_ms) + " · " + value.wave });
  }
  if (selected.wave && !options.has(waveKey(selected))) options.set(waveKey(selected), { value: selected, name: selected.wave });
  return <div className="memory-wave">
    <Picker label="认知波次" options={Array.from(options, ([key, item]) => [key, item.name])}
      disabled={!selected.wave && options.size === 1} value={waveKey(selected)}
      onChange={key => change(options.get(key)?.value ?? emptyWave)} />
    {(missing || partial || options.size === 1) && <p className="small-note">{
      partial ? "摘要有缺口，只展示已核实的关联。" : missing ? "没有可核对的波次摘要。" :
        recent.isPending ? "正在读取波次…" : recent.isError ? "波次摘要暂不可用。" :
        recent.data?.retention_hours === 0 ? "遥测历史已关闭。" : "暂无规划记忆摘要。"
    }</p>}
  </div>;
}

function Inspector({ page, selected, graph, busy, onDisclosure, onInvalidate, edit, choose, focus, focusKey }: Pick<Props, "busy" | "onDisclosure" | "onInvalidate"> & {
  page: MemoryPage; selected: string; graph: Network; edit: (row: Episode) => void; choose: (key: string) => void;
  focus: (key: string, history?: boolean) => void; focusKey: string;
}) {
  const row = page.episodes.find(ep => episodeKey(ep.episode_id) === selected);
  const person = page.entities.find(item => entityKey(item.entity_id) === selected);
  const current = graph.nodes.find(n => n.key === selected);
  const links = visibleNetwork(graph, selected, true).edges;
  const byKey = new Map(graph.nodes.map(n => [n.key, n]));
  if (!current) return <aside className="memory-inspector"><p className="small-note">选中记录以查看正文、关联和修订历史。</p></aside>;
  return <aside className="memory-inspector" aria-label="记忆详情">
    <div className="section-title"><h3 className="font-semibold">{person ? "实体关联" : "情景详情"}</h3>
      <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => focus(focusKey === selected ? "" : selected, row && expired(row))}>
        <Crosshair />{focusKey === selected ? "退出聚焦" : "聚焦关联"}</Button>
    </div>
    {person && <div><strong>{person.canonical_name}</strong><p className="small-note">{person.entity_id}</p></div>}
    {row && <>
      <div className="wrap-actions"><LabelChips label={row.label} />
        {expired(row) && <Chip size="sm" variant="soft"><Chip.Label>已过期</Chip.Label></Chip>}
        {current.evidence && <Chip size="sm" color={current.broadcast ? "success" : "default"} variant="soft"><Chip.Label>{current.evidence}</Chip.Label></Chip>}
      </div>
      <p className="whitespace-pre-wrap leading-relaxed">{row.content}</p>
      <div className="small-note">
        <p>{row.source_type ? (sourceNames[row.source_type] ?? row.source_type) + " · " : ""}{dateTime(row.created_unix_ms)}</p>
        <p className="mono">{row.episode_id}</p>
        {row.valid_until_unix_ms !== null && <p>过期时间 · {dateTime(row.valid_until_unix_ms)}</p>}
        {row.original_disclosure && row.original_disclosure !== row.disclosure && <p>写入时披露 · {disclosureNames[row.original_disclosure]}</p>}
      </div>
      {row.reason && <p className="memory-reason"><strong>修订原因</strong>{row.reason}</p>}
      {row.previous_id && !byKey.has(episodeKey(row.previous_id)) && <Button size="sm" variant="secondary"
        onPress={() => focus(episodeKey(row.previous_id!), true)}><History />查看上一版</Button>}
      {!expired(row) ? <>
        <Picker label="披露级别" value={row.disclosure} disabled={busy} options={tierOptions}
          onChange={key => { const to = disclosureTiers.find(t => t === key); if (to && to !== row.disclosure) onDisclosure({ id: row.episode_id, from: row.disclosure, to }); }} />
        <div className="wrap-actions">
          <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => edit(row)}><Pencil />修订记忆</Button>
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => onInvalidate(row.episode_id)}>标记过期</Button>
        </div>
      </> : <p className="small-note">披露级别 · {disclosureNames[row.disclosure]}</p>}
    </>}
    <div className="memory-links"><h4>本页关联 · {links.length}</h4>
      {links.map((edge, index) => {
        const next = edge.from === selected ? edge.to : edge.from;
        const relation = edge.kind === "similarity" ? "相似 " + (edge.score?.toFixed(3) ?? "—") :
          edge.kind === "revision" ? (edge.to === selected ? "上一版" : "修订版") : person ? "情景" : "实体";
        return <Button key={index} size="sm" variant="ghost" onPress={() => choose(next)}>
          <span>{relation}</span><span className="truncate">{byKey.get(next)?.text}</span><ArrowUpRight /></Button>;
      })}
    </div>
  </aside>;
}

export function MemoryWorkbench(props: Props) {
  const params = useWorkspaceSearch();
  if (!props.arenas.length) return <p className="empty-copy">当前没有可用的记忆场域。</p>;
  const requested = params.get("arena");
  const initial = props.arenas.find(a => a.arena_key === requested) ?? props.arenas[0];
  const wave = requested && requested !== initial.arena_key ? "" : params.get("wave") ?? "";
  return <Workspace {...props} key={JSON.stringify([params.toString(), initial.arena_key])} initialArena={initial.arena_key}
    initialWave={{ wave, run: params.get("run") || undefined }} />;
}

function Workspace({ mode, token, mock, arenas, entities, onSaved, initialArena, initialWave, ...actions }: Props & {
  initialArena: string; initialWave: MemoryWave;
}) {
  const [arena, setArena] = useState(initialArena);
  const [wave, setWave] = useState(initialWave);
  const [history, setHistory] = useState(false);
  const [similarity, setSimilarity] = useState(false);
  const [term, setTerm] = useState("");
  const [selected, setSelected] = useState("");
  const [root, setRoot] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [draft, setDraft] = useState<Episode | "new">();
  const client = useQueryClient();
  const options = { arena_key: arena, limit: 24, include_invalidated: history, include_similarity: similarity,
    ...(pages.length ? { cursor: pages.at(-1) } : {}),
    ...(root.startsWith("episode/") ? { episode_id: root.slice(8) } : root ? { entity_id: root.slice(7) } : {}) };
  const query = useQuery({
    queryKey: ["pcs", "memory", "graph", options], gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const data = await api("/memory/graph", { token, signal, body: options, schema: graphSchema });
      if (data.episodes.some(row => row.arena_key !== arena)) throw new Error("星图中的场域与请求不一致。");
      return data;
    },
  });
  const trace = useQuery({
    queryKey: ["pcs", "memory", "wave", arena, wave], gcTime: 0, enabled: Boolean(wave.wave), retry: false,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => queryTraces(token, { arena_key: arena, wave_id: wave.wave, run_id: wave.run, limit: 500 }, signal),
  });
  const page = !query.isError && query.data || emptyPage;
  const partial = Boolean(trace.data?.next_cursor || trace.data?.gaps.length);
  const graph = useMemo(() => {
    const proof = memoryEvidence(trace.isError ? [] : trace.data?.events ?? [], wave, arena,
      new Set(page.episodes.map(ep => ep.episode_id)), partial);
    return network(page, term, proof);
  }, [trace.data, trace.isError, wave, arena, page, partial, term]);
  const active = graph.nodes.find(node => node.key === selected) ?? graph.nodes.find(node => node.broadcast) ??
    graph.nodes.find(node => node.evidence) ?? graph.nodes[0];
  const people = names(entities.filter(p => !p.entity_id.startsWith("obs:")));
  for (const person of page.entities) people.set(person.entity_id, person.canonical_name);
  const eligible = Array.from(people, ([entity_id, canonical_name]) => ({ entity_id, canonical_name }));
  const rows = graph.nodes.filter(node => node.kind === "episode");
  function go(next: string[]) { setPages(next); setTerm(""); setSelected(""); }
  function focus(key: string, historical?: boolean) {
    go([]); setRoot(key); setSelected(key);
    if (historical) setHistory(true);
  }
  function refresh() {
    void client.invalidateQueries({ queryKey: ["pcs", "memory", "waves"] });
    if (wave.wave) void trace.refetch();
    void query.refetch();
  }
  return <Card className="memory-workbench"><Card.Content className="stack">
    <div className="memory-filters">
      <SearchField value={term} onChange={setTerm}><Label>筛选本页记忆</Label><SearchField.Group>
        <SearchField.SearchIcon /><SearchField.Input placeholder="正文、实体、标识或修订原因" /><SearchField.ClearButton />
      </SearchField.Group></SearchField>
      <Picker label="记忆场域" value={arena} options={arenas.map(item => [item.arena_key, item.arena_key])}
        onChange={next => { setArena(next); focus(""); setHistory(false); setWave(emptyWave); }} />
      <Picker label="关联实体" value={root.startsWith("entity/") ? root : "all"} options={[
        ["all", "全部实体"], ...eligible.map(person => [entityKey(person.entity_id), person.canonical_name] as const),
      ]} onChange={key => focus(key === "all" ? "" : key)} />
      <WavePicker arena={arena} selected={wave} change={next => { setSelected(""); setWave(next); }} token={token}
        missing={!!wave.wave && (trace.isError || trace.isSuccess && !trace.data.events.length)} partial={partial} />
    </div>
    <div className="section-title">
      <div className="wrap-actions memory-toggles">
        <FieldSwitch label="包含已过期" isSelected={history} onChange={next => { setHistory(next); focus(next ? root : ""); }} />
        <FieldSwitch label="向量相似" isSelected={similarity} onChange={next => { setSimilarity(next); go([]); }} />
        {root && <Button size="sm" variant="secondary" onPress={() => focus("")}>清除聚焦<X /></Button>}
      </div>
      <div className="wrap-actions">
        {wave.wave && <Button size="sm" variant="ghost" onPress={() => {
          const params = new URLSearchParams({ wave: wave.wave, arena });
          if (wave.run) params.set("run", wave.run);
          navigate(paths.telemetry + "?" + params);
        }}>查看波次<ArrowUpRight /></Button>}
        <Button size="sm" variant="ghost" isIconOnly aria-label="刷新记忆" isDisabled={query.isFetching || actions.busy} onPress={refresh}><RefreshCw /></Button>
        <Button size="sm" isDisabled={actions.busy || query.isError} onPress={() => setDraft("new")}><Plus />新增记忆</Button>
      </div>
    </div>
    {query.isPending ? <div className="memory-loading"><Spinner aria-label="正在读取记忆" /></div> :
      query.isError ? <div role="alert" className="grid gap-2"><strong>记忆星图暂不可用</strong>
        <p className="small-note">{query.error.message} 可切换至「召回与审计」检查召回结果。</p>
        <div className="wrap-actions"><Button size="sm" variant="secondary" onPress={refresh}>重试</Button>
        {(pages.length > 0 || root) && <Button size="sm" variant="ghost" onPress={() => focus("")}>回到全部记忆</Button>}</div></div> :
      <>
        {mock && similarity && <p className="small-note">演示模式使用字符重合度模拟向量相似度。</p>}
        {wave.wave && <div className="memory-evidence" role="status">{trace.isFetching ? "正在核对波次证据…" :
          "本页 · " + graph.nodes.filter(node => node.evidence).length + " 条匹配规划摘要，" +
          graph.nodes.filter(node => node.broadcast).length + " 条编入已广播波次。"}
          <InfoTip label="波次证据说明">仅核对当前场域本页可见记录。正文编入规划，且同一次运行的同一波次有独立广播事件时，才会标记双环。仅召回或仅指针不计入广播。</InfoTip>
        </div>}
        <div className="memory-explorer">
          <div className="memory-viewport">
            {mode === "graph" ? <>
              <MemoryAtlas graph={graph} selected={active?.key ?? ""} select={setSelected} />
              <div className="atlas-legend small-note">
                <span data-kind="episode">情景</span><span data-kind="entity">实体</span>
                {history && <span data-kind="revision">修订</span>}
                {similarity && <span data-kind="similarity">相似</span>}
                {wave.wave && <span data-kind="context">规划关联</span>}
                {wave.wave && <span data-kind="wave">编入已广播波次</span>}
                <InfoTip label="星图操作说明">拖动空白区域平移，选中节点查看关联。聚焦会按所选节点重新查询；距离仅用于排版，相似度以详情中的分数为准。</InfoTip>
              </div>
            </> : <div className="memory-list" role="region" aria-label="记忆列表">
              {rows.map(node => <Button key={node.key} variant="ghost" className="memory-row" aria-pressed={active?.key === node.key}
                onPress={() => setSelected(node.key)}>
                <span className="line-clamp-2">{node.text}</span><span className="small-note">
                  {dateTime(page.episodes.find(ep => episodeKey(ep.episode_id) === node.key)?.created_unix_ms)}
                  {node.expired && " · 已过期"}{node.evidence && " · " + node.evidence}</span>
              </Button>)}
              {!rows.length && <p className="empty-copy">当前范围暂无匹配记录。</p>}
            </div>}
            <div className="section-title"><p className="small-note">第 {pages.length + 1} 页 · {rows.length} 条情景 · {graph.nodes.length - rows.length} 个实体</p>
              <div className="wrap-actions"><Button size="sm" variant="ghost" aria-label="上一页记忆" isDisabled={!pages.length} onPress={() => go(pages.slice(0, -1))}><ChevronLeft />上一页</Button>
                <Button size="sm" variant="ghost" aria-label="下一页记忆" isDisabled={!page.next_cursor} onPress={() => { if (page.next_cursor) go([...pages, page.next_cursor]); }}>下一页<ChevronRight /></Button></div>
            </div>
          </div>
          <Inspector page={page} selected={active?.key ?? ""} graph={graph} {...actions} edit={setDraft} choose={setSelected} focus={focus} focusKey={root}
            onInvalidate={id => actions.onInvalidate(id, root === episodeKey(id) && !history ? () => focus("") : undefined)} />
        </div>
      </>}
    {draft && <MemoryEditor arena={arena} token={token} entities={eligible} original={draft === "new" ? undefined : draft}
      close={() => setDraft(undefined)} saved={id => {
        setDraft(undefined); focus(episodeKey(id), draft !== "new"); onSaved(draft !== "new");
      }} />}
  </Card.Content></Card>;
}

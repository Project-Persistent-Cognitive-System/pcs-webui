import { useMemo, useState } from "react";
import { Button, Card, Label, Link, SearchField, Tabs, ToggleButton } from "@heroui/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChartGantt, History, List, Pause, Play, RefreshCw, Workflow, X } from "lucide-react";
import { str } from "./contracts";
import { Picker } from "./picker";
import { dateTime, PageHeading } from "./presentation";
import { paths, useWorkspaceSearch } from "./routing";
import { eventNames, maximumEntries, type Stream, type TelemetryEntry as Entry } from "./telemetry";
import { bounds, latencySummary, scopeEntries, span, traceIssue } from "./trace-data";
import { EventDrawer, RetentionDrawer, traceError } from "./trace-drawers";
import { eventDetail } from "./trace-format";
import { flattenHistory, queryTraces } from "./trace-history";
import { ActivityRange, CallTree, EventLog, Timeline } from "./trace-views";

type Props = { telemetry: Stream; token: string; authorized: boolean };
const periods = [["session", "本次会话"], ["0.25", "最近 15 分钟"], ["1", "最近 1 小时"],
  ["24", "最近 24 小时"], ["168", "最近 7 天"], ["720", "最近 30 天"]] as const;
const views = [["log", "事件日志", List], ["timeline", "时间轴", ChartGantt], ["calls", "调用树", Workflow]] as const;
const kinds: [string, string][] = [["all", "全部事件"], ...Object.entries(eventNames)];
const gapNames = new Map([
  ["retention", "超出保留期限"], ["disabled", "未启用历史保留"], ["previously_disabled", "曾关闭历史保留"],
  ["subscriber_lag", "订阅积压丢失事件"], ["oversize", "跳过超长记录"], ["unclean_shutdown", "上次异常退出"],
  ["event_capacity", "事件达到存储上限"], ["attempt_capacity", "调用明细达到存储上限"],
]);
const pageSize = 50;

export function Telemetry(props: Props) {
  const params = useWorkspaceSearch();
  return <Workbench key={params.toString()} params={params} {...props} />;
}

function Workbench({ telemetry, token, authorized, params }: Props & { params: URLSearchParams }) {
  const key = (name: string) => params.get(name) || undefined;
  const wave = key("wave"), task = key("task"), logical = key("logical"), run = key("run");
  const focus = wave || task || logical;
  const [period, setPeriod] = useState<string>(() => authorized ?
    periods.find(p => p[0] === key("history"))?.[0] ?? (run || logical ? "720" : "session") : "session");
  const [snapshot, freeze] = useState<Stream>();
  const [now, setNow] = useState(Date.now);
  const [range, setRange] = useState([0, 1000]);
  const [view, select] = useState(focus ? logical ? "calls" : "timeline" : "log");
  const [kind, setKind] = useState("all");
  const [arena, setArena] = useState(key("arena") ?? "");
  const [search, setSearch] = useState("");
  const [issues, onlyIssues] = useState(false);
  const [compact, setCompact] = useState(true);
  const [limit, setLimit] = useState(pageSize);
  const [event, inspect] = useState<Entry>();
  const [settings, edit] = useState(false);
  const [notice, announce] = useState("");
  const history = period !== "session";
  const stream = snapshot ?? telemetry;
  const from = history ? now - Number(period) * 3600000 : 0;
  const input = {
    from_ms: from, to_ms: now, kind: kind === "all" ? undefined : kind,
    wave_id: wave, task_id: task, logical_id: logical, run_id: run, arena_key: arena || undefined, limit: 250,
  };
  const query = useInfiniteQuery({
    queryKey: ["pcs", "telemetry", "history", telemetry.scope, input],
    queryFn: ({ signal, pageParam }) => queryTraces(token, { ...input, cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined, getNextPageParam: page => page.next_cursor ?? undefined,
    enabled: history && authorized, gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const pages = query.data?.pages;
  const archived = useMemo(() => flattenHistory(pages ?? []), [pages]);
  const retention = pages?.[0]?.retention_hours;
  const gaps = [...new Set(pages?.flatMap(page => page.gaps))];
  // Sparse activity survives fast tick eviction. The ordinary log remains a
  // strictly bounded receipt ring and never duplicates the same observation.
  const activeOnly = focus || view === "calls" || (kind !== "all" && stream.activity.some(e => e.kind === kind));
  const current = history ? archived.entries : run ? [] : activeOnly ? stream.activity : stream.entries;
  const arenas = new Set([...stream.activity, ...archived.entries].map(e => str(e.data.arena_key)).filter(Boolean));
  if (arena) arenas.add(arena);
  const term = search.trim().toLowerCase();
  const filtered = useMemo(() => scopeEntries(current, { wave, logical, task }).filter(e => {
    const d = e.data;
    return (kind === "all" || kind === e.kind) && (!arena || arena === d.arena_key) &&
      (view !== "calls" || e.kind === "ModelCallTrace") && (!issues || traceIssue(e)) &&
      (!term || [eventNames[e.kind], e.kind, d.instance, d.arena_key, d.arena_seq, d.trigger_seq, d.action_id, d.task_id,
        d.wave_id, d.task_role, d.model_id, d.provider_id, d.logical_id, d.attempt_id, d.subscriber,
        e.eventId, e.run, eventDetail(e)].join(" ").toLowerCase().includes(term));
  }), [current, wave, task, logical, term, arena, kind, issues, view]);
  const zoomed = range[0] > 0 || range[1] < 1000;
  const extent = bounds(filtered);
  const offset = (n: number) => extent.start + Math.round((extent.end - extent.start) * n / 1000);
  const interval = { start: offset(range[0]), end: Math.max(offset(range[0]) + 1, offset(range[1])) };
  const selected = zoomed ? filtered.filter(e => span(e).end >= interval.start && span(e).start <= interval.end) : filtered;
  const display = compact && view === "log" ?
    selected.filter((e, i) => e.kind !== "MindTick" || selected[i - 1]?.kind !== "MindTick") : selected;
  const rows = display.slice(0, limit);
  const latency = latencySummary(selected);
  const flagged = selected.filter(traceIssue).length;
  const status = !authorized ? "仅显示公开事件。授权后可查询历史摘要和模型调用。" :
    history ? "按服务器时间查询脱敏摘要，统计仅覆盖已加载的记录。" : snapshot ?
      "已暂停跟随，后台仍在接收新事件。" : telemetry.status === "open" ?
        "实时流按浏览器接收时间排列。" : "正在连接事件流…";
  function resetRange() { setRange([0, 1000]); setLimit(pageSize); }
  function changePeriod(value: string) {
    setPeriod(value);
    setNow(Date.now());
    freeze(undefined);
    resetRange();
  }
  function clearFilters() {
    setSearch(""); setKind("all"); setArena(""); onlyIssues(false); resetRange();
  }
  const error = query.error && <p role="alert" className="trace-caution">{traceError(query.error)}</p>;
  return <>
    <PageHeading title="实时遥测" description={status} action={<div className="wrap-actions">
      {authorized && <Button size="sm" variant="ghost" onPress={() => edit(true)}><History size={16} />保留设置</Button>}
      {history ? <Button size="sm" variant="secondary" isPending={query.isFetching} onPress={() => changePeriod(period)}>
        <RefreshCw size={15} />刷新历史</Button> :
        <Button variant="secondary" size="sm" onPress={() => { freeze(snapshot ? undefined : telemetry); resetRange(); }}>
          {snapshot ? <><Play size={15} />恢复跟随</> : <><Pause size={15} />暂停跟随</>}</Button>}
    </div>} />
    {notice && <p role="status" className="small-note">{notice}</p>}
    <Card className="data-panel trace-workbench">
      <Card.Content>
        <div className="trace-controls">
          {(focus || run) && <div className="trace-scope">
            <strong>{wave ? "波次" : task ? "任务" : logical ? "逻辑请求" : "实例"}</strong>
            <span>{focus ?? run}</span>
            {run && focus && <small>运行 ID {run}</small>}
            <Link href={paths.telemetry} className="trace-link">清除定位<X size={15} /></Link>
          </div>}
          <div className="trace-filters">
            <Picker label="时间范围" value={period} options={authorized ? periods : periods.slice(0, 1)}
              disabled={!authorized} onChange={changePeriod} />
            <Picker label="事件类型" value={kind} options={kinds} onChange={next => {
              setKind(next); if (view === "calls" && next !== "ModelCallTrace") select("log"); resetRange();
            }} />
            <Picker label="场域" value={arena ? "arena:" + arena : "any"}
              options={[["any", "全部场域"], ...Array.from(arenas, a => ["arena:" + a, a] as const)]}
              onChange={next => { setArena(next === "any" ? "" : next.slice(6)); resetRange(); }} />
            <SearchField fullWidth value={search} onChange={value => { setSearch(value); resetRange(); }}>
              <Label>定位事件</Label>
              <SearchField.Group><SearchField.SearchIcon /><SearchField.Input placeholder="名称或 ID"
                aria-description="查找波次、模型、请求、场域序号或任务标识" />
                <SearchField.ClearButton /></SearchField.Group>
            </SearchField>
          </div>
          <div className="trace-toolbar">
            <div className="wrap-actions">
              <ToggleButton size="sm" isSelected={issues} onChange={value => { onlyIssues(value); resetRange(); }}>仅看异常</ToggleButton>
              {view === "log" && <ToggleButton size="sm" isSelected={compact} onChange={setCompact}>折叠连续采样</ToggleButton>}
              {(search || issues || arena || kind !== "all" || zoomed) &&
                <Button size="sm" variant="ghost" onPress={clearFilters}>重置筛选</Button>}
            </div>
            <div className="trace-coverage">{history ?
              <><span>{dateTime(from)} 至 {dateTime(now)}</span>
                {retention !== undefined && <span>{retention ? "保留 " + retention + " 小时" : "已关闭保留"}</span>}
                <span>已加载 {current.length} 条</span></> :
              <><span>{activeOnly ? "活动缓冲" : "会话缓冲"} {current.length} / {maximumEntries}</span>
                <span>上游跳帧 {stream.skipped}</span></>}
              <span>未识别 {history ? archived.unknown : stream.unrecognized}</span>
            </div>
          </div>
          {history && error}
          {gaps.length > 0 && retention !== 0 && <p className="trace-caution">
            部分历史不可用 · {gaps.map(gap => gapNames.get(gap) ?? gap).join("、")}
          </p>}
          {filtered.length > 0 && <>
            <ActivityRange entries={filtered} range={range} onRange={value => {
              if (!history && !snapshot) freeze(telemetry);
              setRange(value); setLimit(pageSize);
            }} />
            <div className="trace-stats">
              <span>选中 <strong>{selected.length}</strong> 条</span>
              <span>异常 <strong>{flagged}</strong> 条</span>
              <span>模型耗时样本 <strong>{latency.count}</strong> 次</span>
              <span>P50 <strong>{latency.p50 === undefined ? "—" : latency.p50 + " ms"}</strong></span>
              <span>P95 <strong>{latency.p95 === undefined ? "—" : latency.p95 + " ms"}</strong></span>
              {selected.length > display.length && <span>已折叠 {selected.length - display.length} 条采样</span>}
              {zoomed && <Button size="sm" variant="ghost" onPress={resetRange}>还原区间</Button>}
            </div>
          </>}
        </div>
        <Tabs variant="secondary" selectedKey={view} onSelectionChange={next => {
          if (next === "calls" && kind !== "ModelCallTrace") setKind("all");
          if (next === "calls" || view === "calls") resetRange();
          select(String(next));
        }} className="trace-tabs">
          <Tabs.ListContainer><Tabs.List aria-label="分析视图">{views.map(([value, label, Icon]) =>
            <Tabs.Tab id={value} key={value}><Icon size={15} />{label}<Tabs.Indicator /></Tabs.Tab>)}</Tabs.List></Tabs.ListContainer>
        </Tabs>
        {history && query.isPending ? <p role="status" className="trace-notice">正在读取历史摘要…</p> :
          rows.length ? (view === "timeline" ? <Timeline entries={rows} onInspect={inspect} interval={interval} /> :
            view === "calls" ? <CallTree entries={rows} onInspect={inspect} /> :
            <EventLog entries={rows} onInspect={inspect} />) :
          <div className="trace-notice">{retention === 0 ? "历史保留已关闭，可在保留设置中开启。" :
            history && query.isError ? "可切回本次会话继续排查。" : !history && run ? "请查询历史摘要以核对实例运行 ID。" : "当前范围内没有匹配的事件。"}
            {!history && authorized && <Button size="sm" variant="secondary" onPress={() => changePeriod("24")}>查询最近 24 小时</Button>}
          </div>}
        {(rows.length < display.length || history && query.hasNextPage) && <div className="trace-next">
          {rows.length < display.length ? <Button size="sm" variant="outline" onPress={() => setLimit(limit + pageSize)}>
            显示更早事件（{rows.length} / {display.length}）</Button> :
            <Button size="sm" variant="outline" isPending={query.isFetchingNextPage} onPress={() => {
              resetRange(); setLimit(limit + 250); void query.fetchNextPage();
            }}>加载更早摘要</Button>}
        </div>}
      </Card.Content>
    </Card>
    {event && <EventDrawer entry={event} authorized={authorized} onClose={() => inspect(undefined)} />}
    {settings && <RetentionDrawer token={token} scope={telemetry.scope} onClose={() => edit(false)} onSaved={value => {
      edit(false); if (history) changePeriod(value.retention_hours ? period : "session");
      announce(value.retention_hours ? "已将保留期限设为 " + value.retention_hours + " 小时。" : "历史保留已关闭，已清空摘要及逐次计费明细。");
    }} />}
  </>;
}

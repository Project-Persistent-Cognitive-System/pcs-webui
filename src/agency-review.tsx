import { useMemo, useState } from "react";
import { Button, Card, Chip, Link, Tabs } from "@heroui/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronRight, RefreshCw } from "lucide-react";
import { decisionEvidence, decisionTitle, evidenceLimit, goalEvents, goalStates, resultTitle, reviewMoments, sourceName, type Moment } from "./agency-history";
import { str, taskRoleName, type Principal } from "./contracts";
import { dateTime, time } from "./presentation";
import { navigate, paths } from "./routing";
import type { Stream, TelemetryEntry } from "./telemetry";
import { traceError } from "./trace-drawers";
import { eventDetail } from "./trace-format";
import { flattenHistory, queryTraces } from "./trace-history";
import "./agency-review.css";

type Props = { token: string; principal: Principal; telemetry: Stream; params: URLSearchParams };
const options = { gcTime:0, retry:false, refetchOnWindowFocus:false, refetchOnReconnect:false };
const reviewPath = paths.telemetry + "?view=agency";

function GoalChanges({ token, telemetry, live, arena, goal }: Pick<Props, "token" | "telemetry"> &
  { live:boolean; arena:string; goal:string }) {
  // A decision can precede feedback by days or a new run. Bind to the persistent
  // goal, not the adoption wave, and show revisions instead of inferring a result.
  const input = { kind:"GoalEvidenceApplied", arena_key:arena, goal_id:goal, limit:24 };
  const history = useInfiniteQuery({
    ...options, enabled:!live, initialPageParam:undefined as string | undefined,
    queryKey:["pcs", "telemetry", "history", telemetry.scope, input],
    queryFn:({ signal, pageParam }) => queryTraces(token, { ...input, cursor:pageParam }, signal),
    getNextPageParam:page => page.next_cursor ?? undefined,
  });
  const pages = history.data?.pages ?? [];
  const rows = live ? telemetry.activity : flattenHistory(pages).entries;
  const changes = goalEvents(rows, arena, goal);
  return <section aria-label="独立目标证据" className="grid gap-2">
    <h3>独立目标证据 · 按目标追踪</h3>
    {!live && history.error ? <p role="alert">{traceError(history.error)}</p> :
      !live && history.isPending ? <p role="status">正在读取目标结果…</p> :
        !changes.length && <p className="small-note">当前范围没有可核对的结果事件。</p>}
    {changes.map(({ event, proof }) => <details key={JSON.stringify([event.run, event.eventId ?? event.id])}>
      <summary>v{proof.goal_revision} · {resultTitle(proof)} · {goalStates[proof.status]}</summary>
      <p className="small-note">{event.eventId ? "记录" : "接收"}时间 {dateTime(event.occurredAt ?? event.receivedAt)} · 证据 {proof.evidence_id}</p>
      {event.eventId && <p className="small-note">运行 {event.run} · 事件 {event.eventId}</p>}
      {proof.task_id && <p className="small-note">任务 {proof.task_id}</p>}
      {typeof proof.result !== "string" && "retract" in proof.result && <p className="small-note">撤回 {proof.result.retract}</p>}
    </details>)}
    {!live && pages.some(p => p.gaps.length) && <p className="trace-caution">目标证据的保留记录有缺口。</p>}
    {!live && history.hasNextPage && <Button size="sm" variant="secondary" isPending={history.isFetchingNextPage}
      onPress={() => void history.fetchNextPage()}>更早的目标证据</Button>}
  </section>;
}

function ModelReceipt({ event:{ data } }: { event:TelemetryEntry }) {
  return <p>{taskRoleName(str(data.task_role, "角色未知"))} · {data.protocol === "mock" ?
    "离线" : str(data.model_id, "模型未知") + " · " + str(data.protocol, "协议未知")} · {typeof data.usage_tokens === "number" ?
      data.usage_tokens.toLocaleString() + " Token" : "用量未知"}</p>;
}

function RecordDetail({ moment, principal, token, telemetry, live }: Omit<Props, "params"> & { moment:Moment; live:boolean }) {
  const { data:d, event, offer, competition } = moment;
  const scope = { run_id:event.run, arena_key:d.arena_key, limit:100 };
  const requests = [{ ...scope, trigger_seq:d.trigger_seq }, ...(d.wave_id ? [{ ...scope, wave_id:d.wave_id }] : [])];
  const query = useQuery({
    ...options, enabled:!live,
    queryKey:["pcs", "telemetry", "history", telemetry.scope, "decision", requests],
    queryFn:({ signal }) => Promise.all(requests.map(input => queryTraces(token, input, signal))),
  });
  const related = query.data ? flattenHistory(query.data) : undefined;
  const rows = live ? telemetry.activity : related?.entries ?? [];
  const { note, goal, broadcast, memory, calls, earlyCalls, attention, execution } =
    decisionEvidence(moment, rows, principal.mind.agency, principal.mind.temporal_goals);
  const progress = goal?.progress;
  const at = event.occurredAt ?? event.receivedAt;
  const refs = new URLSearchParams({ arena:d.arena_key, ...(live ? {} : { run:event.run! }), ...(d.wave_id ? { wave:d.wave_id } : {}) });
  return <aside className="review-record" aria-label="当时的记录">
    <header><h2>当时的记录</h2><Chip size="sm" variant="soft">{dateTime(at)}</Chip></header>
    <div className="review-facts">
      <section><h3>{sourceName[d.source]} · {decisionTitle(d)}</h3>
        {offer && <p className="small-note">审议机会出现在 {time(offer.occurredAt ?? offer.receivedAt)}</p>}
        {d.disposition !== "offered" && <p>{d.proposed ? "提出了目的" : "未记录目的提案"} · 记录动作 {d.action_count} 项</p>}
      </section>
      {note ? <section><h3>模型原文 · {note.topic}</h3><p>{note.note}</p></section> :
        <p className="small-note">当前快照没有可唯一匹配的模型原文。</p>}
      {progress && goal && <section><h3>目标近况 · 当前快照 v{progress.revision}</h3>
        <p>{goal.description}</p>
        {progress.purpose && <p>停止条件为{progress.purpose.until}</p>}
        <p className="small-note">{progress.completion && progress.status === "completed" ?
          "完成证据 " + progress.completion : "暂无可核对的完成证据"}</p>
      </section>}
      <div className="review-limit"><strong>能确认到哪一步</strong><p>{evidenceLimit(d)}</p></div>
      {!live && query.isPending ? <p role="status">正在核对关联事件…</p> : query.error ?
        <p role="alert">{traceError(query.error)}</p> :
        <section>
          {(attention.length > 0 || earlyCalls.length > 0) && <>
            <h3>同一触发 · 未归入波次</h3>
            {attention.map(e => <p key={e.id}>注意判别 · {eventDetail(e)}</p>)}
            {earlyCalls.map(e => <ModelReceipt key={e.id} event={e} />)}
          </>}
          {d.wave_id && <h3>同波次的证据</h3>}
          {d.wave_id && <p>{broadcast ? "已核对广播记录" : "未见唯一广播记录"}</p>}
          {Array.isArray(broadcast?.data.action_ids) && broadcast.data.action_ids.length > 0 &&
            <p>广播动作 · {broadcast.data.action_ids.filter(a => typeof a === "string").join("、")}</p>}
          {execution.map(e => <p key={e.id}>执行核验 · {eventDetail(e)}</p>)}
          {memory.map(e => <p key={e.id}>{eventDetail(e)}</p>)}
          {calls.map(e => <ModelReceipt key={e.id} event={e} />)}
          {!calls.length && !earlyCalls.length && <p className="small-note">此范围内没有模型调用回执。</p>}
          {(query.data?.some(p => p.next_cursor || p.gaps.length) || related?.unknown) ?
            <p className="trace-caution">关联记录不完整，请在遥测中继续核对。</p> : null}
        </section>}
      {d.goal_id && <GoalChanges {...{ token, telemetry, live }} arena={d.arena_key} goal={d.goal_id} />}
      {competition && <details><summary>当时如何分配注意力</summary>
        <p className="small-note">净值用于排序，数值不是概率。候选数不含等待，次高值包含等待的零值。</p>
        <dl className="trace-properties mt-2 text-xs">
          <div><dt>计分候选</dt><dd>{competition.candidates}</dd></div>
          <div><dt>选中净值</dt><dd>{competition.value}</dd></div>
          <div><dt>次高净值</dt><dd>{competition.alternative}</dd></div>
          <div><dt>复核成本</dt><dd>{competition.effort}</dd></div>
          <div><dt>切换成本</dt><dd>{competition.switching}</dd></div>
        </dl>
      </details>}
      <details><summary>核对标识与版本</summary>
        <dl className="trace-properties mt-2 text-xs">
          <div><dt>场域与触发</dt><dd>{d.arena_key} · #{d.trigger_seq}</dd></div>
          {event.eventId && <><div><dt>运行</dt><dd>{event.run}</dd></div><div><dt>事件</dt><dd>{event.eventId}</dd></div></>}
          {d.wave_id && <div><dt>波次</dt><dd>{d.wave_id}</dd></div>}
          {d.concern_id && <div><dt>关切</dt><dd>{d.concern_id} · v{d.concern_revision ?? "—"}</dd></div>}
          {d.goal_id && <div><dt>目标</dt><dd>{d.goal_id} · v{d.goal_revision ?? "—"}</dd></div>}
        </dl>
      </details>
    </div>
    <footer className="wrap-actions">
      {d.wave_id && <Link className="trace-link" href={paths.telemetry + "?" + refs}>查看波次<ArrowUpRight size={14} /></Link>}
      {d.wave_id && !live && <Link className="trace-link" href={paths.memory + "?" + refs}>查看波次记忆<ArrowUpRight size={14} /></Link>}
      {d.goal_id && <Link className="trace-link" href={reviewPath + "&" + new URLSearchParams({ goal:d.goal_id, arena:d.arena_key,
        ...(live ? { live:"1" } : {}) })}>跟踪这个目标<ArrowUpRight size={14} /></Link>}
    </footer>
  </aside>;
}

export function AgencyReview({ token, principal, telemetry, params }: Props) {
  const client = useQueryClient();
  const live = params.get("live") === "1";
  const [selected, select] = useState<string>();
  const filter = useMemo(() => {
    const value = (key:string) => params.get(key) || undefined;
    return {
      concern_id:value("concern"), goal_id:value("goal"), arena_key:value("arena"), run_id:value("run"),
      wave_id:value("wave"), trigger_seq:params.has("trigger") ? Number(value("trigger")) : undefined,
    };
  }, [params]);
  const input = { ...filter, kind:"AgencyDecision", limit:40 };
  const query = useInfiniteQuery({
    ...options, enabled:!live, initialPageParam:undefined as string | undefined,
    queryKey:["pcs", "telemetry", "history", telemetry.scope, input],
    queryFn:({ signal, pageParam }) => queryTraces(token, { ...input, cursor:pageParam }, signal),
    getNextPageParam:page => page.next_cursor ?? undefined,
  });
  const pages = query.data?.pages;
  const archived = useMemo(() => flattenHistory(pages ?? []), [pages]);
  const source = live ? telemetry.activity : archived.entries;
  const { moments, unrecognized } = useMemo(() => reviewMoments(source,
    { ...filter, connection:live ? params.get("connection") ?? undefined : undefined }), [source, filter, live, params]);
  const current = moments.find(m => m.key === selected) ?? moments[0];
  const concern = principal.mind.agency?.concerns.find(c => c.id === filter.concern_id && c.arena === filter.arena_key);
  const filtered = Object.values(filter).some(value => value !== undefined);
  const gaps = pages?.some(page => page.gaps.length);
  const unknown = unrecognized + (live ? telemetry.unrecognized : archived.unknown);
  const disabled = !live && pages?.[0]?.retention_hours === 0;
  return <div className="review">
    <div className="split-header">
      <Tabs variant="secondary" selectedKey={live ? "live" : "history"} onSelectionChange={next => {
        const search = new URLSearchParams(params);
        if (search.has("run") || search.has("connection")) {
          // A server run ID and a browser-connection ID are never interchangeable.
          for (const field of ["run","connection","trigger","wave"]) search.delete(field);
        }
        if (next === "live") search.set("live","1"); else search.delete("live");
        navigate(paths.telemetry + "?" + search);
      }}><Tabs.ListContainer><Tabs.List aria-label="回看来源">
        <Tabs.Tab id="history">历史摘要<Tabs.Indicator /></Tabs.Tab>
        <Tabs.Tab id="live">本次会话<Tabs.Indicator /></Tabs.Tab>
      </Tabs.List></Tabs.ListContainer></Tabs>
      <div className="wrap-actions">
        {filtered && <Link className="trace-link" href={reviewPath + (live ? "&live=1" : "")}>全部记录</Link>}
        {!live && <Button size="sm" variant="secondary" isPending={query.isFetching && !query.isFetchingNextPage}
          onPress={() => { select(undefined); void client.refetchQueries({
            queryKey:["pcs", "telemetry", "history", telemetry.scope], type:"active",
          }); }}><RefreshCw size={15} />刷新历史</Button>}
      </div>
    </div>
    <header className="review-hero">
      <div><h1>{concern?.topic ?? (filter.goal_id ? "目标回看" : filter.concern_id ? "关切回看" : "自主行为回看")}</h1>
        <p>{concern ? "当前想法 · " + concern.note : "沿着记录查看关切如何形成、是否采纳了目的，以及还有哪些证据缺失。"}</p>
      </div>
      {current && <div className="review-state"><b>{decisionTitle(current.data)}</b><span>所选记录 · {current.data.arena_key} #{current.data.trigger_seq}</span></div>}
    </header>
    <div className="small-note flex flex-wrap justify-between gap-2">
      <span>{live ? "按浏览器接收时间 · 本次会话的活动缓冲" : "按源端记录时间" + (pages?.length ? " · 保留 " + pages[0].retention_hours + " 小时" : "")}</span>
      <span>已加载 {moments.length} 项 · 仅显示有记录的过程</span>
    </div>
    {(live ? telemetry.skipped > 0 : gaps && !disabled) && <p role="status" className="trace-caution">记录有缺口，未见后续不能解释为主动放弃。</p>}
    {unknown > 0 && <p className="trace-caution">有 {unknown} 条记录未能识别。</p>}
    {!live && query.error && <p role="alert">{traceError(query.error)}</p>}
    <div className="review-grid">
      <Card className="review-journal">
        <Card.Header><Card.Title>发生了什么</Card.Title><small>由近及远 · 选择记录查看依据</small></Card.Header>
        <Card.Content>
          {!live && query.isPending ? <p role="status">正在读取决策记录…</p> :
            !moments.length && <p className="empty-copy">{disabled ? "历史保留已关闭，可切换到本次会话。" :
              "当前范围没有可用的决策记录。无法从空白判断它做出了什么选择。"}</p>}
          {moments.map(m => {
            const active = current?.key === m.key;
            const d = m.data;
            return <div key={m.key}>
              <button type="button" className="review-moment" aria-pressed={active} onClick={() => select(m.key)}>
                <time>{time(m.event.occurredAt ?? m.event.receivedAt)}<small>{sourceName[d.source]}</small></time>
                <i data-internal={d.source !== "observation"} aria-hidden="true" />
                <span><strong>{decisionTitle(d)}</strong><small>{d.arena_key} · #{d.trigger_seq}
                  {d.concern_revision !== null && " · 关切 v" + d.concern_revision}</small></span>
                <ChevronRight size={17} aria-hidden="true" />
              </button>
              {active && <RecordDetail {...{ moment:m, principal, token, telemetry, live }} />}
            </div>;
          })}
          {!live && query.hasNextPage && <Button variant="secondary" size="sm" isPending={query.isFetchingNextPage}
            onPress={() => void query.fetchNextPage()}>加载更早记录</Button>}
        </Card.Content>
      </Card>
    </div>
    {!current && filter.goal_id && filter.arena_key && <Card className="p-5">
      <GoalChanges {...{ token, telemetry, live }} arena={filter.arena_key} goal={filter.goal_id} />
    </Card>}
    <p className="small-note">模型原文只取自授权快照最近 32 条记录，不会从摘要补写。持续关注、实际执行与目标达成需要分别核对。</p>
  </div>;
}

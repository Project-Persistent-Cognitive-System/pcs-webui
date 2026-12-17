import { Accordion, Button, Card, Chip, ToggleButton, Label, Meter, SearchField, Surface, Table, Tabs, Link, buttonVariants } from "@heroui/react";
import { navigate, paths, useWorkspaceSearch } from "./routing";
import { Picker } from "./picker";
import { useMemo, useState } from "react";
import { Coins, Gauge, Layers3, Timer, ActivitySquare, SlidersHorizontal } from "lucide-react";
import { BillingLedger, ChargeLabel, useBillingLedger } from "./billing-ledger";
import type { Attempt } from "./billing-data";
import { traces, stats, group, rows, modelName, format, duration, type Trace, type UsageRow } from "./usage-data";
import { taskRoleName, type Principal, type UsageSummary } from "./contracts";
import { InfoTip, MetricCard, PageHeading, time } from "./presentation";
import type { Stream } from "./telemetry";

function UsageBars({ entries, dimension }: { entries: UsageRow[]; dimension: "role" | "model" }) {
  if (!entries.length) return <p className="empty-copy">当前未收到此维度的 Token 计量。</p>;
  const max = Math.max(1, entries[0].tokens);
  const label = dimension === "role" ? taskRoleName : modelName;
  return <ol className="usage-bars" aria-label={dimension === "role" ? "分模块 Token" : "分模型 Token"}>
    {entries.map((entry) => <li key={entry.id}>
      <div className="usage-bar-name"><strong className="wrap-anywhere" title={entry.id}>{label(entry.id)}</strong>
        {entry.calls !== undefined && <small>{entry.reported !== undefined ? "回执 " + entry.reported + " / " + entry.calls : format.format(entry.calls) + " 次调用"}</small>}</div>
      {entry.reported === 0 ? <span className="text-xs text-muted">暂无回执</span> : <Meter aria-label={label(entry.id)} value={entry.tokens} maxValue={max} size="sm" color={dimension === "role" ? "accent" : "success"}><Meter.Track><Meter.Fill /></Meter.Track></Meter>}
      <span>{entry.reported === 0 ? "—" : format.format(entry.tokens)}</span>
    </li>)}
  </ol>;
}

function Metabolism({ summary }: { summary?: UsageSummary | null }) {
  const total = (summary?.trusted_tokens ?? 0) + (summary?.external_tokens ?? 0);
  const trusted = total ? summary!.trusted_tokens / total * 360 : 0;
  return <Card className="metabolism-card"><Card.Header className="split-header">
    <Card.Title>认知代谢（Token 构成）</Card.Title>
    <InfoTip label="认知代谢说明">PCS 将来源不明的调用计入外部触发。外部每分钟代谢上限由运行配置决定。</InfoTip>
  </Card.Header><Card.Content>
    {summary ? <>
      <svg className="donut" viewBox="0 0 180 180" role="img" aria-label="内部授信与外部触发 Token 占比">
        <circle cx="90" cy="90" r="67" fill="none" stroke={total ? "var(--plot-warm)" : "var(--plot-track)"} strokeWidth="19" />
        <circle cx="90" cy="90" r="67" fill="none" stroke="var(--accent)" strokeWidth="19" pathLength="360" strokeDasharray={trusted + " " + (360 - trusted)} transform="rotate(-90 90 90)" />
        <text x="90" y="90" textAnchor="middle" className="fill-foreground text-2xl font-semibold">{total ? Math.round(trusted / 3.6) + "%" : "—"}</text>
        <text x="90" y="110" textAnchor="middle" className="fill-muted text-xs">内部授信占比</text></svg>
      <div className="metabolism-legend"><div><span><i className="usage-trusted-dot" />内部授信</span><strong>{format.format(summary.trusted_tokens)}</strong></div>
        <div><span><i className="usage-external-dot" />外部触发</span><strong>{format.format(summary.external_tokens)}</strong></div></div>
    </> : <p className="empty-copy">等待 PCS 上报代谢分类数据。</p>}
  </Card.Content></Card>;
}

// Group only records with an explicit shared logical ID; a wave may contain unrelated requests.
function requestGroups(samples: Trace[]) {
  const groups = new Map<string, Trace[]>();
  for (const row of samples) {
    const key = row.logical ? "request-" + row.logical : "attempt-" + row.id;
    const group = groups.get(key);
    if (group) group.push(row); else groups.set(key, [row]);
  }
  return Array.from(groups);
}

function RequestList({ groups, charges }: { groups: [string, Trace[]][]; charges: Map<string, Attempt> }) {
  return <Accordion className="px-4 pb-4 sm:px-6">{groups.map(([key, attempts]) => {
    const first = attempts[0];
    const measured = attempts.filter(a => a.tokens !== undefined);
    const tokens = measured.reduce((sum, a) => sum + (a.tokens ?? 0), 0);
    return <Accordion.Item key={key} id={key}>
      <Accordion.Heading><Accordion.Trigger className="flex flex-wrap items-center gap-2 text-sm">
        <span>{time(first.when)}</span><strong>{taskRoleName(first.role)}</strong>
        <Chip size="sm" variant="soft"><Chip.Label>{attempts.length} 次尝试</Chip.Label></Chip>
        <span className="text-xs text-muted">{measured.length ? format.format(tokens) + " Token · 回执 " + measured.length + " / " + attempts.length : "用量未知"}</span>
        <Accordion.Indicator/>
      </Accordion.Trigger></Accordion.Heading>
      <Accordion.Panel><Accordion.Body>
        <div className="split-header"><p className="small-note wrap-anywhere">{first.logical ? "请求 " + first.logical : "无请求 ID，单独列出"}</p>
          {first.logical && <Link href={paths.usage + "?logical=" + encodeURIComponent(first.logical)}>查看费用明细</Link>}
        </div>
        <ol className="grid gap-2 py-2">{attempts.map(a => <li key={a.id} className="grid gap-1 rounded-xl bg-surface-secondary p-3 text-sm wrap-anywhere">
          <div className="flex flex-wrap items-center gap-2"><strong>{modelName(a.model)}</strong><span>{a.provider}</span>
            <Chip size="sm" variant="soft" color={a.ok === false ? "danger" : a.ok ? "success" : "default"}>{a.ok === false ? "失败" : a.ok ? "成功" : "未提供"}</Chip>
            {Boolean(a.fallback) && <span>回退 #{a.fallback}</span>}
            <ChargeLabel row={charges.get(a.attempt)} /></div>
          <small>{[time(a.when), a.latency !== undefined && a.latency + " ms", a.tokens !== undefined ? a.tokens + " Token" : "用量未知",
            a.arena, a.trigger !== undefined && "#" + a.trigger].filter(Boolean).join(" · ")}</small>
          {a.wave && <small className="text-muted">波次 {a.wave}</small>}{a.task && <small className="text-muted">任务 {a.task}</small>}
        </li>)}</ol>
      </Accordion.Body></Accordion.Panel>
    </Accordion.Item>;
  })}</Accordion>;
}

export function Usage({ principal, events, token }: { principal?: Principal; events: Stream; token: string }) {
  const search = useWorkspaceSearch();
  const linked = search.get("logical") ?? "";
  const tab = linked || search.get("view") === "cost" ? "cost" : "tokens";
  const ledger = useBillingLedger(token, Boolean(principal), events.scope, tab === "cost" ? linked : "");
  const charges = useMemo(() => new Map(ledger.data?.rows.map(row => [row.attempt_id, row])), [ledger.data]);
  const [grouped, setGrouped] = useState(false);
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("");
  const [model, setModel] = useState("");
  const [outcome, setOutcome] = useState("");
  const [limit, setLimit] = useState(40);
  const summary = principal?.usage_summary;
  const samples = useMemo(() => traces(events.entries), [events.entries]);
  const view = stats(summary, samples);
  const byRole = summary?.by_role !== undefined ? rows(summary.by_role) : group(samples, "role");
  const byModel = summary?.by_model !== undefined ? rows(summary.by_model) : group(samples, "model");
  const filtered = samples.filter((trace) => [taskRoleName(trace.role), trace.model, trace.provider, trace.logical, trace.arena, trace.wave, trace.task, trace.trigger].join(" ").toLowerCase().includes(query.trim().toLowerCase()) && (!role || trace.role === role) && (!model || trace.model === model)
    && (!outcome || (outcome === "success" ? trace.ok === true : outcome === "failed" ? trace.ok === false : trace.ok === undefined)));
  const groups = grouped ? requestGroups(filtered) : [];
  const metrics = [
    ["计量 Token", view.tokens === undefined ? "—" : format.format(view.tokens), Coins, undefined],
    ["总调用", principal ? format.format(view.calls) : "—", Layers3, undefined],
    ["内部授信占比", summary?.total_tokens ? Math.round(summary.trusted_tokens / summary.total_tokens * 100) : "—", ActivitySquare, summary?.total_tokens ? "%" : undefined],
    [view.avgFromServer ? "平均延迟" : "样本平均延迟", view.avg === undefined ? "—" : duration.format(view.avg), Timer, view.avg === undefined ? undefined : "ms"],
  ] as const;

  return <>
    <PageHeading title="用量管理" description={summary ? undefined : principal ? "当前 PCS 未提供累计汇总，显示本页面接收的事件样本。" : "授权后可查看当前实例的模型用量。"}
      action={<div className="wrap-actions"><Chip color={summary ? "success" : "default"} variant="soft">{summary ? "PCS 汇总" : principal ? "SSE 会话样本" : "未授权"}</Chip>
        {principal && <Link href={paths.configuration + "?section=billing"} className={buttonVariants({size:"sm",variant:"secondary"})}><SlidersHorizontal />计费设置</Link>}</div>} />
    {!principal && <p className="empty-copy"><Link href={paths.settings}>设置控制令牌</Link></p>}
    {principal && <Tabs selectedKey={tab} onSelectionChange={key => navigate(paths.usage + (key === "cost" ? "?view=cost" : ""))} className="billing-tabs">
      <Tabs.ListContainer><Tabs.List aria-label="用量视图">
        <Tabs.Tab id="tokens">用量与调用<Tabs.Indicator /></Tabs.Tab>
        <Tabs.Tab id="cost">费用明细<Tabs.Indicator /></Tabs.Tab>
      </Tabs.List></Tabs.ListContainer>
    </Tabs>}
    {principal && tab === "cost" ? <BillingLedger ledger={ledger} key={linked} logical={linked} onClear={() => navigate(paths.usage + "?view=cost")} /> : <>
    <div className="stats-grid">{metrics.map(([label, value, Icon, suffix]) => <MetricCard key={label} label={label} value={value} suffix={suffix} icon={<Icon />}
      detail={label === "总调用" && principal ? "失败 " + view.failed + " 次 · " + (view.calls ? (view.failed / view.calls * 100).toFixed(1) : "0") + "%" : undefined} />)}</div>
    {summary?.by_kind && <Card className="data-panel">
      <Card.Header className="split-header"><Card.Title>实际模型用量</Card.Title><small>用量回执 {summary.reported_calls ?? "—"} / {summary.total_calls} 次</small></Card.Header>
      <Card.Content className="stack px-4 pb-4 sm:px-6">{Object.entries(summary.by_kind).map(([key, row]) =>
        <div className="split-header" key={key}><strong>{({llm:"LLM",jev:"Jev",embedding:"嵌入",offline:"离线回退"} as Record<string,string>)[key] ?? key}</strong>
          <span>{row.reported_calls ? format.format(row.tokens) + " tokens" : "用量未知"} · {row.calls} 次调用 · {row.reported_calls} 次回执</span></div>)}
      </Card.Content></Card>}
    <div className="overview-grid analysis-pair usage-pair">
      <Card><Card.Header><Card.Title>Token 消耗</Card.Title></Card.Header>
        <Card.Content><Tabs defaultSelectedKey="role" className="usage-tabs"><Tabs.ListContainer><Tabs.List aria-label="Token 统计维度">
          <Tabs.Tab id="role">按认知模块<Tabs.Indicator /></Tabs.Tab><Tabs.Tab id="model">按模型<Tabs.Indicator /></Tabs.Tab>
        </Tabs.List></Tabs.ListContainer>
        <Tabs.Panel id="role"><UsageBars entries={byRole} dimension="role" /></Tabs.Panel>
        <Tabs.Panel id="model"><UsageBars entries={byModel} dimension="model" /></Tabs.Panel></Tabs></Card.Content>
      </Card>
      <Metabolism summary={summary} />
    </div>
    <Card className="data-panel"><Card.Header className="split-header"><Card.Title>实时模型调用</Card.Title>
      <div className="wrap-actions"><ToggleButton size="sm" isSelected={grouped} onChange={value => { setGrouped(value); setLimit(40); }}>按请求分组</ToggleButton>
      <InfoTip label="实时模型调用说明">仅统计本页面接收的事件。Token 为「—」表示供应商未上报用量。按请求分组只汇总筛选后可见的尝试，按接收时间倒序展示。</InfoTip></div></Card.Header>
      <Card.Content>
        <div className="form-flow usage-filters">
          <Picker label="认知模块" value={role} options={[["","全部"], ...Array.from(new Set(samples.map((row) => row.role)), (id) => [id, taskRoleName(id)] as const)]} onChange={(id) => {setRole(id); setLimit(40);}} />
          <Picker label="模型" value={model} options={[["","全部"], ...Array.from(new Set(samples.map((row) => row.model).filter(Boolean)), (id) => [id, modelName(id)] as const)]} onChange={(id) => {setModel(id); setLimit(40);}} />
          <Picker label="结果" value={outcome} options={[["","全部"],["success","成功"],["failed","失败"],["unknown","未提供"]]} onChange={(id) => {setOutcome(id); setLimit(40);}} />
          <SearchField fullWidth value={query} onChange={value => { setQuery(value); setLimit(40); }}><Label>搜索调用</Label><SearchField.Group><SearchField.SearchIcon/><SearchField.Input placeholder="模型、模块、场域或 ID"/><SearchField.ClearButton/></SearchField.Group></SearchField>
        </div>
        {filtered.length ? grouped ? <><p className="small-note px-4 pb-2 sm:px-6">仅汇总当前筛选范围内的尝试，按最近接收时间排序。</p>
          <RequestList groups={groups.slice(0, limit)} charges={charges} /></> : <Table><Table.ScrollContainer><Table.Content aria-label="实时模型调用">
          <Table.Header>{["接收时间", "认知模块", "调用模型", "状态", "Token", "费用", "延迟"].map((label) => <Table.Column isRowHeader={label === "接收时间"} key={label}>{label}</Table.Column>)}</Table.Header>
          <Table.Body>{filtered.slice(0, limit).map((trace) => <Table.Row key={trace.id} id={trace.id}><Table.Cell>{time(trace.when)}</Table.Cell><Table.Cell>{taskRoleName(trace.role)}</Table.Cell>
            <Table.Cell><div className="trace-model"><strong>{modelName(trace.model)}</strong><small>{[trace.provider, trace.protocol, trace.fallback ? "回退 #" + trace.fallback : ""].filter(Boolean).join(" · ")}</small></div></Table.Cell>
            <Table.Cell><Chip size="sm" color={trace.ok === false ? "danger" : trace.ok ? "success" : "default"} variant="soft">{trace.ok === false ? "失败" : trace.ok ? "成功" : "未提供"}</Chip></Table.Cell>
            <Table.Cell>{trace.tokens === undefined ? "—" : format.format(trace.tokens)}</Table.Cell><Table.Cell><ChargeLabel row={charges.get(trace.attempt)} /></Table.Cell><Table.Cell>{trace.latency === undefined ? "—" : duration.format(trace.latency) + " ms"}</Table.Cell></Table.Row>)}</Table.Body>
        </Table.Content></Table.ScrollContainer></Table> : <Surface variant="secondary" className="empty-state"><Gauge /><strong>当前筛选没有模型调用记录。</strong></Surface>}
        {(grouped ? groups.length : filtered.length) > limit && <Button variant="outline" onPress={() => setLimit(limit + 40)}>显示更早的调用</Button>}
      </Card.Content>
    </Card>
    </>}
  </>;
}

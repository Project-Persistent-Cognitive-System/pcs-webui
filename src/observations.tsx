import { Button, Card, Chip, Link, Meter, ProgressCircle, Surface } from "@heroui/react";
import { paths } from "./routing";
import { GoalCard } from "./evidence";
import { AgencyEvidence } from "./agency-evidence";
import { useMemo } from "react";
import { ArrowUpRight, Clock3, Database, Layers3, Radio, RefreshCw, Workflow } from "lucide-react";
import { driveKeys, modulatorLabels, num, record, str, taskRoleName, taskRoles, type Principal, type Snapshot } from "./contracts";
import { CapacityBar, clearanceName, clamp, decimal, InfoTip, LabelChips, time } from "./presentation";
import type { Stream } from "./telemetry";
import { groupPulses } from "./trace-data";
import { eventDetail, gearName } from "./trace-format";
import { PulseStrip } from "./trace-views";
import "./trace-ui.css";

export { taskPhaseName } from "./trace-format";

import { DriveCard } from "./drive-card";
import { FlutedGlass } from "./fluted-glass";
import { OverviewLinkCard } from "./overview-link-card";
import { traces, stats, format, duration } from "./usage-data";

export function Modulators({ principal }: { principal?: Principal }) {
  return <div className="modulator-gauges" role="group" aria-label="神经调制">{Object.entries(modulatorLabels).map(([key, { name, description }]) => {
    const value = principal?.mind.modulators[key as keyof typeof modulatorLabels];
    return <div className="modulator-gauge" key={key}>
      <div className="modulator-dial">
        <ProgressCircle aria-label={name} aria-hidden="true" value={value ?? 0} maxValue={1}>
          <ProgressCircle.Track><ProgressCircle.TrackCircle /><ProgressCircle.FillCircle /></ProgressCircle.Track>
        </ProgressCircle>
        <strong>{value === undefined ? "—" : decimal.format(value)}</strong>
      </div>
      <span>{name}</span><small>{description}</small>
    </div>;
  })}</div>;
}

export function Overview({ snapshot, principal, events, online, onRefresh, updatedAt, token, mock }: {
  token: string; mock: boolean;
  snapshot?: Snapshot; principal?: Principal; events: Stream; online: boolean; onRefresh: () => void; updatedAt: number;
}) {
  const pulses = useMemo(() => groupPulses(events.activity), [events.activity]);
  const samples = useMemo(() => events.entries.filter((item) => item.kind === "MindTick").slice(0, 22).reverse(), [events.entries]);
  const mind = principal?.mind;
  const prior = principal?.runtime.dynamics_prior;
  const qos = principal?.runtime.qos;
  const energy = mind?.root_drives.energy;
  const stateSummary = energy === undefined ? "授权后可查看四维内稳态和场域状态。" :
    energy < (prior?.external_energy_floor ?? 0.3) ? "精力处于低位，先留些时间恢复。" :
    energy < (prior?.setpoints?.energy ?? 0.7) - 0.08 ? "有点疲惫，仍在慢慢处理手头的事。" :
    "状态平稳，可以继续聊天和整理最近的观察。";
  const modelRoutes = principal?.model_routing?.routes;
  const routeValues = Object.values(modelRoutes ?? {});
  const activeCount = routeValues.filter(route => route.active_model).length;
  const embedding = principal?.model_routing?.embedding_space;
  const associated = new Set(pulses.flatMap((pulse) => pulse.events.map((event) => event.id)));
  const detachedCalls = events.activity.filter((event) => event.kind === "ModelCallTrace" && !associated.has(event.id)).slice(0, 4);
  const wavePanel = (
    <Card className="wave-panel">
      <Card.Header className="split-header"><Card.Title>认知波次与并行执行</Card.Title>
        <Link href={paths.telemetry} className="trace-link" aria-label="打开遥测工作台">分析<ArrowUpRight size={16} /></Link>
      </Card.Header>
      <Card.Content className="wave-feed" role="region" aria-label="近期认知波次" tabIndex={0}><PulseStrip pulses={pulses} authorized={Boolean(principal)} connected={events.status === "open"} />
        {detachedCalls.length > 0 && <div className="trace-detached">
          <strong>未关联的模型调用</strong>
          {detachedCalls.map((call) => <div key={call.id}><span>{taskRoleName(str(call.data.task_role)) || "模型调用"}</span><span>{eventDetail(call)}</span></div>)}
        </div>}
      </Card.Content>
    </Card>
  );
  return <>
    <Surface className="identity-stage" aria-label="实例状态" data-streaming={online && events.status === "open"}>
      <FlutedGlass running={online && events.status === "open"} />
      <div className="identity-heading">
        <h1>运行概览</h1>
        <Button variant="secondary" size="sm" className="snapshot-refresh" onPress={onRefresh}><RefreshCw aria-hidden="true" />刷新快照</Button>
      </div>
      <div className="identity-copy">
        <h2>{principal?.runtime.display_name?.trim() || principal?.runtime.persona?.trim() || "PCS 实例"}</h2>
        <p>{principal?.runtime.identity_summary?.trim() || "使用控制令牌查看当前实例。"}</p>
      </div>
      <div className="identity-meta">
        <span><i className="status-dot" data-on={online} />{online ? "控制面已连接" : "等待控制面连接"}</span>
        {principal && <span><Workflow aria-hidden="true"/>{mock ? "模拟推理" : !routeValues.length ? "模型状态未知" :
          activeCount ? "有可用候选 " + activeCount + " / " + routeValues.length : "无就绪候选 · 离线或凭据不可用"}</span>}
        {principal && <span><Radio aria-hidden="true"/>{gearName(pulses[0])}</span>}
        {mind && <span><Clock3 aria-hidden="true"/>单调时间 +{mind.updated_mono_ms.toLocaleString("zh-CN")} ms</span>}
        {snapshot && "public_turns" in snapshot && <span>公开视图 · {snapshot.public_turns} 轮</span>}
      </div>
    </Surface>
    {principal ? <>
    <section aria-labelledby="drive-heading">
      <header className="drive-heading"><h2 id="drive-heading">四维内稳态</h2><p>{stateSummary}</p></header>
      <div className="drive-grid">{driveKeys.map((key) => {
        const series = samples.map((item) => num(record(item.data.root_drives ?? record(item.data.mind).root_drives)[key])).filter((n): n is number => n !== undefined);
        return <DriveCard key={key} drive={key} value={mind?.root_drives[key]} target={prior?.setpoints?.[key]}
          floor={key === "energy" ? prior?.external_energy_floor : undefined} series={series} />;
      })}</div>
    </section>
    <div className="overview-panels">
      <Card>
        <Card.Header><Card.Title>神经调制</Card.Title><Card.Description>调制强度 · 0–1</Card.Description></Card.Header>
        <Card.Content className="stack">
          <Modulators principal={principal} />
          {prior && <dl className="dynamics-prior">
            {prior.eps_min !== undefined && prior.eps_max !== undefined && <div><dt>稳态区间</dt><dd>{prior.eps_min} – {prior.eps_max}</dd></div>}
            {prior.dmn_idle_threshold_ms !== undefined && <div><dt>{prior.motivation ? "静默自省最短间隔" : "静默自省启动阈值"}</dt><dd>{prior.dmn_idle_threshold_ms / 1000} 秒</dd></div>}
          </dl>}
        </Card.Content>
      </Card>
      <Card>
        <Card.Header className="split-header"><Card.Title>情绪与目标</Card.Title><InfoTip label="情绪痕迹衰减说明">按衰减半衰期与 PCS 单调时钟计算剩余强度。</InfoTip></Card.Header>
        <Card.Content className="stack mind-feed">
          {mind && (mind.agency ? <AgencyEvidence key={events.scope} value={mind.agency} />
            : <small className="text-muted">当前宿主未提供关切与实践记录。</small>)}
          {(mind?.emotion_traces ?? []).map((trace, index) => {
            const elapsed = Math.max(0, (mind?.updated_mono_ms ?? 0) - trace.created_mono_ms);
            const value = trace.half_life_ms > 0 ? trace.initial_intensity * 2 ** (-elapsed / trace.half_life_ms) : 0;
            return <div className="mind-item" key={trace.created_mono_ms + "-" + index}><div><strong>{trace.causal_summary}</strong><span>{decimal.format(value)}</span></div>
              <Meter size="sm" color="warning" aria-label={trace.causal_summary + "剩余强度"} value={clamp(value)} maxValue={1}>
                <Meter.Track><Meter.Fill /></Meter.Track>
              </Meter>
              <small>衰减半衰期 {decimal.format(trace.half_life_ms / 1000)} 秒{trace.evaluation && <> · {trace.evaluation.valence > 0 ? "趋近理想状态" : trace.evaluation.valence < 0 ? "偏离理想状态" : "无净变化"}</>}</small><LabelChips label={trace.origin_label} /></div>;
          })}
          {(mind?.temporal_goals ?? []).map((goal, index) => <GoalCard key={goal.progress?.id || goal.description + index}
            goal={goal} token={token} mock={mock} onRefresh={onRefresh} scope={events.scope}
            enabled={Boolean(prior?.motivation)} attempts={mind?.interactions?.attempts ?? []} />)}
          {!mind ? <p className="empty-copy">授权后可见。<Link href={paths.settings}>设置令牌</Link></p> :
            !mind.emotion_traces?.length && !mind.temporal_goals?.length && <p className="empty-copy">当前没有情绪痕迹或待跟进目标。</p>}
        </Card.Content>
      </Card>
      {wavePanel}
    <UsagePreview principal={principal} events={events} />
      <Card>
        <Card.Header><Card.Title>QoS 与活跃场域</Card.Title></Card.Header>
        <Card.Content className="stack">
          {qos ? <div><div className="qos-caption"><span>物理槽位</span><strong>共 {qos.max_concurrent_requests} · 预留 {qos.realtime_reserved_slots} · 共享 {qos.max_concurrent_requests - qos.realtime_reserved_slots}</strong></div>
            <CapacityBar total={qos.max_concurrent_requests} reserved={qos.realtime_reserved_slots} />
            <p className="small-note">{qos.in_use !== undefined ? "当前占用 " + qos.in_use + " · " : ""}{qos.available !== undefined ? "可用 " + qos.available + " · " : ""}{qos.preempt_wait_ms !== undefined ? "抢占等待 " + qos.preempt_wait_ms + " ms" : ""}</p></div> : <p className="empty-copy">当前快照尚未提供 QoS。</p>}
          {principal?.contexts.map((arena) => <div className="qos-caption" key={arena.arena_key}>
            <strong>{arena.arena_key}</strong><span>{clearanceName(arena.clearance)} · 场域序号 {arena.arena_seq ?? "—"}</span></div>)}
        </Card.Content>
      </Card>
      <OverviewLinkCard title="认知模块模型路由" description="候选按顺序与凭据筛选，最近调用取自当前事件流。" label="管理模型路由" href={paths.configuration}>
        {embedding && <p className="small-note mb-1 flex flex-wrap items-center gap-1.5"><Database size={14} aria-hidden="true" />
          {embedding.offline_database ? "离线向量库" : "主向量库"} · {embedding.dimension} 维
          {embedding.identity_drift && <Chip size="sm" color="warning" variant="soft">嵌入模型已变更</Chip>}</p>}
        <dl className="route-summary">{Object.entries(taskRoles).map(([key, name]) => {
          const route = modelRoutes?.[key];
          const last = events.activity.find(event => event.kind === "ModelCallTrace" && event.data.task_role === key);
          return <div key={key}>
            <dt>{name}</dt><dd>{route?.active_model ?? (route?.models.length ? "无就绪候选" : modelRoutes ? "未配置" : "未提供")}</dd>
            {route?.models[0] && route.active_model !== route.models[0] && <dd className="w-full text-xs text-muted">首选 {route.models[0]}</dd>}
            <dd className="w-full text-xs text-muted">{last ? "最近 · " + eventDetail(last) : "暂无调用样本"}</dd>
          </div>;
        })}</dl>
      </OverviewLinkCard>
    </div>
    </> : <div className="overview-panels">
      {wavePanel}
      <OverviewLinkCard title="实例数据" description="管理员视图" href={paths.settings} label="设置控制令牌">
        <div className="public-overview"><Layers3 aria-hidden="true" /><p>设置控制令牌后，可查看四维内稳态、活跃场域和模型用量。</p>
          <Link href={paths.settings}>前往授权设置</Link></div>
      </OverviewLinkCard>
    </div>}
    {snapshot && updatedAt > 0 && <p className="metadata">快照更新于 {time(updatedAt)}</p>}
  </>;
}

function UsagePreview({ principal, events }: { principal?: Principal; events: Stream }) {
  const sample = useMemo(() => traces(events.entries), [events.entries]);
  const summary = principal?.usage_summary;
  const view = stats(summary, sample);
  const classified = summary ? summary.trusted_tokens + summary.external_tokens : 0;
  const trusted = summary && classified > 0 ? Math.round(100 * summary.trusted_tokens / classified) : undefined;
  return <OverviewLinkCard title="模型用量" description={summary ? "PCS 汇总 · 当前运行实例" : principal ? "当前页面接收的调用样本" : "授权后可查看用量"} href={paths.usage} label="用量管理">
    <div className="usage-glance">
      <div><span>计量 Token</span><strong className="usage-total">{view.tokens === undefined ? "—" : format.format(view.tokens)}</strong></div>
      {trusted !== undefined && <div className="usage-mix">
        <Meter aria-label="内部授信占比" value={trusted} size="sm"><Meter.Track><Meter.Fill /></Meter.Track></Meter>
        <div><span>内部授信 {trusted}%</span><span>外部触发 {100-trusted}%</span></div>
      </div>}
      <dl><div><dt>模型调用</dt><dd>{principal ? format.format(view.calls) : "—"}</dd></div>
        <div><dt>{view.avgFromServer ? "平均延迟" : "样本平均延迟"}</dt><dd>{view.avg === undefined ? "—" : duration.format(view.avg) + " ms"}</dd></div></dl>
    </div>
  </OverviewLinkCard>;
}

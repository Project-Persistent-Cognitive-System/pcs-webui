import { Accordion, Button, Chip, Link, Slider, Table } from "@heroui/react";
import { ArrowUpRight, AudioLines, CircleDot, Focus, Layers3, Radio, ScanLine, Workflow } from "lucide-react";
import { str, taskRoleName } from "./contracts";
import { time } from "./presentation";
import { paths } from "./routing";
import { eventNames, type TelemetryEntry as Entry } from "./telemetry";
import { bounds, callTree, elapsed, histogram, pulseStatus, span, traceIssue, type Pulse } from "./trace-data";
import { eventDetail, gearName, stageOf } from "./trace-format";

const stages = [
  ["attention", "注意门控", Focus], ["executive", "规划与广播", Workflow],
  ["speech", "语言表达", AudioLines], ["tools", "动作与工具", Layers3], ["monitor", "结果核验", ScanLine],
] as const;

export function PulseStrip({ pulses, authorized, connected }: { pulses: Pulse[]; authorized: boolean; connected: boolean }) {
  if (!pulses.length) return <div className="pulse-idle">
    <Radio size={23} aria-hidden="true" />
    <strong>{connected ? "暂未收到认知波次" : "正在等待事件流"}</strong>
    <span>{authorized ? "有新的门控判别或执行活动时，这里会自动更新。" : "仅显示公开事件，等待授权事件流可查看更多。"}</span>
    {authorized && <Link className="trace-link" href={paths.telemetry + "?history=24"}>查看历史记录<ArrowUpRight size={15} /></Link>}
  </div>;
  return <Accordion variant="default" className="pulse-stack">
    {pulses.slice(0, 6).map(pulse => {
      const rows = stages.map(([key, label, Icon]) => ({ key, label, Icon, events: pulse.events.filter(e => stageOf(e) === key) }));
      const attempts = pulse.events.filter(e => e.kind === "ModelCallTrace").length;
      const status = pulseStatus(pulse);
      const preview = rows.filter(r => r.events.length).map(r => r.label).join("、");
      return <Accordion.Item key={pulse.key} id={pulse.key}>
        <Accordion.Heading><Accordion.Trigger className="pulse-trigger">
          <span className="pulse-summary">
            <span className="pulse-label"><strong>{pulse.arena || "场域未提供"}</strong>
              {pulse.seq !== undefined && <span className="pulse-sequence">#{pulse.seq}</span>}
              <Chip size="sm" variant="soft" color="default" className="gear-chip" data-gear={pulse.gear}>{gearName(pulse)}</Chip>
            </span>
            <span className="pulse-result">{status}{attempts ? " · " + attempts + " 次调用" : ""}</span>
            {pulse.wave && <span className="sr-only">{pulse.wave}</span>}
          </span>
          <span className="pulse-phases" title={preview}><span className="sr-only">{preview}</span>
            {rows.map(({ events, key, Icon }) => <span key={key} data-stage={events.length ? key : ""} aria-hidden="true">
              <Icon size={15} /></span>)}
          </span>
          <time>{time(pulse.when)}</time><Accordion.Indicator />
        </Accordion.Trigger></Accordion.Heading>
        <Accordion.Panel><Accordion.Body>
          <div className="pulse-events">
            {rows.filter(r => r.events.length).map(({ key, Icon, label, events }) =>
              <div data-stage={key} key={key}><strong><Icon size={15} />{label}</strong>
                <div>{events.slice(-5).map(e => <span key={e.id}>{eventDetail(e)}</span>)}</div>
              </div>)}
            {pulse.wave && <Link href={paths.telemetry + "?wave=" + encodeURIComponent(pulse.wave)} className="trace-link">分析此波次<ArrowUpRight size={15} /></Link>}
          </div>
        </Accordion.Body></Accordion.Panel>
      </Accordion.Item>;
    })}
  </Accordion>;
}

export function preciseTime(ms: number) {
  return time(ms) + "." + String(ms % 1000).padStart(3, "0");
}

export function ActivityRange({ entries, range, onRange }: {
  entries: Entry[]; range: number[]; onRange: (range: number[]) => void;
}) {
  const { bins, peak, start, end } = histogram(entries, 96);
  const indexTime = (n: number) => preciseTime(Math.round(start + (end - start) * n / 1000));
  return <div className="trace-brush">
    <div className="trace-times"><span>{indexTime(range[0])}</span><strong>分析区间</strong><span>{indexTime(range[1])}</span></div>
    <div className="trace-bars" aria-hidden="true">
      {bins.map(({ all, issues }, i) => <div key={i} data-dimmed={i / bins.length > range[1] / 1000 || (i + 1) / bins.length < range[0] / 1000}>
        {all > 0 && <span style={{ height: Math.max(10, all / peak * 100) + "%" }}>
          {issues > 0 && <i style={{ height: issues / all * 100 + "%" }} />}
        </span>}
      </div>)}
    </div>
    <Slider aria-label="分析时间区间" value={range} minValue={0} maxValue={1000} step={1}
      onChange={v => { if (Array.isArray(v) && v[0] < v[1]) onRange(v); }}>
      <Slider.Track><Slider.Fill />
        <Slider.Thumb index={0} aria-label={"区间起点 " + indexTime(range[0])} />
        <Slider.Thumb index={1} aria-label={"区间终点 " + indexTime(range[1])} />
      </Slider.Track>
    </Slider>
  </div>;
}

type Inspect = { entries: Entry[]; onInspect: (event: Entry) => void };

export function Timeline({ entries, onInspect, interval }: Inspect & { interval?: { start: number; end: number } }) {
  const { start, end } = interval ?? bounds(entries);
  const x = (ts: number) => Math.min(100, Math.max(0, 100 * (ts - start) / (end - start)));
  const source = entries[0].occurredAt !== undefined;
  return <section className="trace-chart" aria-label="执行时间轴">
    <div className="trace-axis">
      <strong>{source ? "源端时间" : "接收时间"}</strong>
      <span>{preciseTime(start)}<span>{preciseTime(Math.floor((end + start) / 2))}</span>{preciseTime(end)}</span><span>耗时</span>
    </div>
    <ol>
      {[...entries].reverse().map(entry => {
        const bar = span(entry), duration = elapsed(entry), isSpan = bar.start !== bar.end;
        const summary = eventDetail(entry);
        return <li key={entry.id} data-stage={stageOf(entry)} data-issue={traceIssue(entry)}>
          <Button variant="ghost" className="trace-track" onPress={() => onInspect(entry)}
            aria-label={[eventNames[entry.kind], summary, preciseTime(bar.end)].join(" · ")}>
            <span className="trace-track-label"><strong>{eventNames[entry.kind]}</strong>
              <small>{[str(entry.data.arena_key), summary].filter(Boolean).join(" · ")}</small></span>
            <span className="trace-rail" aria-hidden="true">
              <i data-span={isSpan} style={{ left: x(bar.start) + "%", width: isSpan ? x(bar.end) - x(bar.start) + "%" : undefined }} />
            </span>
            <span>{duration == null ? "—" : duration + " ms"}</span>
          </Button>
        </li>;
      })}
    </ol>
    <div className="small-note">{source ? "横条表示有起止记录的执行区间，点表示单次事件。并行任务的耗时会重叠。" :
      "实时流仅标出浏览器接收时间。查看历史可按服务器记录的起止时间分析执行重叠。"}</div>
  </section>;
}

export function CallTree({ entries, onInspect }: Inspect) {
  const roots = callTree(entries);
  if (!roots.length) return <p className="trace-notice">当前选择中没有模型调用记录。</p>;
  return <div className="trace-tree">{roots.map(root => <section key={root.calls.values().next().value?.[0].id}>
    <h3><Workflow size={17} aria-hidden="true" />{root.arena || "场域未提供"}<span>{root.wave || "未关联波次"}</span></h3>
    {Array.from(root.calls.values(), attempts => {
      const first = attempts[0];
      return <div className="trace-request" key={first.id}>
        <p><strong>{taskRoleName(str(first.data.task_role)) || "模型调用"}</strong><span>{str(first.data.logical_id, "未提供逻辑请求 ID")}</span></p>
        <ol>{attempts.map(entry => <li key={entry.id}>
          <Button variant="ghost" className="trace-attempt" onPress={() => onInspect(entry)}>
            <CircleDot aria-hidden="true" size={14} />
            <span>{eventDetail(entry)}</span>
            {typeof entry.data.fallback_index === "number" && <small>候选 {entry.data.fallback_index + 1}</small>}
            <span data-issue={entry.data.ok === false}>{entry.data.ok === true ? "成功" : entry.data.ok === false ? "失败" : "未提供"}</span>
          </Button>
        </li>)}</ol>
      </div>;
    })}
  </section>)}</div>;
}

export function EventLog({ entries, onInspect }: Inspect) {
  const stamp = entries[0].occurredAt === undefined ? "接收时间" : "源端时间";
  return <Table><Table.ScrollContainer><Table.Content aria-label="遥测事件">
    <Table.Header>{[stamp, "类型", "场域 / 订阅者", "详情"].map((col, i) =>
      <Table.Column isRowHeader={i === 0} key={col}>{col}</Table.Column>)}</Table.Header>
    <Table.Body>{entries.map(event => <Table.Row key={event.id} id={event.id}>
      <Table.Cell className="mono">{preciseTime(event.receivedAt)}</Table.Cell>
      <Table.Cell><Chip size="sm" variant="soft" color={traceIssue(event) ? "warning" : "default"}>{eventNames[event.kind]}</Chip></Table.Cell>
      <Table.Cell>{str(event.data.arena_key ?? event.data.subscriber, "—")}</Table.Cell>
      <Table.Cell><Button size="sm" variant="ghost" className="trace-detail" onPress={() => onInspect(event)}>{eventDetail(event)}</Button>
        {str(event.data.wave_id) && <small className="event-context">{str(event.data.wave_id)}</small>}</Table.Cell>
    </Table.Row>)}</Table.Body>
  </Table.Content></Table.ScrollContainer></Table>;
}

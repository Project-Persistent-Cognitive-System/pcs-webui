import { Button, Drawer, Label, Link, NumberField } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { ApiError, str, taskRoleName } from "./contracts";
import { FieldSwitch } from "./field-switch";
import { paths } from "./routing";
import { eventNames, type TelemetryEntry } from "./telemetry";
import { elapsed, span } from "./trace-data";
import { eventDetail } from "./trace-format";
import { getRetention, saveRetention, type Retention } from "./trace-history";
import { preciseTime } from "./trace-views";

const day = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });

function timestamp(ms: number) {
  return day.format(ms) + " " + preciseTime(ms);
}

export function traceError(error: Error) {
  if (error instanceof ApiError && [404, 405, 501].includes(error.status))
    return "当前实例不支持历史遥测。仍可查看本次会话的实时流。";
  return error instanceof ApiError ? error.message : "无法读取遥测记录，请检查连接或控制面版本。";
}

function retentionLabel(hours: number) {
  return hours === 0 ? "已关闭" : hours + " 小时";
}

type SettingsProps = { token: string; scope: string; onClose: () => void; onSaved: (value: Retention) => void };

export function RetentionDrawer({ token, scope, onClose, onSaved }: SettingsProps) {
  const client = useQueryClient();
  const read = useQuery({
    queryKey: ["pcs", "telemetry", "settings", scope], queryFn: ({ signal }) => getRetention(token, signal),
    gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const [draft, setDraft] = useState<number>();
  const [confirmed, confirm] = useState(false);
  const save = useMutation({
    mutationFn: (next: Retention) => saveRetention(token, next),
    onSuccess: value => {
      client.removeQueries({ queryKey: ["pcs", "billing", "ledger"] });
      client.removeQueries({ queryKey: ["pcs", "telemetry", "history"] });
      client.removeQueries({ queryKey: ["pcs", "memory", "wave"] });
      client.removeQueries({ queryKey: ["pcs", "memory", "waves"] });
      onSaved(value);
    },
  });
  const hours = draft ?? read.data?.retention_hours ?? 24;
  const reduced = read.data && hours < read.data.retention_hours;
  const conflict = save.error instanceof ApiError && save.error.status === 409;
  function change(next: number) {
    setDraft(next);
    confirm(false);
  }
  function reload() {
    setDraft(undefined);
    confirm(false);
    save.reset();
    void read.refetch();
  }
  return <Drawer.Backdrop isOpen onOpenChange={open => !open && onClose()} isDismissable={!save.isPending}>
    <Drawer.Content placement="right"><Drawer.Dialog>
      <Drawer.Header><Drawer.Heading>保留设置</Drawer.Heading></Drawer.Header>
      <Drawer.Body className="parameter-sections content-start">
        {read.isFetching ? <p role="status">正在读取保留设置…</p> : read.data && !read.isError && <>
          <p className="small-note">当前{retentionLabel(read.data.retention_hours)}。服务器默认保留最近 24 小时的脱敏事件和逐次计费明细，最长 30 天。实时流独立运行。</p>
          <FieldSwitch label="保留历史摘要" isSelected={hours !== 0} onChange={on => change(on ? read.data.retention_hours || 24 : 0)}
            isDisabled={save.isPending || conflict} />
          {hours !== 0 && <NumberField fullWidth minValue={1} maxValue={720} step={1} value={hours} onChange={change}
            isDisabled={save.isPending || conflict}>
            <Label>保留时长（小时）</Label>
            <NumberField.Group><NumberField.DecrementButton /><NumberField.Input /><NumberField.IncrementButton /></NumberField.Group>
          </NumberField>}
          {reduced && <>
            <p className="trace-caution">{hours === 0 ? "关闭将清空全部历史摘要及逐次计费明细，无法恢复。" :
              "缩短期限将删除超过 " + hours + " 小时的历史摘要及逐次计费明细，无法恢复。"}</p>
            <FieldSwitch label="确认删除这些记录" isSelected={confirmed} onChange={confirm} isDisabled={save.isPending} />
          </>}
        </>}
        {(save.error || read.error) && <div className="form-flow"><p role="alert" className="trace-caution">
          {conflict ? "保留设置已在其他窗口更改。请重新读取后再修改。" : traceError((save.error || read.error)!)}
        </p><Button size="sm" variant="secondary" onPress={reload}>重新读取</Button></div>}
      </Drawer.Body>
      <Drawer.Footer>
        <Button variant="ghost" onPress={onClose} isDisabled={save.isPending}>取消</Button>
        <Button variant={reduced ? "danger" : "primary"} isPending={save.isPending}
          isDisabled={!read.data || read.isFetching || read.isError || conflict || !Number.isInteger(hours) ||
            hours === read.data.retention_hours || (reduced && !confirmed)}
          onPress={() => read.data && save.mutate({ revision: read.data.revision, retention_hours: hours })}>
          {reduced ? "删除并保存" : "保存设置"}
        </Button>
      </Drawer.Footer>
    </Drawer.Dialog></Drawer.Content>
  </Drawer.Backdrop>;
}

export function EventDrawer({ entry, authorized, onClose }: {
  entry: TelemetryEntry; authorized: boolean; onClose: () => void;
}) {
  const data = entry.data, bar = span(entry), duration = elapsed(entry);
  const wave = str(data.wave_id), task = str(data.task_id), logical = str(data.logical_id), arena = str(data.arena_key);
  const run = entry.eventId ? entry.run : undefined;
  const ref = (kind: string, id: string) => "?" + new URLSearchParams({
    [kind]: id, ...(run ? { run } : {}), ...(arena ? { arena } : {}),
  }).toString();
  const fields: [string, unknown][] = [
    [entry.occurredAt === undefined ? "浏览器接收" : "服务端记录", timestamp(bar.end)],
    ["开始时间", bar.start < bar.end ? timestamp(bar.start) : undefined],
    ["耗时", duration === undefined ? undefined : duration + " ms"],
    ["场域", arena], ["触发序号", data.trigger_seq ?? data.arena_seq], ["波次", wave], ["任务", task],
    ["模块", str(data.task_role) && taskRoleName(str(data.task_role))], ["服务商", data.provider_id],
    ["模型", data.model_id], ["协议", data.protocol], ["用量（Token）", data.usage_tokens],
    ["逻辑请求", logical], ["尝试", data.attempt_id], ["实例运行 ID", run], ["事件 ID", entry.eventId],
    ["关切", data.concern_id], ["目标", data.goal_id], ["目标版本", data.goal_revision], ["证据", data.evidence_id],
    ["插件实例", data.instance], ["订阅者", data.subscriber], ["动作", data.action_id],
  ];
  for (const [key, name] of [["recalled", "召回"], ["compiled", "编入规划"], ["pointers", "指针"], ["action_ids", "动作"]]) {
    const ids = data[key];
    if (Array.isArray(ids)) fields.push([name, ids.filter(id => typeof id === "string").join("、") || "无"]);
  }
  return <Drawer.Backdrop isOpen onOpenChange={open => !open && onClose()}>
    <Drawer.Content placement="right"><Drawer.Dialog>
      <Drawer.CloseTrigger /><Drawer.Header><Drawer.Heading>{eventNames[entry.kind]}详情</Drawer.Heading></Drawer.Header>
      <Drawer.Body className="parameter-sections content-start">
        <p className="break-anywhere">{eventDetail(entry)}</p>
        <dl className="trace-properties">{fields.map(([name, value]) =>
          (typeof value === "string" && value || typeof value === "number") &&
          <div key={name}><dt>{name}</dt><dd>{String(value)}</dd></div>)}</dl>
        <div className="trace-jumps">
          {authorized && entry.kind === "GoalEvidenceApplied" && str(data.goal_id) &&
            <Link href={paths.telemetry + "?" + new URLSearchParams({ view:"agency", goal:str(data.goal_id), arena })}>
              跟踪这个目标<ArrowUpRight size={15} />
            </Link>}
          {authorized && entry.kind === "AgencyDecision" && <Link href={paths.telemetry + "?" + new URLSearchParams({
            view:"agency", ...(run ? { run } : { live:"1", connection:entry.run ?? "" }), ...(arena ? { arena } : {}), ...(wave ? { wave } : {}),
            ...(typeof data.trigger_seq === "number" ? { trigger:String(data.trigger_seq) } : {}),
          })}>回看这次决策<ArrowUpRight size={15} /></Link>}
          {wave && <Link href={paths.telemetry + ref("wave", wave)} onPress={onClose}>分析此波次<ArrowUpRight size={15} /></Link>}
          {task && <Link href={paths.telemetry + ref("task", task)} onPress={onClose}>查看相关任务<ArrowUpRight size={15} /></Link>}
          {wave && authorized && <Link href={paths.memory + ref("wave", wave)}>查看波次记忆<ArrowUpRight size={15} /></Link>}
          {logical && authorized && <Link href={paths.usage + "?logical=" + encodeURIComponent(logical)}>查看逐次计费<ArrowUpRight size={15} /></Link>}
        </div>
      </Drawer.Body>
    </Drawer.Dialog></Drawer.Content>
  </Drawer.Backdrop>;
}

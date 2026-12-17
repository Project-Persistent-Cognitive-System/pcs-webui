import { AlertDialog, Button, Chip, Drawer, Input, Label, TextField, ToggleButton } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Check, Clock3, History, Milestone, Pause, Play, Undo2, X } from "lucide-react";
import { ApiError, submitEvidence, type EvidenceInput, type GoalResult, type Interaction, type TemporalGoal } from "./contracts";
import { dateTime, LabelChips } from "./presentation";
import { Picker } from "./picker";

type Receipt = { id: string; expected: number; notice: string };
type Session = { token: string; scope: string; onRefresh: () => void };

// A queued event can outlive the drawer, the selected interaction and even its workspace.
// Keep only the receipt in the same memory-only scope as state, never a token or payload.
export function useEvidence({ scope, token, onRefresh }: Session, target: string, revision: number,
  current?: string | null, seen?: string[]) {
  const client = useQueryClient();
  const queryKey = ["pcs", "state", scope, "evidence", target];
  const { data: receipt } = useQuery<Receipt | null>({
    queryKey, queryFn: () => null, enabled: false, gcTime: 4 * 60 * 60 * 1000,
  });
  const verified = receipt && ((current === receipt.id && revision === receipt.expected + 1) || seen?.includes(receipt.id));
  const waiting = Boolean(receipt?.id && revision <= receipt.expected && !verified);
  const notice = !receipt ? "" : verified ? "已核对本次提交" :
    receipt.id && !waiting ? "记录已变化，请核对最新状态。本次提交未得到确认。" : receipt.notice;

  async function send(input: EvidenceInput) {
    const previous = client.getQueryData<Receipt>(queryKey);
    if (previous?.id && revision <= previous.expected) return;
    const id = crypto.randomUUID();
    const kind = "goal" in input ? "目标记录" : "反馈";
    const update = (message: string, settled = false) => client.setQueryData<Receipt>(queryKey, old =>
      old?.id === id ? { id: settled ? "" : id, expected: revision, notice: message } : old);
    client.setQueryData<Receipt>(queryKey, { id, expected: revision, notice: "正在核对" + kind + "…" });
    try {
      await submitEvidence(id, revision, input, token);
      update(kind + "已确认，正在同步状态。");
    } catch (error) {
      if (error instanceof ApiError && error.status === 202) {
        update(kind + "待核对，请等待状态更新。");
      } else if (error instanceof ApiError && error.status >= 400) {
        update(error.status === 409 ? "记录已变化或不可修改，请核对最新状态。" :
          error.status === 501 ? "当前实例暂不支持此操作。" : error.message, true);
      } else {
        update(kind + "尚未收到可验证的回执，请刷新核对。");
      }
    } finally { onRefresh(); }
  }
  return { waiting, notice, send };
}

const statusNames = {
  active: "跟进中", waiting: "等待", blocked: "受阻", completed: "已完成", revoked: "已撤销", expired: "已过期",
};
type Progress = NonNullable<TemporalGoal["progress"]>;
const choices = [
  ["progress", "有进展", Milestone], ["fulfilled", "已完成", Check], ["wait", "等待至", Clock3], ["blocked", "受阻", Pause],
  ["resume", "恢复跟进", Play], ["setback", "有挫折", Undo2], ["revoke", "撤销目标", X], ["retract", "撤回证据", History],
] as const;
type Choice = typeof choices[number][0];

function retractable(p: Progress) {
  const entries = new Map<string, string>();
  if (p.previous && p.previous[0] === p.evidence) entries.set(p.previous[0], "最近更改 · 恢复为" + statusNames[p.previous[1]]);
  if (p.completion && !entries.has(p.completion)) entries.set(p.completion, "完成记录");
  for (const [task, proof] of p.credits ?? []) {
    entries.set(proof, [entries.get(proof), "关联任务 " + task.slice(-8)].filter(Boolean).join(" · "));
  }
  return Array.from(entries, ([key, title]) => [key, title + " · " + key.slice(-8)] as const);
}

function eligible(attempts: Interaction[], goal: TemporalGoal, p: Progress) {
  if (p.created == null || !p.credits) return [];
  const created = p.created;
  const credited = new Set(p.credits.map(([task]) => task));
  return attempts.filter(a => a.complete && a.arena === p.arena && !credited.has(a.task_id)
    && a.label.integrity === goal.origin_label.integrity
    && JSON.stringify(a.label.confidentiality) === JSON.stringify(goal.origin_label.confidentiality)
    && created <= a.issued_at && a.issued_at <= a.observed_at && a.observed_at <= Date.now())
    .sort((a, b) => b.observed_at - a.observed_at);
}

type GoalProps = Session & { goal: TemporalGoal; mock: boolean; enabled: boolean; attempts: Interaction[] };

export function GoalCard(props: GoalProps) {
  const { goal, enabled, mock, attempts, onRefresh } = props;
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<{ key: Choice; revision: number }>();
  const [until, setUntil] = useState("");
  const [ref, setRef] = useState("");
  const [confirm, setConfirm] = useState(false);
  const p = goal.progress;
  const { notice, waiting, send } = useEvidence(props, "goal/" + p?.id, p?.revision ?? 0, p?.evidence, p?.seen);
  const versioned = p && p.revision > 0 && p.id && !/^0+(?:-0+)*$/.test(p.id);
  const canEdit = Boolean(versioned && p?.arena && enabled && !mock);
  const terminal = p && (["completed", "expired", "revoked"].includes(p.status) || (p.expires != null && p.expires <= Date.now()));
  const withdrawals = p ? retractable(p) : [];
  const association = edit?.key === "fulfilled" || edit?.key === "setback";
  const matches = p && association ? eligible(attempts, goal, p) : [];
  const task = matches.find(a => a.task_id === ref);
  const selected = choices.find(([key]) => key === edit?.key);
  const stale = edit && edit.revision !== p?.revision;
  const valid = Boolean(canEdit && edit && !stale && !waiting && (!terminal || edit.key === "retract")
    && (edit.key !== "wait" || Date.parse(until) > Date.now())
    && (edit.key !== "retract" || withdrawals.some(([key]) => key === ref))
    && (!association || !ref || task));
  const reset = (key?: Choice) => {
    setConfirm(false); setRef(""); setUntil("");
    setEdit(key && p ? { key, revision: p.revision } : undefined);
  };
  const submit = () => {
    if (!p || !edit || !valid || (edit.key === "wait" && !(Date.parse(until) > Date.now()))) return;
    const result: GoalResult = edit.key === "wait" ? { wait: Date.parse(until) } : edit.key === "retract" ? { retract: ref } : edit.key;
    void send({ goal: p.id, result, ...(association && task ? { task_id: task.task_id } : {}) });
    reset();
  };
  return <div className="mind-item min-w-0 wrap-anywhere">
    <div><strong>{goal.description}</strong><span>{goal.due_unix_ms == null ? "未设期限" : dateTime(goal.due_unix_ms)}</span></div>
    {versioned && p && <small>{statusNames[p.status]} · 版本 {p.revision}{p.last_progress != null && <> · {dateTime(p.last_progress)}</>}</small>}
    {p?.purpose && <small>自选目标 · {p.purpose.topic}</small>}
    {goal.target_entity_id && <small>关联实体 <code>{goal.target_entity_id}</code></small>}
    <div className="flex flex-wrap items-center justify-between gap-1"><LabelChips label={goal.origin_label} />
      {versioned && <Button size="sm" variant="secondary" onPress={() => { reset(); setOpen(true); }}>目标详情</Button>}
    </div>
    {notice && !open && <small role="status">{notice}</small>}
    {p && versioned && <Drawer.Backdrop isOpen={open} onOpenChange={setOpen}><Drawer.Content placement="right"><Drawer.Dialog>
      <Drawer.CloseTrigger /><Drawer.Header><Drawer.Heading>目标详情</Drawer.Heading></Drawer.Header>
      <Drawer.Body className="parameter-sections content-start">
        <section className="parameter-section">
          <header><h3 className="min-w-0 wrap-anywhere">{goal.description}</h3><Chip size="sm" variant="soft">{statusNames[p.status]}</Chip></header>
          <LabelChips label={goal.origin_label} />
          {p.purpose && <div className="grid min-w-0 gap-1.5 text-sm wrap-anywhere">
            <strong>自选目标 · {p.purpose.topic}</strong>
            <p>停止条件为{p.purpose.until}</p>
            <small className="text-muted">采纳波次 <code>{p.purpose.adopted_wave}</code></small>
            <small className="text-muted">关切 <code>{p.purpose.concern}</code></small>
            {p.considered != null && <small className="text-muted">最近已审议版本 {p.considered || "暂无"}</small>}
          </div>}
          <dl className="key-values text-sm">
            <div><dt>场域</dt><dd>{p.arena || "未绑定"}</dd></div>
            <div><dt>创建时间</dt><dd>{dateTime(p.created)}</dd></div>
            <div><dt>最近进展</dt><dd>{dateTime(p.last_progress)}</dd></div>
            <div><dt>到期时间</dt><dd>{dateTime(goal.due_unix_ms)}</dd></div>
            {p.retry_after != null && <div><dt>等待至</dt><dd>{dateTime(p.retry_after)}</dd></div>}
            {p.expires != null && <div><dt>失效时间</dt><dd>{dateTime(p.expires)}</dd></div>}
          </dl>
          <small className="wrap-anywhere text-muted">版本 {p.revision}{p.evidence && <> · 最近证据 <code>{p.evidence}</code></>}</small>
        </section>
        <section className="parameter-section">
          <header><h3>记录目标进展</h3></header>
          {!canEdit ? <p className="small-note">{mock ? "演示环境仅展示目标，不提交证据。" : !enabled ? "动机策略未启用，当前只能查看。" : "目标未绑定场域，暂时无法更新。"}</p> :
            <><p className="small-note">请根据实际结果提交。任务已交付并不能证明目标达成。</p>
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="目标结果">
              {choices.filter(([key]) => key === "retract" ? withdrawals.length > 0 : !terminal && (key !== "resume" || p.status !== "active"))
                .map(([key, title, Icon]) => <ToggleButton key={key} fullWidth isDisabled={waiting} isSelected={edit?.key === key}
                  onChange={selected => reset(selected ? key : undefined)}><Icon data-icon="inline-start"/>{title}</ToggleButton>)}
            </div>
            {terminal && !withdrawals.length && <p className="small-note">已结束，当前没有可撤回的证据。</p>}
            {edit?.key === "wait" && <TextField value={until} onChange={setUntil} isInvalid={Boolean(until && !(Date.parse(until) > Date.now()))}>
              <Label>等待至（本地时间）</Label><Input type="datetime-local" />
              {until && !(Date.parse(until) > Date.now()) && <small className="text-danger">请选择未来时间。</small>}</TextField>}
            {edit?.key === "retract" && <Picker label="要撤回的证据" value={ref} placeholder="选择证据" options={withdrawals} onChange={setRef} />}
            {association && <>
              <Picker label="关联已完成的任务（可选）" value={ref} onChange={setRef} options={[["", "不关联任务"],
                ...matches.map(a => [a.task_id, "#" + a.trigger_seq + " · " + a.action + " · " + dateTime(a.observed_at) + " · " + a.task_id.slice(-8)] as const)]} />
              <p className="small-note">{task ? "确认此任务影响了结果，PCS 会据此更新行动预期。" :
                matches.length ? "不关联时只改变目标状态，不调整行动预期。" : "没有符合条件的任务，仍可单独记录目标结果。"}</p>
            </>}
            {stale && <p role="alert">记录已变化，请重新选择操作。</p>}
            {edit && <Button isDisabled={!valid} onPress={() => setConfirm(true)}>核对并提交</Button>}</>}
          {notice && <p role="status" className="small-note">{notice}</p>}
          {waiting && <Button variant="outline" onPress={onRefresh}>刷新核对</Button>}
        </section>
      </Drawer.Body>
    </Drawer.Dialog></Drawer.Content></Drawer.Backdrop>}
    <AlertDialog.Backdrop isOpen={open && confirm} onOpenChange={setConfirm}><AlertDialog.Container><AlertDialog.Dialog>
      <AlertDialog.Header><AlertDialog.Heading>确认{selected?.[1]}{edit?.key === "wait" && dateTime(Date.parse(until))}？</AlertDialog.Heading></AlertDialog.Header>
      <AlertDialog.Body className="wrap-anywhere"><p>{goal.description} · 版本 {edit?.revision}</p>
        {association && <p>{task ? "同时确认该任务对结果有贡献，更新行动预期。任务 " + task.task_id : "仅更新目标，不关联任务。"}</p>}
        {edit?.key === "retract" && <p>撤回证据 {ref}，保留既有交付记录。</p>}
        {edit?.key === "revoke" && <p>撤销后将停止跟进这个目标。</p>}
        {!valid && <p role="alert">记录或时间已变化，请返回核对。</p>}
      </AlertDialog.Body>
      <AlertDialog.Footer><Button slot="close" variant="secondary">返回</Button>
        <Button isDisabled={!valid} onPress={submit}>确认提交</Button></AlertDialog.Footer>
    </AlertDialog.Dialog></AlertDialog.Container></AlertDialog.Backdrop>
  </div>;
}

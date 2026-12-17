import { Alert, AlertDialog, Button, Chip, Description, Drawer, FieldError, Input, Radio as FeedbackRadio, RadioGroup, TextArea, Label, ListBox, ScrollShadow, Select, Surface, TextField } from "@heroui/react";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Activity, ArrowUp, AudioLines, CheckCircle2, CircleAlert, KeyRound, PanelRightOpen, Radio, Square, UserRound } from "lucide-react";
import { api, perceptIdentities, perceptReceipt, type Arena, type Interaction, type PerceptIdentity, type Principal, type Reception, type Task, type Turn } from "./contracts";
import { useEvidence } from "./evidence";
import { ImageAttachments, encodeImage } from "./image-attachments";
import { Modulators, taskPhaseName } from "./observations";
import { clearanceName, dateTime, LabelChips, time } from "./presentation";
import { hasArchivedSpeech, type SpeechTask, type Stream } from "./telemetry";

const encoder = new TextEncoder();
const maxBytes = 16_384;
const roles: Record<string, string> = { user: "感知输入", assistant: "PCS", tool: "工具", summary: "摘要" };
const identityNames: Record<PerceptIdentity, string> = { PrincipalVerified: "委托人", TrustedPeer: "群内同伴", UntrustedExternal: "外部访客" };
const publicArena: Arena = { arena_key: "public", clearance: "Public" };
type Operation = { kind: "cancel" | "interrupt"; task: Task };

function TurnBubble({ turn, instance }: { turn: Turn; instance: string }) {
  const role = turn.role.toLowerCase();
  return <li className="turn" data-role={role}>
    <div className="turn-head"><strong>{role === "assistant" ? instance : roles[role] ?? turn.role}</strong><span>#{turn.arena_seq} · {time(turn.unix_ts)}</span>
      {turn.sender_anchor && <code>{turn.sender_anchor}</code>}{turn.interrupted && <Chip size="sm" variant="soft" color="warning">已中断</Chip>}</div>
    <div className="turn-body">{turn.content}</div>
    {Boolean(turn.attachments?.length) && <small>{turn.attachments?.length} 张图片</small>}
    <LabelChips label={turn.label} />
  </li>;
}

// MC-1 §1.4: an internal stimulus (idle DMN, due reminder, introspection) is not part of the conversation.
function InternalTurn({ turn }: { turn: Turn }) {
  return <li className="turn-internal" data-internal="true" title={turn.content}>
    <span className="turn-internal-text">内部自省：{turn.content}</span><span className="turn-internal-meta">#{turn.arena_seq} · {time(turn.unix_ts)}</span>
  </li>;
}

function StreamingBubble({ speech, instance }: { speech: SpeechTask; instance: string }) {
  const streaming = speech.interrupted === undefined;
  return <li className="turn" data-role="assistant" data-streaming={streaming}>
    <div className="turn-head"><strong>{instance}</strong><span>#{speech.arenaSeq}</span><Chip size="sm" variant="soft" color={speech.interrupted ? "warning" : "accent"}>
      {streaming ? "正在分句输出" : speech.interrupted ? "已中断" : "已核验，等待归档"}</Chip></div>
    <div className="turn-body" role="log" aria-label="实时分句">{speech.segments.map(({ segment_index, text }) =>
      <span key={segment_index}>{text}</span>)}</div>
    <Chip size="sm" variant="soft">{clearanceName(speech.confidentiality)}</Chip>
  </li>;
}

function canReport(attempt: Interaction, now: number) {
  const age = now - attempt.observed_at;
  return attempt.complete && attempt.sender?.trim() && attempt.delivered_segments > 0 && age >= 0 && age <= 30 * 86_400_000;
}

function InteractionFeedback({ attempt, token, scope, onRefresh, history = false }: {
  attempt: Interaction; token: string; scope: string; onRefresh: () => void; history?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Reception>();
  const [until, setUntil] = useState("");
  const [revision, setRevision] = useState(attempt.revision);
  const reading = attempt.assessment;
  const { notice, waiting, send } = useEvidence({ token, scope, onRefresh }, "feedback/" + attempt.task_id, attempt.revision, reading?.id);
  const current = !reading ? "意愿未知" : !reading.reception ? "反馈已撤回" :
    (reading.source === "report" ? "明确反馈" : "模型推测") + " · " + (reading.reception === "welcome" ? "愿意继续" : "不愿继续");
  const deferred = choice === "decline" && until ? Date.parse(until) : undefined;
  const expired = deferred !== undefined && !(deferred > Date.now());
  const stale = revision !== attempt.revision;
  function submit() {
    if (waiting || stale || choice === undefined || !canReport(attempt, Date.now()) ||
        (deferred !== undefined && !(deferred > Date.now()))) return;
    setOpen(false);
    void send({ task_id: attempt.task_id, reception: choice, ...(deferred !== undefined ? { defer_until: deferred } : {}) });
  }
  return <section aria-label={history ? "历史互动反馈 " + attempt.trigger_seq : "最近互动反馈"} className="interaction-feedback flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
    <span className="min-w-0 flex-1 truncate text-muted max-[23rem]:basis-full" title={attempt.sender ?? ""}>#{attempt.trigger_seq} · {attempt.sender}</span>
    <span>{current}</span>
    <Button size="sm" variant="ghost" isDisabled={waiting} onPress={() => {
      setRevision(attempt.revision); setChoice(undefined); setUntil(""); setOpen(true);
    }}>{reading?.reception ? "校正反馈" : "记录反馈"}</Button>
    {reading?.defer_until != null && reading.defer_until > Date.now() && <span className="text-muted">主动联系暂缓至 {dateTime(reading.defer_until)}</span>}
    {notice && <span className="w-full text-muted" role="status">{notice}
      {waiting && <Button size="sm" variant="ghost" onPress={onRefresh}>刷新核对</Button>}</span>}
    <AlertDialog.Backdrop isOpen={open} onOpenChange={setOpen}><AlertDialog.Container><AlertDialog.Dialog>
      <AlertDialog.Header><AlertDialog.Heading>对方愿意继续这次交流吗？</AlertDialog.Heading></AlertDialog.Header>
      <AlertDialog.Body>
        <p className="wrap-anywhere">{attempt.arena} · #{attempt.trigger_seq} · {dateTime(attempt.observed_at)} · {attempt.sender}</p>
        <p className="wrap-anywhere text-xs text-muted">{attempt.action} · 已交付 {attempt.delivered_segments} 段 · 任务 {attempt.task_id.slice(-8)}</p>
        <p>只记录对方明确表达的意愿，不确认任务完成或授予权限。</p>
        <RadioGroup className="gap-2 py-2" aria-label="本次交流意愿" value={choice === null ? "withdraw" : choice ?? null}
          onChange={value => setChoice(value === "welcome" || value === "decline" ? value : null)}>
          {([["welcome", "愿意继续本次交流"], ["decline", "不愿继续本次交流"], ["withdraw", "撤回本次反馈，恢复为未知"]] as const)
            .filter(([key]) => key !== "withdraw" || reading?.reception)
            .map(([key, title]) => <FeedbackRadio key={key} value={key}><FeedbackRadio.Content>
              <FeedbackRadio.Control><FeedbackRadio.Indicator /></FeedbackRadio.Control><Label>{title}</Label>
            </FeedbackRadio.Content></FeedbackRadio>)}
        </RadioGroup>
        {choice === "decline" && <TextField value={until} onChange={setUntil} isInvalid={expired}>
          <Label>暂缓主动联系至（可选，本地时间）</Label><Input type="datetime-local" />
          <Description>{expired ? "请选择未来时间。" : "仅影响本场域对该对象的主动联系，保留来信响应和到期提醒。"}</Description>
        </TextField>}
        {stale && <p role="alert">记录已变化，请关闭后重新核对。</p>}
      </AlertDialog.Body>
      <AlertDialog.Footer><Button slot="close" variant="secondary">取消</Button>
        <Button isDisabled={choice === undefined || waiting || stale || expired} onPress={submit}>{choice === null ? "确认撤回" : "确认记录"}</Button>
      </AlertDialog.Footer>
    </AlertDialog.Dialog></AlertDialog.Container></AlertDialog.Backdrop>
  </section>;
}

export function Arenas({ principal, token, events, onRefresh, onAuthorize }: {
  principal?: Principal; token: string; events: Stream; onRefresh: () => void; onAuthorize: () => void;
}) {
  const [selected, setSelected] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [images, setImages] = useState<Record<string, File[]>>({});
  const [details, setDetails] = useState(false);
  const [confirmation, setConfirmation] = useState<Operation>();
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const [identities, setIdentities] = useState<Record<string, PerceptIdentity>>({});
  const [senderAnchors, setSenderAnchors] = useState<Record<string, string>>({});
  const [sent, setSent] = useState<Record<string, number>>({});
  const authorized = Boolean(principal);
  const snapshots = principal?.contexts;
  const available: Arena[] = authorized ? [...(snapshots ?? [])] : [publicArena];
  for (const key of Object.keys(principal?.action_space ?? {})) {
    if (authorized && !available.some((entry) => entry.arena_key === key)) available.push({ arena_key: key, clearance: undefined });
  }
  const context = available.find((row) => row.arena_key === selected) ?? available[0];
  const arena = context?.arena_key;
  const identity = identities[arena] ?? (authorized ? "PrincipalVerified" : "TrustedPeer");
  const anchorKey = JSON.stringify([arena, identity]);
  const senderAnchor = senderAnchors[anchorKey] ?? "";
  const anchorTooLong = Array.from(senderAnchor.trim()).length > 256;
  const now = Date.now();
  const reportable = (principal?.runtime.dynamics_prior?.motivation ? principal.mind.interactions?.attempts ?? [] : [])
    .filter(item => item.arena === arena && canReport(item, now)).sort((a, b) => b.observed_at - a.observed_at || b.trigger_seq - a.trigger_seq);
  const attempt = reportable[0];
  const tasks = principal?.running_tasks.filter((task) => task.arena_key === arena) ?? [];
  const actions = arena ? principal?.action_space?.[arena] ?? [] : [];
  const text = (arena && drafts[arena]) || "";
  const instance = principal?.runtime.display_name?.trim() || principal?.runtime.persona || "PCS";
  const size = encoder.encode(text).length;
  const selectedImages = images[arena] ?? [];
  const hasInput = Boolean(text.trim() || selectedImages.length);
  const disabled = busy || !arena;
  const controlsDisabled = disabled || !authorized;
  const lastSeq = sent[arena];
  const recent = events.entries.filter(item => item.data.arena_key === arena);
  const waves = new Set(recent.filter(item => lastSeq !== undefined && item.kind === "ConsciousWaveBroadcast" &&
    item.data.trigger_seq === lastSeq).map(item => item.data.wave_id).filter(Boolean));
  const newest = recent.find(({ kind, data }) => (kind === "OutcomeVerified" || kind === "TaskStateChanged" || kind === "AttentionAssessed")
    && (lastSeq === undefined || (data.trigger_seq ?? data.arena_seq) === lastSeq || waves.has(data.wave_id)));
  const gated = newest?.kind === "AttentionAssessed" && (newest.data.gear === "Gear0" || newest.data.gear === 0);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setFeedback(undefined);
    try {
      setFeedback({ ok: true, text: await action() });
      onRefresh();
    } catch (error) {
      setFeedback({ ok: false, text: error instanceof Error ? error.message : "操作失败" });
    } finally { setBusy(false); }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !arena || !hasInput || size > maxBytes || anchorTooLong) return;
    void run(async () => {
      const attachments = await Promise.all(selectedImages.map(encodeImage));
      const response = await api("/control/percept", {
        body: { arena_key: arena, content: text, as_integrity: identity,
          ...(attachments.length ? { attachments } : {}),
          ...(authorized && identity !== "PrincipalVerified" && senderAnchor.trim() ? { sender_anchor: senderAnchor.trim() } : {}) },
        token, expected: 202, schema: perceptReceipt,
      });
      setSent(current => ({ ...current, [arena]: response.arena_seq }));
      following.current = true;
      setImages(current => ({ ...current, [arena]: [] }));
      setDrafts(current => ({ ...current, [arena]: "" }));
      return "PCS 已接收感知，场域序号 " + response.arena_seq + "。";
    });
  }

  function confirm({ kind, task }: Operation) {
    if (controlsDisabled) return;
    void run(async () => {
      if (kind === "cancel") {
        await api("/control/tasks/" + encodeURIComponent(task.task_id) + "/cancel", { body: {}, token, expected: 204 });
        return "PCS 已接受任务取消。";
      }
      if (!task.track_id) throw new Error("当前任务没有通道标识");
      await api("/control/interrupt", { body: { arena_key: task.arena_key, track_id: task.track_id }, token, expected: 204 });
      return "PCS 已接受通道中断请求。";
    });
  }

  const thread = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const turns = context?.recent_turns;
  const lastTurn = turns?.at(-1);
  const speech = arena ? events.speechByArena.get(arena) : undefined;
  const archiving = arena ? events.archivingByArena.get(arena) : undefined;
  const liveSpeech = [...(speech ?? []), ...(archiving ?? [])]
    .filter((task) => !hasArchivedSpeech(turns, task.arenaSeq)).sort((a, b) => a.arenaSeq - b.arenaSeq);
  const reconcileSpeech = events.reconcileSpeech;
  useLayoutEffect(() => { if (snapshots) reconcileSpeech(snapshots); }, [snapshots, reconcileSpeech]);
  useLayoutEffect(() => { following.current = true; }, [arena]);
  useLayoutEffect(() => {
    if (thread.current && following.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [arena, lastTurn?.arena_seq, lastTurn?.content, speech, archiving, text, selectedImages.length, identity, feedback]);

  return <>
    <Surface variant="transparent" className="conversation">
      <header className="conversation-header">
        <h1 className="sr-only">对话与场域</h1>
        <div className="conversation-controls">
          {authorized ? <Select aria-label="活跃场域" value={arena ?? null} isDisabled={busy || !available.length} placeholder="暂无场域"
            onChange={key => { if (key !== null) { setSelected(String(key)); setFeedback(undefined); } }}>
            <Select.Trigger><Select.Value>{({ selectedText }) => selectedText}</Select.Value><Select.Indicator /></Select.Trigger>
            <Select.Popover className="min-w-52 max-w-xs"><ListBox>{available.map(item => <ListBox.Item id={item.arena_key} key={item.arena_key} textValue={item.arena_key}>
              <Label>{item.arena_key}</Label><Description>{clearanceName(item.clearance)}</Description><ListBox.ItemIndicator />
            </ListBox.Item>)}</ListBox></Select.Popover>
          </Select> : <span className="text-lg font-semibold">public</span>}
        </div>
        <div className="composer-identities">
          <Select aria-label="测试发言身份" value={identity} isDisabled={disabled} disabledKeys={authorized ? [] : ["PrincipalVerified"]}
            onChange={(key) => { const next = perceptIdentities.find((item) => item === key); if (next) setIdentities(current => ({ ...current, [arena]: next })); }}>
            <Select.Trigger><UserRound aria-hidden="true" /><Select.Value>{({ selectedText }) => selectedText}</Select.Value><Select.Indicator /></Select.Trigger>
            <Select.Popover className="min-w-52"><ListBox>{perceptIdentities.map((key) => <ListBox.Item id={key} key={key} textValue={identityNames[key]}>
              <Label>{identityNames[key]}</Label><Description>{key}</Description><ListBox.ItemIndicator />
            </ListBox.Item>)}</ListBox></Select.Popover>
          </Select>
        </div>
        {authorized && <Button variant="ghost" aria-label="场域详情" onPress={() => setDetails(true)}><PanelRightOpen /><span>场域详情</span></Button>}
      </header>
      {tasks.some(task => task.activity) && <div className="flex min-w-0 items-center gap-2 bg-accent-soft px-4 py-1 text-xs text-accent-soft-foreground sm:px-6">
        <Activity size={14} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{tasks.flatMap(task => task.activity ?
          [task.action_id + " · " + ({ running: "执行中", blocked: "受阻", yielding: "收尾中" })[task.activity.phase]
            + (task.activity.pending ? " · 等待交接" : "")] : []).join("　")}</span>
        <Button size="sm" variant="ghost" onPress={() => setDetails(true)}>查看任务</Button>
      </div>}
      <ScrollShadow ref={thread} className="message-viewport" aria-label="会话消息" tabIndex={0}
        onScroll={event => { const el = event.currentTarget; following.current = el.scrollHeight - el.clientHeight - el.scrollTop < 48; }}>
        <div className="conversation-log">
          {turns?.length || liveSpeech.length ? <ol className="turn-list" aria-label="最近对话">
            {turns?.map((turn, index) => turn.internal ? <InternalTurn key={turn.arena_seq + "-internal-" + index} turn={turn} /> :
              <TurnBubble key={turn.arena_seq + "-" + turn.role + "-" + index} turn={turn} instance={instance} />)}
            {liveSpeech.map((task) => <StreamingBubble key={task.taskId} speech={task} instance={instance} />)}
          </ol> : <div className="chat-welcome"><span className="chat-mark"><AudioLines /></span>
            <h2>{!authorized ? "连接到 PCS，开始对话" : arena ? "开始一段对话" : "等待场域就绪"}</h2>
            <p>{!authorized ? "若实例已启用公开测试，可在下方以同伴或访客发言。授权后可切换场域并查看历史。" :
              arena ? "在下方输入第一条感知，发送到 " + arena + "。" : "PCS 返回可用场域后即可发送感知。"}</p>
            {!authorized && <Button onPress={onAuthorize}><KeyRound />设置控制令牌</Button>}</div>}
          {attempt && <InteractionFeedback key={attempt.task_id} scope={events.scope} attempt={attempt} token={token} onRefresh={onRefresh} />}
        </div>
      </ScrollShadow>
      <div className="conversation-bottom">
        {feedback && <Alert status={feedback.ok ? "accent" : "danger"} role={feedback.ok ? "status" : "alert"}><Alert.Indicator>
          {feedback.ok ? <CheckCircle2 /> : <CircleAlert />}</Alert.Indicator><Alert.Content><Alert.Title>{feedback.text}</Alert.Title></Alert.Content></Alert>}
        {authorized && identity !== "PrincipalVerified" && <TextField className="sender-anchor" isDisabled={disabled}
          isInvalid={anchorTooLong} value={senderAnchor} onChange={value => setSenderAnchors(current => ({ ...current, [anchorKey]: value }))}>
          <Label>发言者锚点</Label><Input placeholder={identity === "TrustedPeer" ? "peer:alice" : "platform_b:visitor_1"} />
          {!senderAnchor.trim() && <Description>留空时真实实例沿用 control:principal 锚点</Description>}
          <FieldError>锚点最多 256 个字符</FieldError>
        </TextField>}
        <form className="composer" onSubmit={send}>
          <ImageAttachments compact files={selectedImages} key={arena} disabled={disabled} onChange={files => setImages(current => ({ ...current, [arena]: files }))} />
          <TextField fullWidth aria-label="感知内容" isInvalid={size > maxBytes} isDisabled={disabled} value={text}
            onChange={value => { if (arena) setDrafts(current => ({ ...current, [arena]: value })); }}>
            <TextArea className="composer-input" rows={1} placeholder={arena ? "给 " + arena + " 发消息…" : "等待可用场域"} onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                if (!event.repeat) event.currentTarget.form?.requestSubmit();
              }
            }} />
          </TextField>
          <Button type="submit" isIconOnly aria-label="发送感知" isDisabled={disabled || !hasInput || size > maxBytes || anchorTooLong}><ArrowUp /></Button>
        </form>
        <div className="composer-status">
          <span className="composer-locus">{context?.arena_seq !== undefined ? "场域序号 " + context.arena_seq + " · 已归档轮次 " + (context.turns ?? "—") : !authorized ? "公开场域 · 仅测试" : context ? "该场域尚未生成快照" : "等待可用场域"}</span>
          <div className="chat-state" role="status">{gated ? <><Activity />未触发回应（Gear 0 门控静默）</> :
            liveSpeech.some((task) => task.interrupted === undefined) || tasks.some(item => item.track_id === "speech") ? <><Radio />语言输出通道运行中</> :
            newest && <><Activity />{newest.data.interrupted === true ? "已中断" : newest.kind === "AttentionAssessed" ? (newest.data.passed === false ? "未通过注意门控" : newest.data.passed === true ? "注意门控已通过" : "已完成注意判别") :
              newest.kind === "OutcomeVerified" ? (newest.data.succeeded === false ? "核验未成功" : "已核验") : taskPhaseName(newest.data.phase ?? newest.data.state ?? newest.data.outcome)}</>}</div>
          <Description>{size ? size.toLocaleString("zh-CN") + " / 16,384 字节" : "Shift + Enter 换行"}</Description>
        </div>
      </div>
    </Surface>
    <Drawer.Backdrop isOpen={details} onOpenChange={setDetails}><Drawer.Content placement="right"><Drawer.Dialog>
      <Drawer.CloseTrigger /><Drawer.Header><Drawer.Heading>场域详情</Drawer.Heading>
        <p className="text-sm text-muted">{arena} · {clearanceName(context?.clearance)}</p></Drawer.Header>
      <Drawer.Body className="parameter-sections">
        <section className="parameter-section"><header><h3>运行中任务</h3><Chip size="sm" variant="soft"><Chip.Label>{tasks.length} 项</Chip.Label></Chip></header>
          <div className="stack">
            {tasks.map((task) => <article className="task-card" key={task.task_id}>
              <div><strong>{task.action_id}</strong>{task.track_id && <code>{task.track_id}</code>}</div>
              {task.activity && <div className="grid gap-1">
                <small>触发 #{task.activity.trigger_seq} · {({running:"执行中",blocked:"受阻",yielding:"收尾中"})[task.activity.phase]} · 版本 {task.activity.revision}{task.activity.pending ? " · 等待交接" : ""}</small>
                <p className="text-sm wrap-anywhere">{task.activity.instruction}</p>
                <small>已提交至 {task.activity.committed} · 进度不能证明对方已接收</small>
              </div>}
              <code className="wrap-anywhere">{task.task_id}</code>
              <LabelChips label={task.label} />
              {task.started_mono_ms !== undefined && <small>开始于 +{task.started_mono_ms} ms</small>}
              <div className="wrap-actions">
                <Button variant="secondary" size="sm" isDisabled={controlsDisabled}
                  onPress={() => setConfirmation({ kind: "cancel", task })}>取消任务</Button>
                {task.track_id && <Button variant="ghost" size="sm" isDisabled={controlsDisabled}
                  onPress={() => setConfirmation({ kind: "interrupt", task })}><Square data-icon="inline-start" />中断通道</Button>}

              </div>
            </article>)}
            {!tasks.length && <p className="empty-copy">当前没有运行中的任务。</p>}
          </div>
        </section>
        {reportable.length > 1 && <section className="parameter-section"><header><h3>更早的互动</h3><small>近 30 天</small></header>
          {details && reportable.slice(1).map(item => <div className="grid gap-1 border-b border-separator pb-2" key={item.task_id}>
            <small className="text-muted">{dateTime(item.observed_at)} · {item.action} · 已交付 {item.delivered_segments} 段</small>
            <InteractionFeedback history scope={events.scope} token={token} onRefresh={onRefresh} attempt={item} /></div>)}
        </section>}
        <section className="parameter-section"><header><h3>神经调制</h3><span className="small-note">全局</span></header>
          <Modulators principal={principal} /></section>
        {actions.length > 0 && <section className="parameter-section"><header><h3>可用动作</h3></header>
          <dl className="grid gap-3 text-sm">{actions.map(action => <div className="min-w-0 wrap-anywhere" key={action.action_id}>
            <dt className="font-semibold">{action.action_id}</dt>
            {action.description && <dd>{action.description}</dd>}
            <dd className="text-xs text-muted">{action.track_id ? "通道 " + action.track_id : "无独占通道"}
              {action.min_integrity != null && " · 最低身份 " + (identityNames[action.min_integrity as PerceptIdentity] ?? action.min_integrity)}</dd>
          </div>)}</dl></section>}
      </Drawer.Body></Drawer.Dialog></Drawer.Content></Drawer.Backdrop>
    <AlertDialog.Backdrop isOpen={Boolean(confirmation)} onOpenChange={(open) => { if (!open) setConfirmation(undefined); }}>
      <AlertDialog.Container><AlertDialog.Dialog><AlertDialog.Header>
        <AlertDialog.Heading>{confirmation?.kind === "cancel" ? "取消此任务？" : "中断此输出通道？"}</AlertDialog.Heading>
        <AlertDialog.Body>{confirmation?.kind === "cancel" ? "取消任务 " + confirmation.task.task_id + "。已交付的结果会保留。" :
          confirmation ? "向 " + confirmation.task.arena_key + " / " + confirmation.task.track_id + " 发送中断信号。这会影响该通道当前正在输出的任务，即使通道已交接。"  : ""}</AlertDialog.Body>
      </AlertDialog.Header><AlertDialog.Footer><Button slot="close" variant="secondary">返回</Button>
        <Button slot="close" variant="danger" isDisabled={controlsDisabled} onPress={() => { if (confirmation) { setDetails(false); confirm(confirmation); } }}>确认执行</Button>
      </AlertDialog.Footer></AlertDialog.Dialog></AlertDialog.Container>
    </AlertDialog.Backdrop>
  </>;
}

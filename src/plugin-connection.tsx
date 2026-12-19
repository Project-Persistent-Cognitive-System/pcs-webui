import { Button, Chip, toast } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogOut, RefreshCw, ScanLine } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { api, ApiError } from "./contracts";
import { FieldSwitch } from "./field-switch";
import { Picker } from "./picker";

const identifier = z.string().min(1).max(256);
const permission = z.object({id:identifier, label:identifier, kind:z.enum(["direct","group"]),
  receive:z.boolean(), reply:z.boolean(), answer:z.boolean(), dial:z.boolean()});
const statusSchema = z.object({
  generation:identifier, state:identifier, features:z.array(identifier).default([]), account:identifier.nullish(),
  reason:z.string().max(512).nullish(), revision:z.number().int().nonnegative(),
  peers:z.array(permission).refine(rows => new Set(rows.map(p => p.id)).size === rows.length),
  voices:z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,23}$/)), voice:identifier.nullable(),
});
const interactionSchema = z.object({
  generation:identifier, session:z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  state:z.enum(["waiting","scanned","expired","online","offline","error","cancelled"]),
  qr_png:z.string().max(60000).nullish(), expires_ms:z.number().int().nonnegative().nullish(),
  expires_in_ms:z.number().int().min(0).max(900000).nullish(),
  reason:z.string().max(512).nullish(),
});
type Status = z.infer<typeof statusSchema>;
type Interaction = z.infer<typeof interactionSchema>;
type Session = Pick<Interaction,"state"|"reason"|"qr_png"> & {deadline:number};
type Connection = {instance:string; generation:string; token:string; onRefresh:()=>void};
const labels = {waiting:"请使用手机扫码",scanned:"已扫码，请在手机上确认",online:"已连接",offline:"未连接",
  expired:"二维码已过期",cancelled:"已取消",error:"连接异常"};
const rights = {receive:"收信",reply:"回信",answer:"接听",dial:"主动拨号"};
type Right = keyof typeof rights;
const rightKeys = Object.keys(rights) as Right[];
type AccessRequest = Pick<Status,"generation"|"revision"|"voice"> & {
  peers: Array<Pick<Status["peers"][number],"id"|Right>>;
};
type AccessDraft = {read:number; voice?:string|null; edits?:Map<string,Partial<Record<Right,boolean>>>};
class GrantMismatch extends Error {}

function matchesGrants(sent:AccessRequest, next:Status) {
  if (sent.voice !== next.voice || sent.peers.length !== next.peers.length) return false;
  // The status schema rejects duplicate IDs. Display names and directory order can change.
  const returned = new Map(next.peers.map(peer => [peer.id,peer]));
  return sent.peers.every(peer => {
    const actual = returned.get(peer.id);
    return actual && rightKeys.every(right => actual[right] === peer[right]);
  });
}

// Never put the gateway's response body, provider error, or contact identifiers in an alert.
function accessError(error:unknown) {
  if (error instanceof GrantMismatch) return "授权回执与提交内容不一致，请刷新状态核对实际权限。（HTTP 200）";
  if (error instanceof ApiError) {
    const messages:Record<number,string> = {
      401:"控制台授权已失效，请重新登录。",
      403:"当前身份无权修改通信权限，请核对控制台授权。",
      413:"授权请求过大，请核对联系人目录规模。",
      422:"授权设置未通过校验，请刷新状态并核对联系人和语音设置。",
      502:"网关未收到有效响应，请检查连接并刷新状态核对结果。",
      503:"通信服务暂不可用，请检查实例并刷新状态核对结果。",
      408:"请求超时，请刷新状态核对授权结果。",
      504:"网关等待响应超时，请刷新状态核对授权结果。",
    };
    const message = error.status >= 200 && error.status < 300 ? "授权回执异常，请刷新状态核对结果。" :
      messages[error.status] ?? "未能确认授权结果，请刷新状态后核对。";
    return message + "（HTTP " + error.status + "）";
  }
  if (error instanceof DOMException && error.name === "TimeoutError") return "请求超时，请刷新状态核对授权结果。";
  if (error instanceof TypeError || error instanceof DOMException) return "通信请求中断，请检查连接并刷新状态核对授权结果。";
  return "授权回执格式、实例或版本异常，请刷新状态核对结果。";
}

export function PluginConnection({instance,generation,token,onRefresh}:Connection) {
  const client = useQueryClient();
  const [read,setRead] = useState(0);
  const [saving,setSaving] = useState(false);
  const path = "/plugins/instances/" + instance;
  const key = ["pcs","plugins","status",instance,generation];
  const query = useQuery({queryKey:key, retry:false, gcTime:0, refetchOnWindowFocus:false,
    queryFn:async ({signal}) => {
      try {
        const status = await api(path+"/status",{token,signal,schema:statusSchema});
        return status.features.length ? status : null;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  });
  const status = query.data;
  if (query.isError || (status && status.generation !== generation)) return <div className="wrap-actions">
    <p role="alert" className="small-note">连接状态已变化或不可用，请刷新实例目录。</p>
    <Button size="sm" variant="secondary" onPress={onRefresh}>重新检查</Button>
  </div>;
  if (!status) return null;
  const online = status.state === "online";
  async function refreshStatus() {
    const result = await query.refetch();
    if (result.isSuccess) setRead(previous => previous+1);
  }
  return <section aria-label="账号与通信" className="plugin-group grid min-w-0 gap-4">
    <div className="plugin-overview">
      <div className="wrap-actions"><strong>账号连接</strong>
        <Chip color={online ? "success" : "default"} variant="soft">{Object.hasOwn(labels,status.state)
          ? labels[status.state as keyof typeof labels] : status.state}</Chip>
        {status.account && <span className="text-sm">{status.account}</span>}
      </div>
      <Button size="sm" variant="ghost" isDisabled={saving} isPending={query.isFetching} onPress={() => void refreshStatus()}>
        <RefreshCw />刷新状态
      </Button>
    </div>
    {status.reason && <p className="small-note">{status.reason}</p>}
    {status.features.includes("login") && <Login key={status.state} online={online} token={token} generation={generation}
      path={path+"/interactions"} refresh={() => void query.refetch()} />}
    {(status.features.includes("access") || status.features.includes("voice")) &&
      (online || status.peers.length > 0 || !status.features.includes("login")) &&
      <Access key={JSON.stringify([status.account,status.revision])} status={status} read={read}
        saving={saving} refreshing={query.isFetching} save={async body => {
        setSaving(true);
        try {
          const next = await api(path+"/access",{method:"PUT",token,body,schema:statusSchema,expected:200});
          if (next.generation !== generation || next.revision <= status.revision) throw new Error();
          if (!matchesGrants(body,next)) throw new GrantMismatch();
          client.setQueryData(key,next);
          toast.success("通信权限已更新");
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 409)) throw error;
          toast.warning("权限或实例已变更，正在重新读取，请核对后再编辑。（HTTP 409）");
          onRefresh();
        } finally { setSaving(false); }
      }} />}
  </section>;
}

// Use the host's remaining lifetime from the *start* of the request. A forwarded
// browser can have a different wall clock. A poll can shorten, never renew, a code.
function loginView(previous:Session|undefined, next:Interaction, started:number):Session {
  const now = performance.now();
  const until = next.expires_in_ms != null ? started + next.expires_in_ms :
    next.expires_ms != null ? now + (next.expires_ms - Date.now()) : undefined;
  const deadline = Math.min(previous?.deadline ?? started + 900000, until ?? Infinity);
  if (next.state === "expired" || deadline <= now) return {state:"expired",deadline};
  // A delayed waiting event must not restore pixels once the phone has scanned.
  if (previous?.state === "scanned" && next.state === "waiting") return {...previous,deadline};
  if (next.state !== "waiting") return {state:next.state,reason:next.reason,deadline};
  if (next.qr_png && until === undefined && !previous?.qr_png) throw new Error();
  return {state:"waiting",reason:next.reason,deadline,qr_png:next.qr_png ?? previous?.qr_png};
}

function Login({online,path,token,generation,refresh}:{
  online:boolean; path:string; token:string; generation:string; refresh:()=>void;
}) {
  const [session,setSession] = useState<Session>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [confirm,setConfirm] = useState(false);
  // Ownership also covers a POST that returns after leaving this workspace.
  const owner = useRef<{session?:string; epoch:number}>({epoch:0});
  function release(id:string) {
    void api(path+"/"+id,{token,method:"DELETE",body:{}}).catch(() => {});
  }
  useLayoutEffect(() => {
    const active = owner.current = {epoch:0} as typeof owner.current;
    setSession(undefined); setMessage(""); setBusy(false); setConfirm(false);
    const cleanup = () => {
      active.epoch++;
      if (active.session) release(active.session);
      active.session = undefined;
      setSession(undefined); setBusy(false); setConfirm(false);
    };
    window.addEventListener("pagehide",cleanup);
    return () => { window.removeEventListener("pagehide",cleanup); cleanup(); };
  },[path,token,generation]);

  async function exchange(action:"login"|"logout"|"refresh"|"cancel"|"poll") {
    const active = owner.current;
    const epoch = ++active.epoch;
    const id = active.session;
    const start = action === "login" || action === "logout";
    const polling = action === "poll";
    const suffix = start ? "" : "/" + id + (polling ? "" : "/respond");
    if (!polling) {
      setBusy(true); setConfirm(false); setMessage("");
      if (id) setSession(old => old && {state:old.state,deadline:old.deadline});
    }
    const started = performance.now();
    try {
      const next = await api(path+suffix,{token,schema:interactionSchema,
        body:start ? {generation,kind:action} : polling ? undefined : {generation,action}});
      if (active.epoch !== epoch) {
        if (start && next.generation === generation) release(next.session);
        return;
      }
      if (next.generation !== generation || (!start && next.session !== id)) throw new Error();
      if (["waiting","scanned","expired"].includes(next.state)) {
        active.session = next.session;
        setSession(loginView(polling ? session : undefined,next,started));
      } else {
        release(next.session);
        active.session = undefined;
        setSession(undefined);
        setMessage(next.reason || (next.state === "error" ? labels.error : ""));
        refresh();
      }
    } catch {
      if (active.epoch !== epoch) return;
      if (active.session) release(active.session);
      active.session = undefined;
      setSession(undefined);
      setMessage("交互已中断，请核对连接状态后重试。");
      refresh();
    } finally { if (active.epoch === epoch) setBusy(false); }
  }
  useEffect(() => {
    if (busy || !session || session.state === "expired") return;
    const poll = window.setTimeout(() => void exchange("poll"),1000);
    // A slow poll must not extend the lifetime of the pixels.
    const expiry = window.setTimeout(() => {
      owner.current.epoch++;
      setSession({state:"expired",deadline:session.deadline});
    },Math.max(0, session.deadline - performance.now()));
    return () => { clearTimeout(poll); clearTimeout(expiry); };
  },[busy,session]);

  return <div className="grid gap-3">
    {session && <div className="wrap-actions">
      {session.qr_png && !busy && <LoginCode data={session.qr_png} />}
      <div className="grid gap-1"><strong role="status">{busy ? "正在处理…" : session.state === "waiting" && !session.qr_png
        ? "正在获取登录码…" : labels[session.state]}</strong>
        {session.reason && <p className="small-note">{session.reason}</p>}
      </div>
    </div>}
    {message && <p role="alert" className="small-note">{message}</p>}
    <div className="wrap-actions">
      {session ? <>
        <Button size="sm" isDisabled={busy} onPress={() => void exchange("refresh")}><RefreshCw />刷新二维码</Button>
        <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void exchange("cancel")}>取消登录</Button>
      </> : online ? confirm ? <>
        <span className="small-note">确认断开当前账号？</span>
        <Button size="sm" variant="danger" onPress={() => void exchange("logout")}>确认退出</Button>
        <Button size="sm" variant="ghost" onPress={() => setConfirm(false)}>取消</Button>
      </> : <Button size="sm" variant="secondary" isPending={busy} onPress={() => setConfirm(true)}><LogOut />退出账号</Button>
        : <Button size="sm" isPending={busy} onPress={() => void exchange("login")}><ScanLine />扫码登录</Button>}
    </div>
  </div>;
}

// Decode locally without granting data: or blob: sources to the page. Limit dimensions before decoding.
function LoginCode({data}:{data:string}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [invalid,setInvalid] = useState(false);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    let current = true;
    async function draw() {
      const bytes = Uint8Array.from(atob(data),c => c.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      const width = view.getUint32(16);
      if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
          view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452 ||
          !width || width > 2048 || view.getUint32(20) !== width) throw new Error();
      const bitmap = await createImageBitmap(new Blob([bytes],{type:"image/png"}));
      if (current) {
        canvas.width = canvas.height = width;
        canvas.getContext("2d")!.drawImage(bitmap,0,0);
      }
      bitmap.close();
    }
    setInvalid(false);
    void draw().catch(() => { if (current) setInvalid(true); });
    return () => { current = false; canvas.width = 0; };
  },[data]);
  return <>
    <canvas ref={ref} role="img" aria-label="账号登录二维码" hidden={invalid} className="size-48 max-w-full" />
    {invalid && <p role="alert">无法显示登录码，请刷新二维码。</p>}
  </>;
}

function Access({status,read,saving,refreshing,save}:{
  status:Status; read:number; saving:boolean; refreshing:boolean; save:(body:AccessRequest)=>Promise<void>;
}) {
  const [draft,setDraft] = useState<AccessDraft>();
  const [error,setError] = useState<{read:number; message:string; needsRefresh:boolean}>();
  const failure = error?.read === read ? error : undefined;
  const busy = saving || refreshing;
  const canCall = status.features.includes("voice");
  const editedVoice = draft?.voice === undefined ? status.voice : draft.voice;
  const edited = status.peers.map(row => ({...row,...draft?.edits?.get(row.id)}));
  const dirty = editedVoice !== status.voice || edited.some((row,i) =>
    rightKeys.some(right => row[right] !== status.peers[i][right]));
  // A manual read displays only the host response. Keep same-revision edits separate until resumed.
  const parked = dirty && draft?.read !== read;
  const rows = parked ? status.peers : edited;
  const voice = parked ? status.voice : editedVoice;
  const peers = rows.map(({id,kind,receive,reply,answer,dial}) => {
    const calls = canCall && kind === "direct";
    return {id,receive,reply,answer:calls && answer,dial:calls && dial};
  });
  const summary = rightKeys.filter(right => canCall || right === "receive" || right === "reply")
    .map(right => rights[right]+" "+peers.filter(row => row[right]).length).join(" · ");
  function edit(id:string,right:Right,value:boolean) {
    setDraft(previous => {
      const edits = new Map(previous?.edits);
      edits.set(id,{...edits.get(id),[right]:value});
      return {...previous,read,edits};
    });
  }
  async function submit() {
    setError(undefined);
    try { await save({generation:status.generation,revision:status.revision,voice:canCall ? voice : null,peers}); }
    catch (error) { setError({read,message:accessError(error),needsRefresh:error instanceof GrantMismatch}); }
  }
  const missing = canCall && voice !== null && !status.voices.includes(voice);
  return <div className="grid min-w-0 gap-4">
    {canCall && <div className="grid min-w-0 gap-1">
      <Picker label="实时语音插件" value={voice ?? "-"} disabled={busy || parked}
        onChange={id => setDraft(previous => ({...previous,read,voice:id === "-" ? null : id}))}
        options={[["-","不使用语音"],...status.voices.map(id => [id,id] as const)]} />
      {missing && <p role="alert">已选语音实例不可用，请重新选择。</p>}
    </div>}
    {status.features.includes("access") && <>
      <div><strong>联系人权限</strong>
        <p className="small-note">各项独立授权。允许后，由 PCS 自主决定何时使用。</p></div>
      {rows.length === 0 && <p className="small-note">当前账号没有可授权的联系人。</p>}
      <div className="divide-y divide-separator max-h-96 overflow-y-auto">
        {rows.map(peer => <div key={peer.id} role="group" aria-label={peer.label} className="plugin-peer">
          <div className="grid gap-1"><strong>{peer.label}</strong>
            <small className="text-muted">{peer.kind === "direct" ? "私聊" : "群组"} · {peer.id}</small></div>
          {rightKeys.map(right => (!canCall || peer.kind === "group") &&
            (right === "dial" || right === "answer") ? null :
            <FieldSwitch key={right} label={rights[right]} isSelected={peer[right]} isDisabled={busy || parked}
              onChange={value => edit(peer.id,right,value)} />)}
        </div>)}
      </div>
    </>}
    {failure && <p role="alert">{failure.message}</p>}
    <div className="plugin-save">
      <span className="small-note tabular-nums" aria-live="polite">
        <strong>{parked ? "已保存状态（另有未保存草稿）" : dirty ? "未保存" : "权限版本 " + status.revision}</strong>
        {status.features.includes("access") && <span> · {summary}</span>}
      </span>
      {dirty && <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => {
        setDraft(undefined);
        if (!failure?.needsRefresh) setError(undefined);
      }}>放弃修改</Button>}
      {parked ? <Button size="sm" variant="secondary" isDisabled={busy}
        onPress={() => setDraft(previous => ({...previous,read}))}>继续编辑</Button> :
        <Button size="sm" isDisabled={!dirty || busy || missing || failure?.needsRefresh}
          isPending={saving} onPress={() => void submit()}>保存通信权限</Button>}
    </div>
  </div>;
}

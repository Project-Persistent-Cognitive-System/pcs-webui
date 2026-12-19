import { Button, Card, Description, Input, Label, TextField } from "@heroui/react";
import { ArrowLeft, Check, Clock3, QrCode } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, api, controlSessionSchema, enrollmentSchema, type AuthStatus, type Runtime } from "./contracts";

type Enrollment = { enrollment_id: string; qr: string[]; deadline: number };
const qrLifetime = 5 * 60_000;

export interface AuthPanelProps {
  status?: AuthStatus;
  sessionToken: string;
  onSession: (token: string, lifetimeSeconds?: number) => void;
  online: boolean;
  validated: boolean;
  authorized: boolean;
  runtime?: Runtime;
}

function QRCode({ rows }: { rows: string[] }) {
  const size = rows.length + 8;
  const path = rows.flatMap((row, y) => Array.from(row, (cell, x) =>
    cell === "1" ? `M${x + 4},${y + 4}h1v1h-1z` : "",
  )).join("");
  return <svg className="mx-auto block w-full max-w-52 rounded-lg" viewBox={`0 0 ${size} ${size}`}
    role="img" aria-label="PCS 验证器绑定二维码" shapeRendering="crispEdges">
    <rect width={size} height={size} fill="white" /><path d={path} fill="black" />
  </svg>;
}

function SetupSteps({ scanning }: { scanning: boolean }) {
  return <ol className="mb-4 flex items-center gap-2 text-sm font-medium" aria-label="绑定验证器">
    <li className="flex items-center gap-2 text-accent" aria-current={!scanning ? "step" : undefined}>
      <span className="grid size-6 place-items-center rounded-full bg-accent text-accent-foreground">
        {scanning ? <Check className="size-4" aria-label="已完成" /> : "1"}
      </span>本机配对
    </li>
    <li className="h-px flex-1 bg-separator" aria-hidden="true" />
    <li className={`flex items-center gap-2 ${scanning ? "text-accent" : "text-muted"}`} aria-current={scanning ? "step" : undefined}>
      <span className={`grid size-6 place-items-center rounded-full ${scanning ? "bg-accent text-accent-foreground" : "bg-default"}`}>2</span>
      扫码确认
    </li>
  </ol>;
}

function authMessage(error: unknown, pairing = false) {
  if (error instanceof ApiError) {
    if (error.status === 401) return pairing
      ? "配对码无效或已过期。请在启动窗口输入 :pair 并回车，粘贴新码。"
      : "动态码无效或已过期，请输入验证器中最新的 6 位数字。";
    if (error.status === 429) return "验证次数过多，请等一分钟再试。";
    if (error.status === 409) return "绑定状态已变化，请关闭窗口并重新打开。";
  }
  return "无法完成验证，请检查 PCS 连接。";
}

export function TotpPanel({ bound, authenticated, sessionToken, onSession }: {
  bound: boolean;
  authenticated: boolean;
  sessionToken: string;
  onSession: AuthPanelProps["onSession"];
}) {
  const field = useId();
  const [code, setCode] = useState("");
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const pairing = !bound && !enrollment;
  const valid = pairing ? /^[A-Za-z0-9_-]{43}$/.test(code) : /^[0-9]{6}$/.test(code);

  useEffect(() => () => request.current?.abort(), []);

  function reset(message = "") {
    setEnrollment(null);
    setCode("");
    setError(message);
  }

  // The host owns the deadline. Start our display at request time to avoid
  // extending it when the response is delayed or the tab has been asleep.
  useEffect(() => {
    if (!enrollment) return;
    if (bound) {
      reset();
      return;
    }
    function tick() {
      const remaining = Math.ceil((deadline - Date.now()) / 1000);
      if (remaining <= 0) reset("二维码已过期。请在启动窗口输入 :pair 获取新码，重新扫码。");
      else setSeconds(remaining);
    }
    const { deadline } = enrollment;
    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [enrollment, bound]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || !valid) return;
    if (enrollment && Date.now() >= enrollment.deadline) {
      reset("二维码已过期，请重新配对。");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError("");
    setCode("");
    try {
      if (pairing) {
        const deadline = Date.now() + qrLifetime;
        const receipt = await api("/auth/pair/begin", { body: { pairing_code: code }, schema: enrollmentSchema, signal });
        if (signal.aborted) return;
        if (Date.now() >= deadline) return reset("二维码已过期，请重新配对。");
        setSeconds(Math.ceil((deadline - Date.now()) / 1000));
        setEnrollment({ ...receipt, deadline });
      } else {
        const body = enrollment ? { enrollment_id: enrollment.enrollment_id, code } : { code };
        const session = await api(enrollment ? "/auth/pair/confirm" : "/auth/login", { body, schema: controlSessionSchema, signal });
        if (signal.aborted) return;
        reset();
        onSession(session.token, session.expires_in);
      }
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 409) reset(authMessage(failure));
      else setError(authMessage(failure, pairing));
    } finally {
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  async function logout() {
    if (busy) return;
    setBusy(true);
    try {
      await api("/auth/logout", { token: sessionToken, body: {}, expected: 204 });
      onSession("");
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSession("");
      else setError(authMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function edit(value: string) {
    // Never truncate a pasted credential into a different, apparently valid one.
    const next = pairing ? value.trim() : value.replace(/\s/g, "");
    setCode(next.length <= 96 ? next : "");
    setError(next.length > 96 ? "请只粘贴配对码或动态码。" : "");
  }

  const form = <form onSubmit={submit} className="space-y-3">
    <TextField key={pairing ? "pair" : "code"} autoFocus={!bound} isReadOnly={busy}>
      <Label htmlFor={field}>{pairing ? "本机配对码" : "6 位动态码"}</Label>
      <Input id={field} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false}
        inputMode={pairing ? "text" : "numeric"} className="w-full min-w-0"
        placeholder={pairing ? "粘贴一次性配对码" : "输入验证器中的 6 位数字"}
        value={code} onChange={event => edit(event.target.value)} />
      {pairing && <Description>{code && !valid ? "请完整复制 43 位配对码，不含提示文字。" : "配对码有效期为 5 分钟，只能使用一次。"}</Description>}
    </TextField>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <div className="wrap-actions">
      {enrollment && <Button type="button" variant="ghost" isDisabled={busy} onPress={() => reset()}>
        <ArrowLeft aria-hidden="true" />重新配对
      </Button>}
      <Button className="grow" type="submit" isDisabled={!valid || busy} isPending={busy}>
        {pairing && <QrCode aria-hidden="true" />}{pairing ? "显示二维码" : bound ? "登录" : "确认绑定"}
      </Button>
    </div>
  </form>;

  if (!bound && !authenticated) return <div className="min-w-0 pb-2">
    <SetupSteps scanning={Boolean(enrollment)} />
    {enrollment ? <div className="mb-3 space-y-2">
      <p className="text-sm leading-relaxed">用手机验证器添加账号并扫码。请勿分享二维码。</p>
      <QRCode rows={enrollment.qr} />
      <p role="timer" className="flex items-center justify-center gap-1 text-xs text-muted">
        <Clock3 className="size-3.5" aria-hidden="true" />二维码剩余 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </p>
    </div> : <div className="mb-4 space-y-2 text-sm leading-relaxed">
      <p>准备好手机验证器，粘贴 PCS 启动窗口显示的配对码。</p>
      <details className="text-muted">
        <summary className="cursor-pointer font-medium text-accent">找不到配对码或已过期？</summary>
        <p className="mt-2">在启动窗口输入 <code>:pair</code> 并回车。新码会取代旧码。</p>
        <p className="mt-1">手动启动时，在 PCS 所在机器执行</p>
        <code className="block wrap-anywhere">pcs-app auth pair --config &lt;实例配置目录&gt;</code>
      </details>
    </div>}
    {form}
  </div>;

  return <Card>
    <Card.Header><Card.Title>{authenticated ? "委托人会话" : "动态码登录"}</Card.Title></Card.Header>
    <Card.Content>
      {authenticated ? <>
        <p>此页面已获得 PCS 控制权限。</p>
        {error && <p role="alert" className="mt-3 text-danger">{error}</p>}
      </> : form}
    </Card.Content>
    {authenticated && <Card.Footer><Button variant="outline" isDisabled={busy} onPress={() => void logout()}>退出会话</Button></Card.Footer>}
  </Card>;
}

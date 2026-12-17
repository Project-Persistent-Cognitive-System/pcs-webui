import { Button, Card, Description, Input, Label, TextField } from "@heroui/react";
import { useId, useState, type FormEvent } from "react";
import { ApiError, api, controlSessionSchema, enrollmentSchema, type AuthStatus, type Runtime } from "./contracts";

type Enrollment = { enrollment_id: string; qr: string[] };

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
  return <svg className="mx-auto my-4 block w-full max-w-52" viewBox={`0 0 ${size} ${size}`}
    role="img" aria-label="PCS 验证器绑定二维码" shapeRendering="crispEdges">
    <rect width={size} height={size} fill="white" /><path d={path} fill="black" />
  </svg>;
}

function authMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return "验证码或配对信息无效或已过期，请核对后再试。";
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
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pairing = !bound && !enrollment;
  const valid = pairing ? /^[A-Za-z0-9_-]{43}$/.test(code.trim()) : /^[0-9]{6}$/.test(code.trim());

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setError("");
    try {
      if (pairing) {
        setEnrollment(await api("/auth/pair/begin", { body: { pairing_code: code.trim() }, schema: enrollmentSchema }));
      } else {
        const body = enrollment ? { enrollment_id: enrollment.enrollment_id, code: code.trim() } : { code: code.trim() };
        const session = await api(enrollment ? "/auth/pair/confirm" : "/auth/login", { body, schema: controlSessionSchema });
        setEnrollment(null);
        onSession(session.token, session.expires_in);
      }
      setCode("");
    } catch (failure) {
      setError(authMessage(failure));
      setCode("");
    } finally {
      setBusy(false);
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

  return <Card>
    <Card.Header><Card.Title>{authenticated ? "委托人会话" : bound ? "动态码登录" : "绑定本地验证器"}</Card.Title></Card.Header>
    <Card.Content>
      {authenticated ? <p>此页面已获得 PCS 控制权限。</p> : <>
        {pairing && <p className="mb-4">使用 Windows 测试包时，在 <code>Start.cmd</code> 启动窗口输入 <code>:pair</code> 并回车，将一次性配对码粘贴到这里。命令行启动的实例可用 <code>pcs-app auth pair --config &lt;实例&gt;</code>。</p>}
        {enrollment && <>
          <p>用验证器扫描二维码，再输入手机显示的 6 位动态码。二维码有效期为五分钟。</p>
          <QRCode rows={enrollment.qr} />
        </>}
        <form onSubmit={submit} className="space-y-3">
          <TextField>
            <Label htmlFor={field}>{pairing ? "本机配对码" : "6 位动态码"}</Label>
            <Input id={field} type="password" autoComplete="off" inputMode={pairing ? "text" : "numeric"}
              maxLength={pairing ? 43 : 6} value={code} onChange={event => setCode(event.target.value)} />
            {bound && <Description>使用验证器里当前显示的动态码。</Description>}
          </TextField>
          <Button type="submit" isDisabled={!valid || busy}>{pairing ? "显示二维码" : bound ? "登录" : "确认绑定"}</Button>
          {enrollment && <Button variant="outline" onPress={() => { setEnrollment(null); setCode(""); setError(""); }}>返回配对</Button>}
        </form>
      </>}
      {error && <p role="alert" className="mt-3 text-danger">{error}</p>}
    </Card.Content>
    {authenticated && <Card.Footer><Button variant="outline" isDisabled={busy} onPress={() => void logout()}>退出会话</Button></Card.Footer>}
  </Card>;
}

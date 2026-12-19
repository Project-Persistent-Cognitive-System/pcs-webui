import { Alert, Button, Card, Chip, Description, Input, Label, TextField } from "@heroui/react";
import { useId, useState, type FormEvent } from "react";
import { CircleAlert, KeyRound, Moon, Sun } from "lucide-react";
import type { Runtime } from "./contracts";
import { InfoTip, PageHeading, StreamBadge } from "./presentation";
import type { Stream } from "./telemetry";
import { TotpPanel, type AuthPanelProps } from "./control-auth";

export function Settings({ auth, stream, theme, onTheme, onAuthorize }: {
  auth: AuthPanelProps; stream: Stream; theme: "light" | "dark"; onTheme: () => void; onAuthorize: () => void;
}) {
  const { runtime, online, authorized } = auth;
  return <>
    <PageHeading title="系统设置" />
    <div className="two-columns">
      {auth.status?.mode === "totp" && !auth.status.bound
        ? <Card>
          <Card.Header><Card.Title>绑定本地验证器</Card.Title></Card.Header>
          <Card.Content>首次设置需要启动窗口中的一次性配对码和手机验证器。</Card.Content>
          <Card.Footer><Button onPress={onAuthorize}><KeyRound />开始绑定</Button></Card.Footer>
        </Card>
        : <AuthPanel {...auth} />}
        <Card><Card.Header className="split-header"><Card.Title>运行连接</Card.Title><InfoTip label="本地测试态说明">隔离调试实例的专用回环入口提供免鉴权控制。该实例的普通入口仍提供公开观察。</InfoTip></Card.Header>
          <Card.Content><dl className="key-values">
            <div><dt>运行模式</dt><dd>{runtime?.mode === "mock" ? "Mock 演示" : runtime?.mode === "live" ? "真实 PCS" : "等待运行时"}</dd></div>
            <div><dt>PCS 上游</dt><dd>{runtime?.upstream ? <code>{runtime.upstream}</code> : runtime?.mode === "mock" ? "进程内模拟" : "—"}</dd></div>
            <div><dt>HTTP 健康</dt><dd>{online ? "在线" : "尚未确认联机"}</dd></div>
            <div><dt>授权事件流</dt><dd><StreamBadge status={stream.status} /> · {authorized ? "管理员" : "公开"}</dd></div>
            <div><dt>会话内上游跳帧</dt><dd>{stream.skipped}</dd></div>
          </dl></Card.Content>
        </Card>
    </div>
        <Card><Card.Header className="split-header"><div><Card.Title>外观</Card.Title><Card.Description>偏好保存在当前标签页会话中（不写入本地存储），刷新页面仍会保留。</Card.Description></div>
          <Button variant="outline" onPress={onTheme}>{theme === "light" ? <Moon data-icon="inline-start" /> : <Sun data-icon="inline-start" />}
            {theme === "light" ? "切换夜间模式" : "切换浅色模式"}</Button></Card.Header></Card>

  </>;
}

export function AuthPanel(props: AuthPanelProps) {
  const { status, sessionToken, onSession, authorized, online, validated, runtime } = props;
  if (status?.mode === "totp") {
    return <TotpPanel bound={status.bound} authenticated={status.authenticated} sessionToken={sessionToken} onSession={onSession} />;
  }
  if (status?.mode === "legacy") {
    return <TokenPanel token={sessionToken} onToken={onSession} authorized={authorized} online={online} validated={validated} runtime={runtime} />;
  }
  const message = status?.mode === "local_debug" ? "当前入口已由本地调试实例授予控制权限。"
    : status?.mode === "public" ? "当前入口用于匿名观察。"
    : "等待 PCS 返回控制面状态。";
  return <Card><Card.Header><Card.Title>访问授权</Card.Title></Card.Header><Card.Content>{message}</Card.Content></Card>;
}

export function TokenPanel({ token, onToken, authorized, online, validated, runtime }: {
  token: string; onToken: (value: string) => void; authorized: boolean; online: boolean; validated: boolean; runtime?: Runtime;
}) {
  const formId = useId();
  const [candidate, setCandidate] = useState("");
  const invalid = candidate.length > 0 && !/^[\x21-\x7e]+$/.test(candidate.trim());
  const rejected = Boolean(token) && online && validated && !authorized;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalid || !candidate.trim()) return;
    onToken(candidate.trim());
    setCandidate("");
  }

  return <Card>
        <Card.Header className="split-header"><div><Card.Title>控制令牌</Card.Title></div>
          <Chip size="sm"  variant="soft">{authorized ? "已授权" : token && !validated ? "正在验证" : "公开访问"}</Chip></Card.Header>
        <Card.Content>
          <form id={formId} onSubmit={submit}><TextField data-invalid={invalid}>
            <Label htmlFor={formId + '-input'}>PCS 控制令牌</Label>
            <Input id={formId + '-input'} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false}
              aria-invalid={invalid} value={candidate} onChange={(event) => setCandidate(event.target.value)} placeholder="输入控制令牌" />
            <Description>{invalid ? "请使用可见 ASCII 字符。" : "令牌只保留在当前页面的内存中，刷新页面后清除。"}</Description>
          </TextField></form>
          {runtime?.mode === "live" && <p className="mt-3 text-sm text-muted">读取 PCS 配置指定的环境变量，或打开 SQLite 数据库同目录下自动生成的 <code>control_token</code> 文件。</p>}
          {rejected && <Alert status="danger" className="token-message"><Alert.Indicator><CircleAlert /></Alert.Indicator><Alert.Content><Alert.Title>PCS 返回公开视图</Alert.Title><Alert.Description>请确认令牌与 PCS 当前控制面配置一致。</Alert.Description></Alert.Content></Alert>}
        </Card.Content>
        <Card.Footer className="wrap-actions">
          <Button type="submit" form={formId} isDisabled={!candidate.trim() || invalid}><KeyRound data-icon="inline-start" />使用令牌</Button>
          {token && <Button variant="outline" onPress={() => { setCandidate(""); onToken(""); }}>清除令牌</Button>}
          {runtime?.mode === "mock" && <Button variant="outline" onPress={() => { setCandidate(""); onToken("pcs-demo"); }}>使用演示令牌</Button>}
        </Card.Footer>
      </Card>;
}

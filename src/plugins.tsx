import { PluginWorkspace } from "./plugin-workspace";
import { Button, Card, Chip, Label, SearchField } from "@heroui/react";
import { Blocks, KeyRound, Puzzle, Workflow } from "lucide-react";
import { useState } from "react";
import type { Principal } from "./contracts";
import { Picker } from "./picker";
import { PageHeading } from "./presentation";

// A route is minted by the host. The literal "route" can still name an ordinary instance.
const compositionId = /^ext\.route\.data\.([\da-f]{32})\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;
const extensionId = /^ext\.([a-z][a-z0-9_-]*)\.([a-z][a-z0-9_-]*)\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;
const minimum: Record<string, string> = {
  PrincipalVerified: "委托人", TrustedPeer: "可信成员", UntrustedExternal: "外部访客",
  "2": "委托人", "1": "可信成员", "0": "外部访客",
};

export function Plugins({ token, principal, unavailable, onRefresh, onAuthorize, onDraftChange }: {
  token: string; onDraftChange: (dirty: boolean) => void;
  principal?: Principal; unavailable: boolean; onRefresh: () => void; onAuthorize: () => void;
}) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("");
  const [kind, setKind] = useState("all");
  const catalog = principal?.action_space;
  const arenas = Object.keys(catalog ?? {}).sort();
  const selected = arenas.includes(scope) ? scope : "";
  const needle = query.trim().toLowerCase();
  const actions = Object.entries(catalog ?? {}).flatMap(([arena, entries]) => entries.map(action => ({
    arena, action, extension: extensionId.exec(action.action_id), route: compositionId.exec(action.action_id),
  })));
  const filtered = actions.filter(({ arena, action, extension, route }) =>
    (!selected || selected === arena) && (kind === "all" || kind === (route ? "routes" : extension ? "plugins" : "other"))
    && [arena, action.action_id, action.description, action.track_id].some(value => value?.toLowerCase().includes(needle))
  ).sort((a, b) => Number(!!b.extension) - Number(!!a.extension) || a.arena.localeCompare(b.arena) || a.action.action_id.localeCompare(b.action.action_id));
  return <>
    <PageHeading title="插件与动作" description={catalog
      ? `${arenas.length} 个场域 · ${actions.length} 项可用动作`
      : "查看当前实例向各场域开放的动作和运行任务。"} />
    <PluginWorkspace principal={principal} token={token} onRefresh={onRefresh} onDraftChange={onDraftChange}>
    {!catalog ? <div className="empty-state">
      <Puzzle />
      <p>{unavailable ? "暂时无法读取实例状态。" : principal ? "当前控制面未提供动作目录。" : "授权后可查看动作目录。"}</p>
      {!principal && !unavailable && <Button onPress={onAuthorize}><KeyRound />访问授权</Button>}
    </div> : <Card className="gap-5 p-4 sm:p-6">
      <Card.Header className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <SearchField fullWidth value={query} onChange={setQuery}>
          <Label>搜索动作</Label>
          <SearchField.Group><SearchField.SearchIcon /><SearchField.Input placeholder="插件实例、动作、通道或代次" /><SearchField.ClearButton /></SearchField.Group>
        </SearchField>
        <Picker label="动作来源" value={kind} onChange={setKind} options={[["all","全部来源"],["plugins","进程插件"],["routes","组合动作"],["other","其他动作"]]} />
        <Picker label="所在场域" value={selected ? "arena:" + selected : "all"} onChange={key => setScope(key === "all" ? "" : key.slice(6))}
          options={[["all","全部场域"], ...arenas.map(key => ["arena:" + key, key] as const)]} />
      </Card.Header>
      <Card.Content className="min-w-0">
        {!filtered.length && <div className="empty-state" role="status">
          {actions.length === 0 ? "当前没有已发布的动作。" : !actions.some(row => row.extension) && kind === "plugins" ? "当前没有进程插件向场域开放动作。" : "没有符合条件的动作。"}
          {(query || selected || kind !== "all") && <Button size="sm" variant="ghost" onPress={() => { setQuery(""); setScope(""); setKind("all"); }}>清除筛选</Button>}
        </div>}
        <ul aria-label="动作目录" className="divide-y divide-separator">
          {filtered.map(({ arena, action, extension, route }) => {
            const tasks = principal.running_tasks.filter(task => task.arena_key === arena && task.action_id === action.action_id);
            const Icon = route ? Workflow : extension ? Puzzle : Blocks;
            const identity = action.min_integrity;
            return <li key={JSON.stringify([arena, action.action_id])}
              className="grid min-w-0 items-start gap-x-5 gap-y-3 py-4 text-sm md:grid-cols-[minmax(0,1fr)_minmax(16rem,0.85fr)]">
              <div className="flex min-w-0 gap-3">
                <Icon aria-hidden="true" className="mt-1 size-5 shrink-0 text-muted" />
                <div className="grid min-w-0 gap-1.5 wrap-anywhere">
                  <div className="wrap-actions">
                    <strong>{route ? action.description || "组合动作" : extension ? extension[1] + " / " + extension[2] : action.action_id}</strong>
                    {route && <Chip size="sm" color="accent" variant="soft">组合动作</Chip>}
                    {extension && <Chip size="sm" color="accent" variant="soft">进程插件</Chip>}
                  </div>
                  {!route && action.description && <p>{action.description}</p>}
                  {route && <small className="text-muted">代次 <code>{route[2]}</code></small>}
                  {extension && <small className="text-muted">代次 <code>{extension[3]}</code></small>}
                  {tasks.map(task => <small key={task.task_id}>任务 <code>{task.task_id}</code></small>)}
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2 pl-8 wrap-anywhere md:pl-0">
                <div><dt className="text-xs text-muted">场域</dt><dd>{arena}</dd></div>
                <div><dt className="text-xs text-muted">资源通道</dt><dd>{action.track_id ?? "无独占通道"}</dd></div>
                <div><dt className="text-xs text-muted">最低身份</dt><dd>{identity == null ? "未提供" : minimum[identity] ?? identity}</dd></div>
                <div><dt className="text-xs text-muted">在途任务</dt><dd>{tasks.length}</dd></div>
              </dl>
            </li>;
          })}
        </ul>
      </Card.Content>
      <Card.Footer><p className="small-note">仅显示已授权并发布的动作。插件换代后请核对新代次。安装、授权与卸载由本机插件管理器处理。</p></Card.Footer>
    </Card>}
    </PluginWorkspace>
  </>;
}

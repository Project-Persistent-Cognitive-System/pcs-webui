import { Button, Link, Surface, Tooltip } from "@heroui/react";
import { Activity, AudioLines, ChartNoAxesColumnIncreasing, Database, MessagesSquare, PanelLeftOpen, Puzzle, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { paths } from "./routing";

const groups = [
  { title: "工作空间", items: [
    { id: "overview", name: "运行概览", icon: AudioLines },
    { id: "arenas", name: "对话与场域", icon: MessagesSquare },
    { id: "memory", name: "记忆与实体", icon: Database },
  ] },
  { title: "运行管理", items: [
    { id: "configuration", name: "在线配置与模型路由", icon: SlidersHorizontal },
    { id: "plugins", name: "插件与动作", icon: Puzzle },
    { id: "usage", name: "用量管理", icon: ChartNoAxesColumnIncreasing },
    { id: "telemetry", name: "遥测与设置", icon: Activity },
  ] },
] as const;

export const routes = groups.flatMap(({ items }) => [...items]);
export type Page = typeof routes[number]["id"];

export function WorkspaceNav({ page, dockExpanded, instance, online, onChoose }: {
  page: Page; dockExpanded?: boolean; instance?: string; online?: boolean; onChoose: () => void;
}) {
  const desktop = dockExpanded !== undefined;
  return <nav aria-label="工作区导航" id={desktop ? "desktop-workspaces" : undefined} className="workspace-nav">
    {groups.map(({ title, items }) => <section key={title} aria-label={title} className="grid gap-1">
      {!desktop && <h2 className="mb-1 px-3 text-xs font-medium text-muted">{title}</h2>}
      {items.map(({ id, name, icon: Icon }) => {
        const home = desktop && id === "overview";
        const link = <Link key={id} href={paths[id]} aria-label={name} aria-current={page === id ? "page" : undefined}
          onPress={() => { onChoose(); if (id === "overview") window.scrollTo(0, 0); }} className={home ? "destination brand-emblem" : "destination"}>
          <Icon aria-hidden="true" />
          {home ? <span className="dock-label dock-identity"><strong>{instance}</strong><small>{name} · {online ? "实例在线" : "等待连接"}</small></span>
            : <span className="dock-label">{name}</span>}
        </Link>;
        return desktop ? <Tooltip key={id} delay={250} isDisabled={dockExpanded}>{link}<Tooltip.Content placement="right">{name}</Tooltip.Content></Tooltip> : link;
      })}
    </section>)}
  </nav>;
}

export function DesktopDock({ page, instance, online }: { page: Page; instance: string; online: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const dock = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const desktop = matchMedia("(min-width: 64rem)");
    const close = () => setExpanded(false);
    const outside = (event: PointerEvent) => { if (!dock.current?.contains(event.target as Node)) close(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (dock.current?.contains(document.activeElement)) toggle.current?.focus({ preventScroll: true });
      close();
    };
    desktop.addEventListener("change", close);
    window.addEventListener("popstate", close);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      desktop.removeEventListener("change", close);
      window.removeEventListener("popstate", close);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [expanded]);
  return <aside aria-label="桌面工作区" className="dock-slot">
    <Surface ref={dock} className="workspace-dock" data-expanded={expanded}>
      <WorkspaceNav page={page} instance={instance} online={online} dockExpanded={expanded} onChoose={() => setExpanded(false)} />
      <div className="dock-footer">
        <Button ref={toggle} className="dock-toggle" isIconOnly variant="ghost" aria-expanded={expanded} aria-controls="desktop-workspaces"
          aria-label={expanded ? "收起导航" : "展开导航"} onPress={() => setExpanded(open => !open)}><PanelLeftOpen aria-hidden="true" /></Button>
      </div>
    </Surface>
  </aside>;
}

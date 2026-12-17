import { Button, ButtonGroup, Tooltip } from "@heroui/react";
import { Maximize2, Minus, Plus, UserRound, Waypoints } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clamp } from "./presentation";
import { atlasWindow, layoutNetwork, type MemoryNode, type Network } from "./memory-network";

const initial = { zoom: 1, x: 0, y: 0 };
function caption(value: string, length: number) {
  const characters = Array.from(value.trim().replaceAll(/\s+/g, " "));
  return characters.length <= length ? characters.join("") : characters.slice(0, length).join("") + "…";
}

type Props = {
  graph: Network; selected: string; select: (id: string) => void;
  compact?: boolean; onEntity?: (id: string) => void;
};
export function MemoryAtlas({ graph: source, selected, select, compact, onEntity }: Props) {
  const frame = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 700, height: 406 });
  const [view, setView] = useState(initial);
  const [preview, setPreview] = useState("");
  const drag = useRef<{ x: number; y: number; id: number; start: typeof initial } | null>(null);
  useEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setSize({ width, height });
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  // Keep labels legible at narrow widths. Very dense pages can be explored at a higher zoom.
  const { width, height } = size;
  const graph = useMemo(() => atlasWindow(source, selected), [source, selected]);
  const positions = useMemo(() => layoutNetwork(graph, width, height), [graph, width, height]);
  const active = preview || selected;
  const related = new Set([active]);
  for (const link of graph.edges) {
    if (link.from === active) related.add(link.to);
    if (link.to === active) related.add(link.from);
  }
  const clampX = (x: number, z: number) => clamp(x, -width * (z - .12), width * .88);
  const clampY = (y: number, z: number) => clamp(y, -height * (z - .12), height * .88);
  function pan(dx: number, dy: number, start = view) {
    setView({ ...start, x: clampX(start.x + dx, start.zoom), y: clampY(start.y + dy, start.zoom) });
  }
  function zoom(delta: number) {
    const next = clamp(view.zoom + delta, .5, 3);
    const at = positions.get(selected);
    const x = at ? at.x * view.zoom + view.x : width / 2, y = at ? at.y * view.zoom + view.y : height / 2;
    const pivotX = x > 0 && x < width ? x : width / 2;
    const pivotY = y > 0 && y < height ? y : height / 2;
    setView({ zoom: next, x: clampX(pivotX - (pivotX - view.x) * next / view.zoom, next),
      y: clampY(pivotY - (pivotY - view.y) * next / view.zoom, next) });
  }
  function navigate(event: KeyboardEvent<SVGSVGElement>) {
    switch (event.key) {
      case "ArrowLeft": pan(45, 0); break;
      case "ArrowRight": pan(-45, 0); break;
      case "ArrowUp": pan(0, 45); break;
      case "ArrowDown": pan(0, -45); break;
      case "+": case "=": zoom(.25); break;
      case "-": zoom(-.25); break;
      case "Home": setView(initial); break;
      default: return;
    }
    event.preventDefault();
  }
  function pointerDown(event: PointerEvent<SVGSVGElement>) {
    if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest('[role="button"]')) return;
    drag.current = { x: event.clientX, y: event.clientY, start: view, id: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function choose(node: MemoryNode) {
    select(node.key);
    if (node.kind === "entity") onEntity?.(node.key.slice("entity/".length));
  }
  function reveal(node: MemoryNode) {
    const p = positions.get(node.key);
    if (!p) return;
    const x = p.x * view.zoom + view.x, y = p.y * view.zoom + view.y;
    if (x < 35 || y < 35 || x > width - 35 || y > height - 35) {
      pan(width / 2 - x, height / 2 - y);
    }
  }
  const names = new Map(graph.nodes.map(n => [n.key, caption(n.text, 54)]));
  return <div className="atlas-map" data-compact={compact || undefined}>
    <svg ref={frame} role="group" tabIndex={0} aria-label={compact ? "实体与召回情景关联图" : "记忆星图关系网络"}
      onKeyDown={navigate} onPointerDown={pointerDown} onLostPointerCapture={() => { drag.current = null; }}
      onPointerMove={event => {
        const current = drag.current;
        if (current && current.id === event.pointerId) pan(event.clientX - current.x, event.clientY - current.y, current.start);
      }}>
      <desc>拖动空白处或用方向键移动，加减键缩放，Home 键复位。选中节点查看关联。</desc>
      <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
        {graph.edges.map((edge, index) => {
          const a = positions.get(edge.from), b = positions.get(edge.to);
          if (!a || !b) return null;
          const relation = edge.kind === "entity" ? "关联实体" : edge.kind === "revision" ? "修订记录" : "向量相似";
          return <line key={index} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="atlas-edge" data-type={edge.kind}
            data-active={edge.from === active || edge.to === active}>
            <title>{names.get(edge.from)} · {relation} · {names.get(edge.to)}{edge.score == null ? "" : " " + edge.score.toFixed(3)}</title>
          </line>;
        })}
        {graph.nodes.map(node => {
          const point = positions.get(node.key);
          if (!point) return null;
          const entity = node.kind === "entity";
          const focused = node.key === active;
          const isSelected = node.key === selected;
          const showLabel = focused || (entity && graph.nodes.length <= (width < 430 ? 8 : 18)) ||
            graph.nodes.length <= (width < 430 ? 5 : 10) || view.zoom >= 1.75;
          const maxLength = width < 430 ? 8 : 11;
          const labelHalf = Math.min(width / 2, (maxLength + 1) * 6 + 3);
          const offset = clamp(point.x, labelHalf, width - labelHalf) - point.x;
          const name = caption(node.text, maxLength);
          const label = (entity ? compact ? "筛选实体 " : "实体 " : "情景 ") + names.get(node.key);
          const r = entity ? 17 : 9;
          return <g key={node.key} role="button" tabIndex={0} aria-pressed={isSelected} aria-label={label}
            transform={`translate(${point.x} ${point.y})`} className="atlas-node" data-kind={node.kind}
            data-linked={related.has(node.key)} data-expired={node.expired || undefined}
            data-evidence={node.broadcast ? "broadcast" : node.evidence ? "context" : undefined}
            onMouseEnter={() => setPreview(node.key)} onMouseLeave={() => setPreview("")}
            onFocus={() => { reveal(node); setPreview(node.key); }} onBlur={() => setPreview("")}
            onClick={() => choose(node)} onKeyDown={event => {
              if (event.key === " " || event.key === "Enter") { event.preventDefault(); choose(node); }
            }}>
            <title>{names.get(node.key)}{node.evidence && " · " + node.evidence}{node.expired && " · 已过期"}</title>
            <circle r={22} fill="transparent" />
            <circle className="atlas-halo" r={r + 6} />
            {node.broadcast && <circle className="atlas-wave" r={r + 10} />}
            <circle className="atlas-core" r={r} />
            {entity && <UserRound x={-9} y={-9} size={18} aria-hidden="true" />}
            {node.broadcast && <path d="M-4 0l3 3 5-6" className="atlas-check" />}
            {showLabel && <text x={offset} y={r + 23} textAnchor="middle">{name}</text>}
          </g>;
        })}
      </g>
    </svg>
    <div className="atlas-toolbar">
      <ButtonGroup size="sm" variant="secondary" aria-label="星图缩放">
        <Button isIconOnly aria-label="缩小星图" isDisabled={view.zoom <= .5} onPress={() => zoom(-.25)}><Minus /></Button>
        <Button aria-label="星图复位" onPress={() => setView(initial)} className="tabular-nums">{Math.round(view.zoom * 100)}%</Button>
        <Button isIconOnly aria-label="放大星图" isDisabled={view.zoom >= 3} onPress={() => zoom(.25)}><Plus /></Button>
      </ButtonGroup>
      <Tooltip><Button size="sm" isIconOnly aria-label="适应视图" variant="secondary" onPress={() => setView(initial)}><Maximize2 /></Button>
        <Tooltip.Content>回到完整视图</Tooltip.Content></Tooltip>
    </div>
    {!graph.nodes.length && <div className="atlas-empty"><Waypoints aria-hidden="true" /><span>当前范围暂无可绘制的记录</span></div>}
    {graph.nodes.length < source.nodes.length && <p className="small-note px-3 pb-2">当前绘制 {graph.nodes.length} / {source.nodes.length} 个节点，优先展示选中项及关联。可按实体缩小范围。</p>}
  </div>;
}

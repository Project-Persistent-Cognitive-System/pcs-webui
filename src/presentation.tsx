import { Button, Card, Chip, Meter, Popover } from "@heroui/react";
import type { ReactNode } from "react";
import { Info, LockKeyhole, ShieldCheck } from "lucide-react";
import type { Clearance, Label } from "./contracts";
import type { StreamStatus } from "./telemetry";

export const decimal = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const calendar = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export function time(value?: number | null) {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? clock.format(value) : "—";
}
export function dateTime(value?: number | null) {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? calendar.format(value) : "—";
}
export function clamp(value: number, min = 0, max = 1) { return Math.max(min, Math.min(max, value)); }

export function PageHeading({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <header className="page-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</header>;
}

export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return <Popover><Button variant="ghost" size="sm" isIconOnly aria-label={label} className="text-muted"><Info size={16} /></Button>
    <Popover.Content className="max-w-72"><Popover.Dialog aria-label={label} className="text-sm leading-relaxed">{children}</Popover.Dialog></Popover.Content>
  </Popover>;
}

export function MetricCard({ label, value, suffix, detail, icon }: {
  label: string; value: ReactNode; suffix?: ReactNode; detail?: ReactNode; icon?: ReactNode;
}) {
  return <Card className="metric-card"><Card.Header>
    <Card.Description>{label}</Card.Description>{icon && <span className="metric-symbol" aria-hidden="true">{icon}</span>}
  </Card.Header><Card.Content><div className="metric-reading"><strong>{value}</strong>{suffix && <span>{suffix}</span>}</div>
    {detail && <small>{detail}</small>}
  </Card.Content></Card>;
}

export function StreamBadge({ status }: { status: StreamStatus }) {
  return <span className="stream-badge" data-state={status}>
    <span className="status-dot" data-on={status === "open"} />
    <span className="stream-label">{status === "open" ? "事件流已连接" : status === "retrying" ? "等待重连" : "正在连接"}</span>
  </span>;
}

export function clearanceName(value?: Clearance | null) {
  if (!value) return "未提供密级";
  if (typeof value === "object") return "场域 · " + value.ArenaScoped;
  return value === "PrincipalPrivate" || value === "Private" ? "管理员私域" : value === "Public" ? "公开" : value;
}
const integrityNames: Record<string, string> = {
  "0": "外部未验证", "1": "可信成员", "2": "管理员已验证",
  UntrustedExternal: "外部未验证", TrustedPeer: "可信成员", PrincipalVerified: "管理员已验证",
};
export function LabelChips({ label }: { label: Label }) {
  return <span className="label-chips">
    <Chip size="sm" variant="soft"><ShieldCheck aria-hidden="true" /><Chip.Label>{integrityNames[label.integrity] ?? label.integrity}</Chip.Label></Chip>
    <Chip size="sm" variant="soft"><LockKeyhole aria-hidden="true" /><Chip.Label>{clearanceName(label.confidentiality)}</Chip.Label></Chip>
  </span>;
}

export function CapacityBar({ total, reserved }: { total: number; reserved: number }) {
  if (!Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(reserved)) return null;
  const count = clamp(reserved, 0, total);
  // Keep one cell per physical slot, then switch to the exact ratio before the cells get too small.
  return <Meter className="slot-bar" aria-label="QoS 前台预留槽位" value={count} maxValue={total}
    valueLabel={`共 ${total} 个槽位，前台预留 ${count}，共享 ${total - count}`}>
    {total <= 24 ? <Meter.Track className="slot-cells" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => <span key={i} className={i < count ? "slot-reserved" : "slot-shared"} />)}
    </Meter.Track> : <Meter.Track><Meter.Fill /></Meter.Track>}
  </Meter>;
}

// Bullet charts and signed values need a separate marker. Only the horizontal
// data coordinates are relative; the caps and the marker stay in CSS pixels.
export function SvgMeter({ value, target, floor, tone = "mint", bipolar = false }: {
  value: number | undefined; target?: number; floor?: number; tone?: "mint" | "lavender" | "peach" | "sky"; bipolar?: boolean;
}) {
  const position = (v: number) => clamp(v) * 100 + "%";
  const offset = bipolar && value !== undefined ? clamp(value, -1, 1) / 2 : 0;
  return <svg className="svg-meter" data-tone={tone} height="16" width="100%" aria-hidden="true">
    <rect className="meter-track" x="0" y="5" width="100%" height="6" rx="3" />
    {value !== undefined && Number.isFinite(value) && <rect className="meter-fill" data-negative={offset < 0 || undefined}
      x={bipolar ? position(0.5 + Math.min(0, offset)) : 0} y="5" width={position(bipolar ? Math.abs(offset) : value)} height="6" rx="3" />}
    {bipolar && <line className="meter-target" x1="50%" x2="50%" y1="1" y2="15" />}
    {floor !== undefined && Number.isFinite(floor) && <circle className="meter-threshold" cx={position(floor)} cy="14" r="2" />}
    {target !== undefined && Number.isFinite(target) && <>
      <line className="meter-target" x1={position(target)} x2={position(target)} y1="1" y2="15" />
      {value !== undefined && value >= target && <line className="meter-target-fill" x1={position(target)} x2={position(target)} y1="5" y2="11" />}
    </>}
  </svg>;
}

export function Sparkline({ series, label }: { series: number[]; label: string }) {
  if (series.length < 2) return <span className="sparkline-placeholder">—</span>;
  const points = series.map((value, index) => (index / (series.length - 1) * 77 + 2).toFixed(1) + "," + (25 - clamp(value) * 23).toFixed(1)).join(" ");
  return <svg className="sparkline" viewBox="0 0 81 26" role="img" aria-label={label + "近期采样"}>
    <path className="sparkline-base" d="M2 25 H79" /><polyline points={points} />
  </svg>;
}

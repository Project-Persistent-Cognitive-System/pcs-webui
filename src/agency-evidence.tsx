import { Button, Chip, Drawer, Link } from "@heroui/react";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { driveLabels, type Agency } from "./contracts";
import { paths } from "./routing";
import { dateTime, decimal, LabelChips } from "./presentation";

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

export function AgencyEvidence({ value }: { value: Agency }) {
  const [open, setOpen] = useState(false);
  const { concerns, practice } = value;
  return <>
    <Button size="sm" variant="secondary" className="w-full shrink-0 justify-between" onPress={() => setOpen(true)}>
      <span>关切与实践</span>
      <span className="flex items-center gap-1 tabular-nums">{concerns.length} 项 · {practice.retained} 次<ChevronRight aria-hidden="true" size={14} /></span>
    </Button>
    <Drawer.Backdrop isOpen={open} onOpenChange={setOpen}><Drawer.Content placement="right"><Drawer.Dialog>
      <Drawer.CloseTrigger />
      <Drawer.Header><Drawer.Heading>关切与实践</Drawer.Heading></Drawer.Header>
      <Drawer.Body className="parameter-sections content-start">
        <section className="parameter-section" aria-label="近期关切">
          <header><h3>近期关切</h3><small className="text-muted">{concerns.length} 项</small></header>
          <p className="small-note">倾向反映对经历的感受，范围为 −1 至 +1。目标预期依据独立的结果证据更新。</p>
          {!concerns.length && <p className="empty-copy">目前没有仍在期限内的关切。</p>}
          {concerns.map(c => <article key={c.id} className="grid min-w-0 gap-2 border-b border-separator pb-3 text-sm wrap-anywhere last:border-0">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <strong className="min-w-0 wrap-anywhere">{c.topic}</strong>
              <Chip size="sm" variant="soft"><Chip.Label>{driveLabels[c.need]}</Chip.Label></Chip>
            </div>
            <p><span className="text-muted">暂时的想法　</span>{c.note}</p>
            <div className="flex flex-wrap items-center gap-2"><span>{c.arena}</span><LabelChips label={c.label} /></div>
            <dl className="key-values text-right tabular-nums">
              <div><dt>主观倾向</dt><dd>{c.samples ? decimal.format(c.preference) + " · " + c.samples + " 条经历" : "暂无经历"}</dd></div>
              <div><dt>目标预期</dt><dd>{c.outcomes ? percent.format(c.prospects) + " · " + c.outcomes + " 条结果" : "尚无结果证据"}</dd></div>
            </dl>
            <small className="text-muted">{dateTime(c.updated)} · 版本 {c.revision} · {c.reviewed >= c.revision ? "已审议" : "有新经历"}</small>
            <Link className="text-sm" href={paths.telemetry + "?" + new URLSearchParams({ view:"agency", concern:c.id, arena:c.arena })}>
              回看这项关切<ChevronRight aria-hidden="true" size={15} />
            </Link>
          </article>)}
        </section>
        <section className="parameter-section" aria-label="方法实践">
          <header><h3>方法实践</h3><small className="text-muted">最近 {practice.recent.length} / {practice.retained} 次</small></header>
          <p className="small-note">预期在调用前记录。正常返回只说明这次调用走完了，目标是否达成还要另行核实。</p>
          {!practice.recent.length && <p className="empty-copy">暂无可归因的方法调用。</p>}
          {practice.recent.map(t => <article key={t.task_id} className="grid min-w-0 gap-1.5 border-b border-separator pb-3 text-sm wrap-anywhere last:border-0">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <strong>{t.arena}</strong><Chip size="sm" color={t.returned ? "success" : "warning"} variant="soft"><Chip.Label>{t.returned ? "正常返回" : "调用失败"}</Chip.Label></Chip>
            </div>
            <LabelChips label={t.label} />
            <span>{dateTime(t.at)} · 调用前预期 {percent.format(t.prior)}</span>
            <small className="text-muted">任务 <code>{t.task_id}</code></small>
          </article>)}
        </section>
      </Drawer.Body>
    </Drawer.Dialog></Drawer.Content></Drawer.Backdrop>
  </>;
}

import { z } from "zod";
import type { Agency, TemporalGoal } from "./contracts";
import type { TelemetryEntry as Entry } from "./telemetry";

const count = z.number().int().nonnegative();
const id = z.string().uuid();
export const decisionSchema = z.object({
  arena_key: z.string().min(1), trigger_seq: count, wave_id: id.nullable(),
  source: z.enum(["observation", "concern", "goal", "drive"]),
  disposition: z.enum(["offered", "recorded", "declined", "adopted", "merged", "revisited", "released",
    "unapplied", "no_decision", "stale"]),
  concern_id: id.nullable(), concern_revision: count.nullable(), goal_id: id.nullable(), goal_revision: count.nullable(),
  proposed: z.boolean(), action_count: count,
  competition: z.object({ value:z.number(), alternative:z.number(), candidates:count,
    effort:z.number(), switching:z.number() }).nullish(),
});
export const evidenceSchema = z.object({
  arena_key:z.string().min(1), concern_id:id.nullable(), goal_id:id, goal_revision:count,
  status:z.enum(["active","waiting","blocked","completed","revoked","expired"]), task_id:id.nullable(),
  evidence_id:id, result:z.union([z.enum(["progress","fulfilled","setback","blocked","resume","revoke"]),
    z.object({ wait:count }), z.object({ retract:id })]),
});
export function resultTitle({ result }: z.infer<typeof evidenceSchema>) {
  return typeof result === "string" ? ({
    progress:"取得进展", fulfilled:"确认达成", setback:"遇到挫折", blocked:"受阻", resume:"恢复跟进", revoke:"撤销目标",
  })[result] : "wait" in result ? "进入等待" : "撤回证据";
}
export const goalStates = { active:"跟进中", waiting:"等待中", blocked:"受阻", completed:"已完成", revoked:"已撤销", expired:"已到期" };

export function goalEvents(rows: Entry[], arena: string, goal: string) {
  return rows.flatMap(event => {
    if (event.kind !== "GoalEvidenceApplied" || !event.run) return [];
    const parsed = evidenceSchema.safeParse(event.data);
    if (!parsed.success || parsed.data.goal_id !== goal || parsed.data.arena_key !== arena) return [];
    return [{ event, proof:parsed.data }];
  });
}

type Decision = z.infer<typeof decisionSchema>;
export type Moment = { key: string; event: Entry; data: Decision; offer?: Entry; competition?: Decision["competition"] };

export const sourceName = { observation:"经历", concern:"关切复核", goal:"目标复核", drive:"内在需要" };
export function decisionTitle(d: Decision) {
  return ({
    offered:"出现一次审议机会", recorded:"记录了关切", adopted:"采纳了新目的", merged:"合并到已有目的",
    declined:d.source === "concern" ? "这次明确搁置" : "本次未采纳",
    revisited:"重新审议目标", released:"结束了对目标的跟进", unapplied:"提案未生效",
    no_decision:d.source === "observation" ? "未记录新的关切提案" : "未记录明确决定", stale:"记录已过时",
  })[d.disposition];
}

export function evidenceLimit(d: Decision) {
  switch (d.disposition) {
    case "offered": return "只记录到一次审议机会。机会本身不能证明模型已介入，也不能判断它是否愿意继续。";
    case "recorded": return "关切已经写入。形成关切与采纳目的分开记录。";
    case "adopted": return "这次采纳已生效。是否达成还要看独立的目标结果证据。";
    case "merged": return "本次沿用已有目标，没有新增目的，也不代表目标已达成。";
    case "declined": return d.source === "concern" ? "明确搁置只针对这次复核。不能由此推断它以后都不感兴趣。" : "未采纳这次提案，具体原因未知。";
    case "unapplied": return "没有看到这次提案生效，不能归为主动放弃。";
    case "stale": return "本次记录已过时，不能把它当作当前选择。";
    case "no_decision": return d.source === "observation" ?
      "这次广播未附关切提案。即使执行了动作，也不能由此判断它主动放弃了某个目的。" :
      "本次没有明确的决定，不能归为主动搁置。";
    case "released": return "结束跟进不能证明目标已达成。";
    case "revisited": return "再次审议表明曾投入注意，不能证明取得了进展。";
  }
}

export type ReviewFilter = { concern_id?: string; goal_id?: string; arena_key?: string; wave_id?: string;
  run_id?: string; trigger_seq?: number; connection?: string };

// Keep a standalone offer until its unique resolution is present in this exact
// process (or live connection), arena and trigger. Never join on time or topic.
export function reviewMoments(entries: Entry[], filter: ReviewFilter) {
  const groups = new Map<string, Moment[]>();
  let unrecognized = 0;
  for (const event of entries) {
    if (event.kind !== "AgencyDecision") continue;
    const result = decisionSchema.safeParse(event.data);
    if (!result.success || !event.run) { unrecognized++; continue; }
    const data = result.data;
    if (filter.run_id && event.run !== filter.run_id || filter.connection && event.run !== filter.connection ||
      filter.arena_key && data.arena_key !== filter.arena_key || filter.concern_id && data.concern_id !== filter.concern_id ||
      filter.goal_id && data.goal_id !== filter.goal_id || filter.wave_id && data.wave_id !== filter.wave_id ||
      filter.trigger_seq !== undefined && data.trigger_seq !== filter.trigger_seq) continue;
    const identity = JSON.stringify([event.run, data.arena_key, data.trigger_seq]);
    const group = groups.get(identity) ?? [];
    group.push({ data, event, competition:data.disposition === "offered" ? data.competition : undefined, key:JSON.stringify([event.run, event.eventId ?? event.id]) });
    groups.set(identity, group);
  }
  const moments: Moment[] = [];
  for (const group of groups.values()) {
    const offers = group.filter(m => m.data.disposition === "offered");
    const replies = group.filter(m => m.data.disposition !== "offered");
    if (offers.length === 1 && replies.length === 1 && offers[0].data.source === replies[0].data.source &&
      !(offers[0].data.concern_id && replies[0].data.concern_id && offers[0].data.concern_id !== replies[0].data.concern_id)) {
      moments.push({ ...replies[0], offer:offers[0].event, competition:offers[0].competition });
    } else moments.push(...group);
  }
  return { moments, unrecognized };
}

export function decisionEvidence(moment: Moment, entries: Entry[], agency?: Agency, goals?: TemporalGoal[]) {
  const { event, data:d } = moment;
  const scoped = entries.filter(e => e.run === event.run && e.data.arena_key === d.arena_key);
  const rows = scoped.filter(e => d.wave_id && e.data.wave_id === d.wave_id);
  // A trigger may precede multiple candidate waves. Only unwaved receipts
  // belong to this section, and none of them prove broadcast or execution.
  const trigger = scoped.filter(e => e.data.wave_id == null && e.data.trigger_seq === d.trigger_seq);
  const notes = agency?.recent_decisions?.filter(note => note.wave_id === d.wave_id && note.arena_key === d.arena_key);
  const matching = goals?.filter(goal => goal.progress?.id === d.goal_id && goal.progress.arena === d.arena_key);
  const waves = rows.filter(e => e.kind === "ConsciousWaveBroadcast" && e.data.wave_id === d.wave_id && d.wave_id);
  return {
    note:notes?.length === 1 ? notes[0] : undefined,
    goal:matching?.length === 1 ? matching[0] : undefined,
    broadcast:waves.length === 1 ? waves[0] : undefined,
    memory:rows.filter(e => e.kind === "PlanningMemory"),
    calls:rows.filter(e => e.kind === "ModelCallTrace"),
    attention:trigger.filter(e => e.kind === "AttentionAssessed"),
    earlyCalls:trigger.filter(e => e.kind === "ModelCallTrace"),
    execution:rows.filter(e => e.kind === "OutcomeVerified" && e.data.task_id),
  };
}

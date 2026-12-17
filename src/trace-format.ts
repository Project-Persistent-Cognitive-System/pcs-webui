import { decisionSchema, decisionTitle, evidenceSchema, resultTitle } from "./agency-history";
import { num, str } from "./contracts";
import { decimal } from "./presentation";
import type { TelemetryEntry } from "./telemetry";
import type { Pulse } from "./trace-data";

export function gearName(pulse?: Pulse) {
  if (!pulse) return "等待认知波次";
  return formatGear(pulse.gear, pulse.dmn) || "等待判别";
}

export function formatGear(value: unknown, dmn = false) {
  const gear = typeof value === "number" ? "Gear" + value : str(value);
  if (dmn || gear.toUpperCase() === "DMN") return "DMN · 静默自省";
  return ({ Gear0: "Gear 0", Gear1: "Gear 1 · 反射直通", Gear2: "Gear 2", Gear3: "Gear 3" } as Record<string, string>)[gear] ?? gear;
}

export function stageOf(event: TelemetryEntry) {
  switch (event.kind) {
    case "PerceptStamped":
    case "AttentionAssessed": return "attention";
    case "AgencyDecision":
    case "PlanningMemory":
    case "ConsciousWaveBroadcast": return "executive";
    case "GoalEvidenceApplied":
    case "OutcomeVerified": return "monitor";
    case "PluginUsage": return "tools";
    case "SpeechSegmentDelivered": return "speech";
    case "TaskStateChanged": return /speak|speech/i.test(str(event.data.action_id ?? event.data.track_id)) ? "speech" : "tools";
    case "ModelCallTrace":
      if (/attention|retention/.test(str(event.data.task_role))) return "attention";
      if (/speak|language/.test(str(event.data.task_role))) return "speech";
      if (/skill|review/.test(str(event.data.task_role))) return "tools";
      return "executive";
    default: return "";
  }
}

export function taskPhaseName(value: unknown) {
  const phase = str(value);
  return ({ started: "开始", finished: "完成", completed: "完成", cancelled: "已取消", interrupted: "已中断", failed: "失败" } as Record<string, string>)[phase.toLowerCase()] ?? (phase || "状态变化");
}

export function eventDetail(entry: TelemetryEntry) {
  const d = entry.data;
  switch (entry.kind) {
    case "SubscriberHighWater": return "排队 " + (num(d.queued) ?? "—") + " 项";
    case "SubscriberOverloaded": return "容量上限 " + (num(d.cap) ?? "—");
    case "lagged": return "跳过 " + (num(d.skipped) ?? "—") + " 条事件";
    case "reconnected": return "事件流恢复，断线区间无法补发";
    case "ModelCallTrace": return [str(d.model_id ?? d.active_model ?? d.model, d.model_id === null && d.provider_id === null ? "本地回退" : "模型未提供"), num(d.latency_ms ?? d.elapsed_ms), d.ok === false ? "调用失败" : str(d.status)].filter((v) => v !== "" && v !== undefined).map((v) => typeof v === "number" ? v + " ms" : v).join(" · ");
    case "MindTick": return num(d.updated_mono_ms ?? d.mono_ms) === undefined ? "已采集稳态数据" : "单调时间 +" + (d.updated_mono_ms ?? d.mono_ms) + " ms";
    case "SystemReloaded": return "配置版本 " + (num(d.version ?? d.config_version) ?? "—");
    case "AttentionAssessed": return [formatGear(d.gear, d.dmn === true || /dmn/i.test(str(d.origin_class ?? d.origin))), num(d.salience) === undefined ? "" : "显著度 " + decimal.format(num(d.salience)!)].filter(Boolean).join(" · ") || "判别完成";
    case "PerceptStamped": return "场域序号 " + (num(d.arena_seq) ?? "—");
    case "ConsciousWaveBroadcast": return formatGear(d.gear, d.dmn === true) || "认知波次广播";
    case "GoalEvidenceApplied": {
      const parsed = evidenceSchema.safeParse(d);
      return parsed.success ? resultTitle(parsed.data) : "目标证据格式未识别";
    }
    case "AgencyDecision": {
      const parsed = decisionSchema.safeParse(d);
      return parsed.success ? decisionTitle(parsed.data) : "决策记录格式未识别";
    }
    case "PlanningMemory": return "召回 " + (Array.isArray(d.recalled) ? d.recalled.length : "—") +
      " · 编入规划 " + (Array.isArray(d.compiled) ? d.compiled.length : "—") +
      " · 指针 " + (Array.isArray(d.pointers) ? d.pointers.length : "—");
    case "PluginUsage": return [str(d.instance, "插件"), d.offline ? "离线自报" : "插件自报",
      (num(d.units) ?? "—") + (d.audio_ms ? " ms 音频" : " 单位")].join(" · ");
    case "TaskStateChanged": return [str(d.action_id), taskPhaseName(d.phase ?? d.state ?? d.status), num(d.duration_ms) === undefined ? "" : d.duration_ms + " ms"].filter(Boolean).join(" · ");
    case "SpeechSegmentDelivered": return "第 " + ((num(d.segment_index) ?? 0) + 1) + " 段" + (str(d.text) ? " · " + str(d.text) : "");
    case "OutcomeVerified": {
      const delivered = Array.isArray(d.delivered_segments) ? d.delivered_segments.length : num(d.delivered_segments);
      return [d.interrupted === true ? "已中断" : d.succeeded === false ? "未成功" : str(d.outcome ?? d.state ?? d.status, "已核验"), delivered !== undefined ? "已交付 " + delivered + " 段" : num(d.delivered_chars) !== undefined ? "已交付 " + d.delivered_chars + " 字符" : ""].filter(Boolean).join(" · ");
    }
  }
}

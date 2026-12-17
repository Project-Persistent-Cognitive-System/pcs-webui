import { FieldSwitch } from "./field-switch";
import { Accordion, Button, Input, Label, TextArea, TextField, ToggleButton } from "@heroui/react";
import { StringMapEditor } from "./string-map-editor";
import { useState } from "react";
import { Picker } from "./picker";
import { LockKeyhole, Plus, Trash2 } from "lucide-react";
import { items, record, str, type ConfigBundle, type Fields } from "./contracts";

type Change = (name: string, next: unknown) => void;
export const fieldNames: Record<string, string> = {
  schema_version: "配置架构版本", active_persona: "活跃人格路径", seed_lore_file: "先验记忆文件路径",
  models_file: "模型文件路径", sqlite_path: "SQLite 路径", config_debounce_ms: "配置监听防抖（ms）",
  control_plane: "控制面", bind_addr: "监听地址", auth_token_env: "控制令牌环境变量",
  allow_unauthenticated_local_control: "允许未鉴权本地测试操作", enabled: "启用",
  qos: "资源配额", max_concurrent_requests: "物理并发槽位", realtime_reserved_slots: "前台预留",
  preempt_wait_ms: "抢占等待（ms）", system_one: "系统一门控", confidence_low: "置信度低阈值", confidence_high: "置信度高阈值",
  persona_id: "人格标识", display_name: "显示名称", identity_summary: "身份概述",
  core_values: "核心价值", speaking_style: "表达风格", dialogue_examples: "对话示例", context: "情境", reply: "回应",
  dynamics_prior: "稳态先验", setpoints: "设定点", recovery_rates: "恢复率", energy: "精力", certainty: "确定性",
  competence: "胜任感", affiliation: "归属感", eps_min: "稳态下界", eps_max: "稳态上界",
  external_energy_floor: "外部感知精力阈值", dmn_idle_threshold_ms: "静默自省启动阈值（ms）", dmn_private_only: "仅在私聊中静默自省",
  motivation: "动机与节律", slow_fatigue_weight: "慢性疲劳权重", slow_half_life_seconds: "慢性疲劳半衰期（秒）",
  drift_offsets: "静息偏移", half_life_seconds: "半衰期（秒）", weights: "活动权重", activity_cost: "单位活动成本", utc_offset_minutes: "UTC 偏移（分钟）",
  assess_reception: "判别对方是否愿意继续本次交流", peak_hour: "精力高峰时刻（小时）", rhythm_amplitude: "节律振幅",
  gamma_0: "基线系数 γ₀", alpha_cbf: "屏障系数 α", metabolic_token_cost_scale: "代谢折算系数",
  external_metabolic_cap_per_min: "外部每分钟代谢上限", stress_sensitivity: "压力敏感度",
  seed_entities: "先验实体", seed_episodes: "先验情景记忆", seed_id: "先验记忆标识", canonical_name: "实体名称", aliases: "别名",
  hard_anchors: "平台身份锚点", trust: "信任", warmth: "温暖", baseline_style: "表达基准",
  public_impression: "公开印象", salience: "显著度", content: "内容", linked_seed_entities: "关联先验实体",
  confidentiality: "保密级", id: "标识", preset: "预设", protocol: "协议", endpoint: "端点",
  api_key_env: "凭证环境变量", auth_required: "需要鉴权", auth_scheme: "鉴权方案",
  api_version: "API 版本", timeout_ms: "超时（ms）", extra_headers: "附加请求头引用",
  remote_name: "远端模型名", provider: "供应商标识", capabilities: "模型能力", dimension: "向量维度",
  temperature: "温度", max_output_tokens: "最大输出 Token",
  kind: "模型形态", request_dimension: "请求维度", metadata: "元数据",
};
const multiline = new Set(["identity_summary", "speaking_style", "context", "reply", "content", "public_impression"]);
const addTemplates: Record<string, unknown> = {
  dialogue_examples: { context: "", reply: "" },
  seed_entities: { seed_id: "", canonical_name: "", aliases: [], hard_anchors: {}, trust: 0.5, warmth: 0.5, baseline_style: "", public_impression: "" },
  seed_episodes: { seed_id: "", content: "", linked_seed_entities: [], confidentiality: "Public", salience: 0.5 },
};

export function locks(bundle: ConfigBundle) {
  const rows = bundle.locked_fields;
  if (Array.isArray(rows)) return rows.map((item) => str(item) || str(record(item).path ?? record(item).field)).filter(Boolean);
  return Object.keys(rows).filter((key) => rows[key] !== false);
}

export function isLocked(path: string, locked: string[]) {
  return locked.some((field) => field === path || path.endsWith("." + field));
}

function Control({ value, onChange, name, locked, busy }: {
  value: unknown; onChange: (updated: unknown) => void; name: string; locked: boolean; busy: boolean;
}) {
  if (typeof value === "number") return <Input type="number" step="any" value={value} readOnly={locked} disabled={busy}
    onChange={(event) => { if (Number.isFinite(event.target.valueAsNumber)) onChange(event.target.valueAsNumber); }} />;
  if (multiline.has(name)) return <TextArea rows={2} value={str(value)} readOnly={locked} disabled={busy} onChange={(event) => onChange(event.target.value)} />;
  return <Input value={str(value)} readOnly={locked} disabled={busy} onChange={(event) => onChange(event.target.value)} />;
}

// Reading order is also tab order: short values, narrative fields, then nested collections.
function fieldOrder([name, value]: [string, unknown]) {
  if (value !== null && typeof value === "object") return 2;
  return multiline.has(name) ? 1 : 0;
}

function SeedLinks({ selected, known, disabled, change }: {
  selected: string[]; known: string[]; disabled: boolean; change: (next: string[]) => void;
}) {
  const [custom, setCustom] = useState("");
  const id = custom.trim();
  return <fieldset className="field-wide field-group-body"><legend>关联先验实体</legend>
    <div className="wrap-actions">{Array.from(new Set([...known, ...selected])).map(key =>
      <ToggleButton size="sm" key={key} isSelected={selected.includes(key)} isDisabled={disabled}
        onChange={on => change(on ? [...selected, key] : selected.filter(item => item !== key))}>{key}</ToggleButton>)}</div>
    <div className="form-flow"><TextField aria-label="补充实体 ID" value={custom} onChange={setCustom} isDisabled={disabled}>
      <Input placeholder="补充实体 ID" /></TextField>
      <Button size="sm" variant="outline" isDisabled={disabled || !id || selected.includes(id)} onPress={() => { change([...selected,id]); setCustom(""); }}>添加关联</Button></div>
  </fieldset>;
}

export function FieldsEditor({ value, onChange, scope, locked = [], busy, depth = 0, seedIds }: {
  value: Fields; onChange: Change; scope: string; locked?: string[]; busy: boolean; depth?: number; seedIds?: string[];
}) {
  const known = seedIds ?? items(value.seed_entities).map(row => str(record(row).seed_id)).filter(Boolean);
  const entries = Object.entries(value).sort((a, b) => fieldOrder(a) - fieldOrder(b));
  const shortCount = entries.filter(entry => fieldOrder(entry) === 0).length;
  // End an odd group with a row of three when the containing panel has room.
  const finalRow = shortCount >= 3 && shortCount % 2 ? shortCount - 3 : shortCount;
  return <div className="form-flow config-fields">
    {entries.map(([key, field], index) => {
      const width = multiline.has(key) ? " field-wide" : index >= finalRow && index < shortCount ? " field-third" : "";
      const path = scope + "." + key;
      const title = fieldNames[key] ?? key;
      const frozen = key === "api_key" || key === "credential_configured" || isLocked(path, locked);
      const update = (next: unknown) => onChange(key, next);
      if (/^seeds\.seed_episodes\.\d+$/.test(scope)) {
        if (key === "linked_seed_entities") return <SeedLinks key={key} known={known} selected={items(field).filter((id): id is string => typeof id === "string")} disabled={frozen || busy} change={update} />;
        if (key === "confidentiality") {
          const scoped = Object.hasOwn(record(field), "ArenaScoped");
          return <div className={scoped ? "field-wide form-flow" : width.trim()} key={key}><Picker label="保密级" value={scoped ? "ArenaScoped" : str(field)}
            options={[["Public","公开"], ["PrincipalPrivate","管理员私域"], ["ArenaScoped","指定场域"]]} disabled={frozen || busy}
            onChange={kind => update(kind === "ArenaScoped" ? { ArenaScoped:"" } : kind)} />
            {scoped && <TextField isRequired isDisabled={busy} isReadOnly={frozen} isInvalid={!str(record(field).ArenaScoped).trim()} value={str(record(field).ArenaScoped)}
              onChange={arena => update({ ArenaScoped:arena })}><Label>场域标识</Label><Input placeholder="输入 arena_key" /></TextField>}</div>;
        }
      }
      if (depth >= 8) return <p key={key} className="small-note">深层字段 {key} 可在 Raw TOML 中编辑。</p>;
      if (field && typeof field === "object" && !Array.isArray(field) && Object.values(field).every(v => typeof v === "string") &&
          (key === "hard_anchors" || key === "extra_headers" || !Object.hasOwn(fieldNames,key))) {
        return <StringMapEditor key={key} label={title} entries={field as Record<string,string>} onChange={update}
          disabled={busy || frozen} lockedKey={name => isLocked(path + "." + name, locked)} />;
      }
      if (Array.isArray(field)) {
        const complex = Object.hasOwn(addTemplates, key) || field.some((item) => typeof item === "object" && item !== null);
        return <Accordion key={key} className={complex ? "field-wide record-group" : "field-wide field-disclosure"} defaultExpandedKeys={scope === "seeds" && key === "seed_entities" ? [key] : []}><Accordion.Item id={key}><Accordion.Heading><Accordion.Trigger>{title}<span className="field-count">{field.length} 项</span><Accordion.Indicator /></Accordion.Trigger></Accordion.Heading><Accordion.Panel><Accordion.Body>
          <div className="field-group-body">
            {field.map((item, index) => <div className={complex ? "record-entry" : "array-entry"} key={index}>
              {complex && <strong className="record-name">{str(record(item).canonical_name) || str(record(item).seed_id) || title + " " + (index + 1)}</strong>}
              {complex ? <FieldsEditor value={record(item)} onChange={(name, next) => update(field.map((row, i) =>
                i === index ? { ...record(row), [name]: next } : row))} scope={path + "." + index} locked={locked} busy={busy || frozen} depth={depth + 1} seedIds={known} /> :
                <Input aria-label={title + " " + (index + 1)} disabled={busy || frozen}
                  type={typeof item === "number" ? "number" : "text"} step={typeof item === "number" ? "any" : undefined}
                  value={typeof item === "number" ? item : str(item)}
                  onChange={(event) => {
                    const next = typeof item === "number" ? event.target.valueAsNumber : event.target.value;
                    if (typeof next === "number" && !Number.isFinite(next)) return;
                    update(field.map((row, i) => i === index ? next : row));
                  }} />}
              <Button size="sm" isIconOnly variant="ghost" type="button" aria-label={title + " 移除第 " + (index + 1) + " 项"}
                isDisabled={busy || frozen} onPress={() => update(field.filter((_, i) => index !== i))}><Trash2 /></Button>
            </div>)}
            <Button variant="outline" size="sm" isDisabled={busy || frozen} onPress={() => update([...field, structuredClone(addTemplates[key] ?? "")])}><Plus data-icon="inline-start" />添加{title}</Button>
          </div>
        </Accordion.Body></Accordion.Panel></Accordion.Item></Accordion>;
      }
      if (field && typeof field === "object") return <Accordion key={key} className="field-wide field-disclosure"><Accordion.Item><Accordion.Heading><Accordion.Trigger>{title}<Accordion.Indicator /></Accordion.Trigger></Accordion.Heading><Accordion.Panel><Accordion.Body><div className="field-group-body">
          {Object.keys(record(field)).length ? <FieldsEditor value={record(field)} onChange={(name, next) => update({ ...record(field), [name]: next })}
            scope={path} locked={locked} busy={busy || frozen} depth={depth + 1} /> : <p className="small-note">空表，可在 Raw TOML 中添加键。</p>}
        </div>
      </Accordion.Body></Accordion.Panel></Accordion.Item></Accordion>;
      if (typeof field === "boolean") return <FieldSwitch key={key} className={width.trim()} label={<>{title}{frozen && <LockKeyhole className="lock-icon" aria-label="锁定字段" />}</>}
        isSelected={field} isDisabled={frozen || busy} onChange={update} />;
      return <TextField isDisabled={busy} isReadOnly={frozen} className={"form-field" + width} key={key}><Label>{title}{frozen && <LockKeyhole className="lock-icon" aria-label="锁定字段" />}</Label>
        <Control value={key === "api_key" && field ? "[redacted]" : field} name={key} onChange={update} busy={busy} locked={frozen} /></TextField>;
    })}
  </div>;
}


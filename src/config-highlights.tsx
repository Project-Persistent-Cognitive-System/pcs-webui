import { Accordion, Button, FieldError, Input, Label, Meter, NumberField, Slider, TextField } from "@heroui/react";
import { LockKeyhole } from "lucide-react";
import { useState } from "react";
import { CapacityBar, InfoTip } from "./presentation";
import { fieldNames, FieldsEditor, isLocked } from "./config-fields";
import { FieldSwitch } from "./field-switch";
import { items, num, record, type Fields } from "./contracts";
import { axes as drives, computeModulators, formatDmnThreshold, personaBudget, predictMergeWindowMs, predictRecallLimit, type RootDrives } from "./dynamics-preview";
import "./config-priors.css";

type Props = { value: Fields; scope: string; onChange: (name: string, value: unknown) => void; locked: string[]; busy: boolean };
const qosFields = [
  ["max_concurrent_requests", "物理并发槽位上限，涵盖前台和后台请求。", 1],
  ["realtime_reserved_slots", "从并发槽位中预留给实时路径。", 0],
  ["preempt_wait_ms", "前台队首等待到这个时间后，可请求让出一个由后台借用的槽位。", 0],
] as const;
const rhythms = {
  "专注克制": { setpoints: { energy:0.64, certainty:0.82, competence:0.80, affiliation:0.48 }, external_energy_floor:0.36, dmn_idle_threshold_ms:300000 },
  "均衡常驻": { setpoints: { energy:0.78, certainty:0.65, competence:0.72, affiliation:0.55 }, external_energy_floor:0.30, dmn_idle_threshold_ms:180000 },
  "敏锐高频": { setpoints: { energy:0.88, certainty:0.54, competence:0.78, affiliation:0.70 }, external_energy_floor:0.22, dmn_idle_threshold_ms:90000 },
};

export function PersonaBudget({ value }: { value?: Fields }) {
  if (!value) return <p className="small-note" role="status">补全 TOML 后可估算静态人设前缀。</p>;
  const { tokens, tone } = personaBudget(value);
  return <section className="parameter-section prefix-budget" aria-label="静态人设前缀预算">
    <header><h3>静态人设前缀</h3><InfoTip label="预算估算方式">估算发送给模型的名称、身份、价值、表达风格与对话示例，包括 JSON 和标签。每个中日韩文字约 1.5 token，其余按 UTF-8 字节估算。</InfoTip></header>
    <Meter color={tone} size="sm" aria-label="静态人设前缀预算" value={Math.min(tokens,500)} maxValue={500} valueLabel={`约 ${tokens} tokens，目标低于 500`}>
      <Meter.Track><Meter.Fill /></Meter.Track>
    </Meter>
    <div className="budget-reading"><strong>约 {tokens} tokens</strong><span>{tone === "success" ? "预算充足" : tone === "warning" ? "接近预算上限" : "超出预算，建议把具体经历移入先验记忆，给短期对话留出空间。"} · 目标 &lt; 500</span></div>
  </section>;
}

function DynamicsPreview({ prior }: { prior: Fields }) {
  const points = record(prior.setpoints);
  if (!drives.every(key => num(points[key]) !== undefined)) return <p className="small-note">补全四维设定点后可显示行为预测。</p>;
  const setpoints = Object.fromEntries(drives.map(key => [key, points[key]])) as RootDrives;
  const scenario = { setpoints, eps_min:num(prior.eps_min) ?? NaN, eps_max:num(prior.eps_max) ?? NaN };
  const floor = num(prior.external_energy_floor);
  const tired = floor === undefined ? undefined : floor + 0.02;
  const rest = computeModulators(setpoints, scenario);
  const fatigued = tired === undefined ? undefined : computeModulators({ ...setpoints, energy: tired }, scenario);
  return <section className="parameter-section" aria-label="稳态行为实时预测"><header><h3>稳态行为实时预测</h3>
    <InfoTip label="预测场景说明">充沛态取四维设定点，疲惫态将精力设为外部感知阈值加 0.02。两种场景均按无情绪扰动估算。接话门槛越高，所需感知越显著。唤醒度越高，合并相邻感知的时间窗越短。</InfoTip></header>
    <dl className="dynamics-readings">
      <div><dt>充沛态接话门槛</dt><dd>{rest.selection_threshold.toFixed(3)}</dd><small>合并窗 {predictMergeWindowMs(rest.arousal)} ms</small></div>
      <div><dt>疲惫态保护门槛</dt><dd>{fatigued?.selection_threshold.toFixed(3) ?? "—"}</dd>
        <small>合并窗 {fatigued ? predictMergeWindowMs(fatigued.arousal) + " ms" : "—"}</small></div>
      <div><dt>常规 L1 召回深度</dt><dd>{predictRecallLimit(rest.resolution_level)} 条</dd></div>
      <div><dt>{prior.motivation ? "自省最短间隔" : "首次静默自省间隔"}</dt><dd>{formatDmnThreshold(num(prior.dmn_idle_threshold_ms) ?? NaN)}</dd></div>
    </dl></section>;
}

function ParameterField({ name, label, hiddenLabel, value, min, max, step, disabled, frozen, onChange }: {
  name: string; label?: string; hiddenLabel?: boolean; value: unknown; min?: number; max?: number; step?: number;
  disabled: boolean; frozen: boolean; onChange: (value: number) => void;
}) {
  return <NumberField fullWidth value={num(value) ?? NaN} minValue={min} maxValue={max} step={step ?? 0.001} formatOptions={{ maximumFractionDigits: 6 }} isReadOnly={frozen} isDisabled={disabled}
    onChange={(number) => { if (Number.isFinite(number)) onChange(number); }}>
    <Label className={hiddenLabel ? "sr-only" : undefined}>{label ?? fieldNames[name] ?? name}{frozen && <LockKeyhole size={12}/>}</Label>
    <NumberField.Group><NumberField.DecrementButton/><NumberField.Input/><NumberField.IncrementButton/></NumberField.Group>
  </NumberField>;
}

function omit(value: Fields, keys: readonly string[]): Fields {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

// Mirrors MotivationConfig::default. Missing fields stay absent until individually edited.
const policyDefaults = {
  drift_offsets: [0, -0.05, 0, -0.1], half_life_seconds: [Math.LN2 / 0.015, 7200, 3600, 14400],
  slow_fatigue_weight: 0, slow_half_life_seconds: 1800, assess_reception: false,
  activity_cost: 0.001, weights: [1, 2, 4, 4], peak_hour: 15, rhythm_amplitude: 0.3,
};
const activities = ["判别", "规划", "表达", "复盘与压缩"];
const compact = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3, useGrouping: false });
function duration(seconds: number) {
  if (!(seconds > 0)) return "需大于零";
  if (seconds < 0.001) return "< 0.001 秒";
  const [amount, suffix] = seconds >= 3600 ? [seconds / 3600, " 小时"] : seconds >= 60 ? [seconds / 60, " 分钟"] : [seconds, " 秒"];
  const rounded = compact.format(amount);
  return (Number(rounded) === amount ? "" : "约 ") + rounded + suffix;
}

// Preserve the native numeric value, including fractional seconds. Keep an unfinished
// sign or decimal local so typing a negative offset never puts a string in the draft.
function ExactField({ label, value, min, max, disabled, frozen, change, error, hiddenLabel }: {
  label: string; value: number; min?: number; max?: number; disabled: boolean; frozen: boolean;
  change: (value: number) => void; error?: string; hiddenLabel?: boolean;
}) {
  const [editing, setEditing] = useState<string>();
  return <TextField fullWidth className="prior-number" isReadOnly={frozen} isDisabled={disabled} isInvalid={!!error}>
    <Label className={hiddenLabel ? "matrix-key sr-only" : undefined}>{label}{frozen && <LockKeyhole size={12}/>}</Label>
    <Input type="number" min={min} max={max} step="any"
      value={editing ?? value}
      onChange={({ currentTarget }) => {
        setEditing(currentTarget.value);
        if (Number.isFinite(currentTarget.valueAsNumber)) change(currentTarget.valueAsNumber);
      }} onBlur={() => setEditing(undefined)} />
    {error && <FieldError>{error}</FieldError>}
  </TextField>;
}

function ScaledField({ label, value, max = 1, step = 0.01, disabled, frozen, change, error }: {
  label: string; value: number; max?: number; step?: number; disabled: boolean; frozen: boolean;
  change: (n: number) => void; error?: string;
}) {
  return <div className="prior-scale">
    <Slider minValue={0} maxValue={max === 24 ? 24 - step : max} step={step} isDisabled={disabled || frozen} value={value}
      formatOptions={max === 1 ? { style: "percent" } : undefined} onChange={n => { if (typeof n === "number") change(n); }}>
      <Label>{label}</Label>
      {max === 1 && <Slider.Output/>}
      <Slider.Track><Slider.Fill/><Slider.Thumb aria-label={label + "滑块"}/></Slider.Track>
    </Slider>
    <ExactField label={label} hiddenLabel value={value} min={0} max={max} disabled={disabled} frozen={frozen} change={change} error={error}/>
  </div>;
}

function RestPoint({ label, ideal, offset, prior }: { label: string; ideal: number; offset: number; prior: Fields }) {
  const low = num(prior.eps_min) ?? 0.02, high = num(prior.eps_max) ?? 0.98;
  const target = Math.max(low, Math.min(high, ideal + offset));
  const invalid = ideal <= low || ideal >= high;
  return <div className="prior-rest">
    <span><strong>{label}</strong><small>静息 {compact.format(target)}</small></span>
    <div className="prior-rail">
      <Meter size="sm" aria-label={label + "设定点与静息值"} value={ideal} maxValue={1}
        valueLabel={"设定点 " + compact.format(ideal) + "，静息 " + compact.format(target)}>
        <Meter.Track><Meter.Fill /></Meter.Track>
      </Meter>
      <i aria-hidden="true" style={{ left: Math.max(0, Math.min(1, target)) * 100 + "%" }} />
    </div>
    {invalid && <small role="alert" className="field-error">设定点应大于 {low} 且小于 {high}</small>}
  </div>;
}

function DailyRhythm({ peak, amplitude, offset }: { peak: number; amplitude: number; offset?: number }) {
  const minutes = Math.round(peak * 60) % 1440;
  const clock = [Math.floor(minutes / 60), minutes % 60].map(x => String(x).padStart(2, "0")).join(":");
  // At zero energy deficit the optional idle opportunity cost multiplier is 1 - A cos(phase).
  const curve = Array.from({ length: 97 }, (_, i) =>
    (i * 5) + "," + (50 - 40 * amplitude * Math.cos((i / 4 - peak) * Math.PI / 12)));
  return <div className="prior-day">
    <div><strong>{amplitude === 0 ? "全天一致" : clock + " 最省力"}</strong>
      <span>{offset === undefined ? "跟随主机时区" : "UTC 偏移 " + offset + " 分钟"}</span></div>
    <svg viewBox="0 0 480 100" preserveAspectRatio="none" aria-hidden="true">
      <polygon points={"0,100 " + curve.join(" ") + " 480,100"} fill="currentColor" opacity=".1"/>
      <path d="M0 50H480" stroke="currentColor" strokeDasharray="3 4" opacity=".5" />
      <polyline points={curve.join(" ")} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
      {amplitude > 0 && <line x1={peak * 20} x2={peak * 20} y1={50 - 40 * amplitude} y2="100" stroke="var(--plot-warm)" strokeWidth="2" vectorEffect="non-scaling-stroke"/>}
    </svg>
    <div aria-hidden="true">{["00", "06", "12", "18", "24"].map(hour => <span key={hour}>{hour}</span>)}</div>
    <p>曲线越高，空闲时主动跟进越省力。精力充足时，全天成本为基准的 {compact.format(1-amplitude)} 至 {compact.format(1+amplitude)} 倍。</p>
  </div>;
}

function CapacityPreview({ qos }: { qos: Fields }) {
  const total = num(qos.max_concurrent_requests), requested = num(qos.realtime_reserved_slots);
  if (!total || requested === undefined || total < 1 || requested < 0) return null;
  const reserved = Math.min(requested, total);
  return <div className="prior-capacity">
    <div className="qos-caption"><strong>共 {total} 个槽位</strong><span>前台预留 {reserved}　共享 {total - reserved}</span></div>
    <CapacityBar total={total} reserved={reserved} />
    {requested > total && <p className="field-error" role="alert">预留数超过总数，实际最多预留 {total} 个槽位。</p>}
    <p className="small-note">前台空闲时，后台请求可以借用预留槽位。并发限制器按启动时的配置分配槽位，修改后需重启实例。</p>
  </div>;
}

type TupleKey = "drift_offsets" | "half_life_seconds" | "weights";
function tuple(motivation: Fields, key: TupleKey) {
  const values = Object.hasOwn(motivation, key) ? items(motivation[key]) : policyDefaults[key];
  return values.length === 4 && values.every((entry): entry is number => num(entry) !== undefined) ? values : undefined;
}

function MotivationEditor({ prior, change, frozen, busy }: {
  prior: Fields; change: (next: Fields) => void; frozen: (path: string) => boolean; busy: boolean;
}) {
  const raw = record(prior.motivation);
  const policy = { ...policyDefaults, ...raw };
  const offsets = tuple(raw, "drift_offsets"), times = tuple(raw, "half_life_seconds"), weights = tuple(raw, "weights");
  const points = record(prior.setpoints);
  const locked = (key: string, index?: number) => frozen("motivation") || frozen("motivation." + key)
    || index !== undefined && frozen("motivation." + key + "." + index);
  const edit = (key: string, next: unknown) => change({ ...prior, motivation: { ...raw, [key]: next } });
  const editTuple = (key: TupleKey, values: number[], index: number, n: number) => edit(key, values.map((v, i) => i === index ? n : v));
  const slow = policy.slow_fatigue_weight, seconds = policy.slow_half_life_seconds;
  const invalidSlow = seconds <= 0 ? "半衰期需大于零" :
    slow > 0 && times && seconds <= times[0] ? "启用慢性疲劳时，需长于精力半衰期" : undefined;
  const peak = policy.peak_hour, amplitude = policy.rhythm_amplitude;
  const validPeak = peak >= 0 && peak < 24, validAmplitude = amplitude >= 0 && amplitude <= 1;
  const remainder = omit(raw, Object.keys(policyDefaults));
  return <>
    {offsets && times ? <div className="prior-grid">
      <div className="prior-row matrix-head" aria-hidden="true"><span>维度与静息值</span><span>设定点</span><span>静息偏移</span><span>半衰期（秒）</span></div>
      {drives.map((drive, i) => <div className="prior-row" key={drive}>
        <RestPoint label={fieldNames[drive]} prior={prior} ideal={num(points[drive]) ?? 0} offset={offsets[i]}/>
        <ParameterField name="setpoints" label={fieldNames[drive] + "设定点"} hiddenLabel
          value={points[drive]} min={0} max={1} disabled={busy} frozen={frozen("setpoints") || frozen("setpoints." + drive)}
          onChange={n => change({ ...prior, setpoints: { ...points, [drive]: n } })} />
        <ExactField label={fieldNames[drive] + "静息偏移"} value={offsets[i]} min={-1} max={1} hiddenLabel
          error={Math.abs(offsets[i]) > 1 ? "偏移应在 −1 到 1 之间" : undefined}
          frozen={locked("drift_offsets", i)} disabled={busy} change={n => editTuple("drift_offsets", offsets, i, n)}/>
        <div className="prior-time"><ExactField label={fieldNames[drive] + "半衰期（秒）"} value={times[i]} min={0} hiddenLabel
          error={times[i] <= 0 ? "半衰期需大于零" : undefined}
          frozen={locked("half_life_seconds", i)} disabled={busy} change={n => editTuple("half_life_seconds", times, i, n)}/>
          {times[i] > 0 && <span className="small-note">{duration(times[i])}</span>}</div>
      </div>)}
    </div> : <p role="alert" className="field-error">请在 Raw TOML 中将静息偏移和半衰期各设为四个数值。</p>}
    <p className="small-note">绿色表示设定点，金色标记表示加上偏移并限制在稳态范围内的静息值。半衰期越短，静息时靠近这一数值越快。</p>
    <div className="prior-policy">
      <div className="prior-cycle">
        {validPeak && validAmplitude && <DailyRhythm peak={peak} amplitude={amplitude} offset={num(raw.utc_offset_minutes)} />}
        <div className="prior-controls">
          <ScaledField label={fieldNames.peak_hour} value={peak} max={24} step={0.25} disabled={busy} frozen={locked("peak_hour")}
            change={n => edit("peak_hour", n)} error={validPeak ? undefined : "请输入 0 到 24 之间的时间，不含 24"}/>
          <ScaledField label={fieldNames.rhythm_amplitude} value={amplitude} disabled={busy} frozen={locked("rhythm_amplitude")}
            change={n => edit("rhythm_amplitude", n)} error={validAmplitude ? undefined : "振幅应在 0 到 1 之间"}/>
        </div>
      </div>
      <div className="prior-slow">
        <ScaledField label={fieldNames.slow_fatigue_weight} value={slow} disabled={busy} frozen={locked("slow_fatigue_weight")}
          error={slow < 0 || slow > 1 ? "权重应在 0 到 1 之间" : undefined} change={n => edit("slow_fatigue_weight", n)}/>
        <div className="prior-time"><ExactField label={fieldNames.slow_half_life_seconds} value={seconds} min={0}
          frozen={locked("slow_half_life_seconds")} disabled={busy} change={n => edit("slow_half_life_seconds", n)} error={invalidSlow}/>
          {seconds > 0 && <span className="small-note">{duration(seconds)}</span>}</div>
        <p className="small-note">{slow === 0 ? "权重为零，精力只按上方的半衰期恢复。" : "部分疲劳会恢复得更慢。权重决定这部分占总消耗的比例。"}</p>
      </div>
    </div>
    <Accordion variant="surface" className="studio-accordion"><Accordion.Item id="motivation"><Accordion.Heading>
      <Accordion.Trigger>活动成本与权重<Accordion.Indicator/></Accordion.Trigger>
    </Accordion.Heading><Accordion.Panel><Accordion.Body><div className="field-group-body">
      <p className="small-note">同样一次活动，权重越高，消耗的精力越多。权重为 0 时不计这项活动成本。</p>
      <ExactField label={fieldNames.activity_cost} value={policy.activity_cost} min={0} max={1}
        error={policy.activity_cost < 0 || policy.activity_cost > 1 ? "单位成本应在 0 到 1 之间" : undefined}
        disabled={busy} frozen={locked("activity_cost")} change={n => edit("activity_cost", n)}/>
      {weights ? <div className="prior-weights">{activities.map((role, i) => <ParameterField key={role}
        name="weights" label={role + "权重"} min={0} max={65535} step={1} value={weights[i]}
        frozen={locked("weights", i)} disabled={busy} onChange={n => editTuple("weights", weights, i, n)}/>)}</div> :
        <p role="alert" className="field-error">请在 Raw TOML 中将活动权重设为四个非负整数。</p>}
      {Object.keys(remainder).length > 0 && <FieldsEditor value={remainder} onChange={edit} scope="persona.dynamics_prior.motivation"
        locked={Object.keys(remainder).filter(key => locked(key))} busy={busy}/>}
    </div></Accordion.Body></Accordion.Panel></Accordion.Item></Accordion>
    <FieldSwitch label={fieldNames.assess_reception} isSelected={policy.assess_reception}
      isDisabled={busy || locked("assess_reception")} onChange={enabled => edit("assess_reception", enabled)}/>
  </>;
}

export function OperationalFields({ value, scope, onChange, locked, busy }: Props) {
  const qos = record(value.qos);
  const system = record(value.system_one);
  const prior = record(value.dynamics_prior);
  const setpoints = record(prior.setpoints);
  const recovery = record(prior.recovery_rates);
  const low = num(system.confidence_low);
  const high = num(system.confidence_high);
  const hasSystem = low !== undefined && high !== undefined && low >= 0 && high <= 1 && low <= high;
  const hasPrior = scope === "persona" && (Object.keys(setpoints).length > 0 || Object.keys(recovery).length > 0);
  const hasMotivation = hasPrior && prior.motivation !== null && typeof prior.motivation === "object" && !Array.isArray(prior.motivation);
  const hasQos = scope === "runtime" && Object.keys(qos).length > 0;
  const hasGate = scope === "runtime" && hasSystem;
  const freeze = (path: string) => isLocked(scope + "." + path, locked);
  const confidenceLocked = freeze("system_one") || freeze("system_one.confidence_low") || freeze("system_one.confidence_high");
  const advanced = { ...value };
  if (hasQos) advanced.qos = omit(qos, qosFields.map(([key]) => key));
  if (hasGate) advanced.system_one = omit(system, ["confidence_low", "confidence_high"]);
  if (hasPrior) advanced.dynamics_prior = omit(prior, ["setpoints", hasMotivation ? "motivation" : "recovery_rates", "dmn_private_only"]);
  for (const group of ["qos", "system_one", "dynamics_prior"]) {
    if (Object.hasOwn(advanced, group) && !Object.keys(record(advanced[group])).length) delete advanced[group];
  }
  const always = scope === "runtime" ? ["schema_version", "sqlite_path"] :
    scope === "persona" ? ["persona_id", "display_name", "identity_summary"] : [];
  const primary = Object.fromEntries(Object.entries(advanced).filter(([key]) => always.includes(key)));
  const extra = omit(advanced, always);

  function editNested(group: string, name: string, next: unknown) {
    onChange(group, { ...record(value[group]), [name]: next });
  }

  return <div className="parameter-sections">
    {hasQos && <section className="parameter-section"><header><h3>QoS 并发与抢占</h3>
      <InfoTip label="并发配额说明">{qosFields.map(([name, help]) => <p key={name}><strong>{fieldNames[name]}</strong> · {help}</p>)}</InfoTip></header>
      <CapacityPreview qos={qos}/>
      <div className="form-flow compact-form studio-numbers">{qosFields.map(([name, , min]) => <ParameterField key={name} name={name}
        value={qos[name]} min={min} step={1} frozen={freeze("qos") || freeze("qos." + name)} disabled={busy}
        onChange={(next) => editNested("qos", name, next)} />)}</div></section>}
    {hasGate && <section className="parameter-section"><header><h3>System 1 置信度区间</h3></header>
      <p className="small-note">低于下限时，注意判别可能需要复核。上限用于判断能否直接执行和保留记忆。拖动两端或输入具体数值。</p>
      <Slider aria-label="System 1 置信度区间" className="confidence-slider" value={[low, high]} minValue={0} maxValue={1} step={0.01}
        isDisabled={busy || confidenceLocked} onChange={(next) => { if (Array.isArray(next)) onChange("system_one", { ...system, confidence_low: next[0], confidence_high: next[1] }); }}>
        <Slider.Track><Slider.Fill /><Slider.Thumb index={0} aria-label="置信度下限滑块" /><Slider.Thumb index={1} aria-label="置信度上限滑块" /></Slider.Track>
      </Slider>
      <div className="form-flow provider-edit-fields"><ParameterField name="confidence_low" value={low} min={0} max={high} step={0.01}
        disabled={busy} frozen={confidenceLocked} onChange={(next) => { if (next >= 0 && next <= high) editNested("system_one", "confidence_low", next); }} />
      <ParameterField name="confidence_high" value={high} min={low} max={1} step={0.01}
        disabled={busy} frozen={confidenceLocked} onChange={(next) => { if (next >= low && next <= 1) editNested("system_one", "confidence_high", next); }} /></div>
    </section>}
    {hasPrior && <section className="parameter-section"><header><h3>四维内稳态先验</h3>
      <InfoTip label="稳态参数说明">{hasMotivation ? "设定点决定理想状态。静息时，各维度逐渐靠近加上偏移后的静息值。经过一个半衰期，与静息值的距离减半。" :
        "当前人格沿用恢复率。设定点是各维度的平衡位置，恢复率决定偏离后回到平衡的速度。"}预设只调整设定点、外部感知精力阈值和自省间隔。</InfoTip></header>
      <div className="wrap-actions" aria-label="稳态节律预设">{Object.entries(rhythms).map(([label, preset]) =>
        <Button key={label} size="sm" variant={prior.external_energy_floor === preset.external_energy_floor &&
          prior.dmn_idle_threshold_ms === preset.dmn_idle_threshold_ms && drives.every(key => setpoints[key] === preset.setpoints[key]) ? "primary" : "outline"}
          isDisabled={busy || ["dynamics_prior", "dynamics_prior.setpoints", ...drives.map(key => "dynamics_prior.setpoints." + key), "dynamics_prior.external_energy_floor", "dynamics_prior.dmn_idle_threshold_ms"].some(freeze)}
          onPress={() => onChange("dynamics_prior", { ...prior, ...preset, setpoints:{ ...setpoints, ...preset.setpoints } })}>{label}</Button>)}</div>
      {hasMotivation ? <MotivationEditor prior={prior} busy={busy} change={next => onChange("dynamics_prior", next)}
        frozen={path => freeze("dynamics_prior") || freeze("dynamics_prior." + path)}/> : <div className="prior-matrix">
        <div className="prior-line prior-head" aria-hidden="true"><span>维度</span><span>设定点</span><span>恢复率</span></div>
        {drives.map((drive) => <div className="prior-line" key={drive}><strong>{fieldNames[drive]}</strong>
          {(["setpoints", "recovery_rates"] as const).map((group) => <ParameterField key={group} name={group} label={fieldNames[drive] + fieldNames[group]} hiddenLabel
            value={group === "setpoints" ? setpoints[drive] : recovery[drive]} min={0} max={group === "setpoints" ? 1 : undefined}
            disabled={busy} frozen={freeze("dynamics_prior") || freeze("dynamics_prior." + group) || freeze("dynamics_prior." + group + "." + drive)}
            onChange={(next) => editNested("dynamics_prior", group, { ...record(prior[group]), [drive]: next })} />)}
        </div>)}
      </div>}
      <FieldSwitch label={fieldNames.dmn_private_only} isSelected={prior.dmn_private_only !== false}
        isDisabled={busy || freeze("dynamics_prior") || freeze("dynamics_prior.dmn_private_only")}
        onChange={enabled => editNested("dynamics_prior", "dmn_private_only", enabled)} />
      <p className="small-note">{hasMotivation ? "达到最短间隔后，PCS 还会考虑目标、精力和交流意愿。" :
        "连续空闲时，自省间隔会逐次翻倍。收到新消息后，该场合恢复首次间隔。"}到期提醒不受此开关影响。</p>
    </section>}
    {hasPrior && <DynamicsPreview prior={prior} />}
    {Object.keys(primary).length > 0 && <section className="parameter-section"><header><h3>{scope === "runtime" ? "基本设置" : "人格档案"}</h3></header>
      <FieldsEditor value={primary} onChange={onChange} scope={scope} locked={locked} busy={busy} />
    </section>}
    {Object.keys(extra).length > 0 && (scope === "seeds" ? <FieldsEditor value={extra} onChange={onChange} scope={scope} locked={locked} busy={busy} /> :
      <Accordion variant="surface" className="studio-accordion"><Accordion.Item id="advanced"><Accordion.Heading><Accordion.Trigger>高级配置<Accordion.Indicator /></Accordion.Trigger></Accordion.Heading>
        <Accordion.Panel><Accordion.Body>
          {hasMotivation && <p className="small-note">恢复率保留给旧版配置。启用动机与节律时，实际按上方的半衰期恢复。</p>}
          <FieldsEditor value={extra} onChange={(name, next) => {
          onChange(name, ["qos", "system_one", "dynamics_prior"].includes(name) ? { ...record(value[name]), ...record(next) } : next);
        }} scope={scope} locked={locked} busy={busy} /></Accordion.Body></Accordion.Panel>
      </Accordion.Item></Accordion>)}
  </div>;
}

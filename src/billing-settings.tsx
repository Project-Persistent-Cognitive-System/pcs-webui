import { Accordion, Button, Chip, Input, Label, Link, Modal, TextField, toast } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { ApiError, str, type Fields } from "./contracts";
import { ProviderMark } from "./provider-mark";
import type { Preset } from "./presets";
import { readRates, saveRates } from "./billing-api";
import { decimalAmount, editRate, parseRate, unitLabels, type Rate, type RateBook } from "./billing-data";
import "./billing-ui.css";

const queryKey = ["pcs", "billing", "rates"];
const statusNames = new Map([
  ["partial", "部分模型可估算"], ["official", "官方费率"], ["provider", "支持扣款回执"],
  ["offline", "离线"], ["custom", "需自定义费率"],
]);

function PricingGuide({ support, presets }: { support: RateBook["support"]; presets: Preset[] }) {
  return <Accordion><Accordion.Item id="sources">
    <Accordion.Heading><Accordion.Trigger>供应商计费支持 · {support.length} 项<Accordion.Indicator /></Accordion.Trigger></Accordion.Heading>
    <Accordion.Panel><Accordion.Body>
      <p className="small-note">以下是 PCS 对各预设的支持范围。实际费用以调用的端点、模型和回执为准。</p>
      {support.map(({preset, status, notes, url}) => {
        const source = url && URL.canParse(url) ? new URL(url) : null;
        return <div className="billing-support" key={preset}>
          <span className="billing-model"><ProviderMark id={preset} />{presets.find(item => item.id === preset)?.title ?? preset}</span>
          <span>{statusNames.get(status) ?? "未知"}</span>
          <span className="small-note">{notes}</span>
          {source?.protocol === "https:" && !source.username && !source.password &&
            <Link href={source.href} target="_blank" rel="noopener noreferrer">来源<ArrowUpRight size={14} /></Link>}
        </div>;
      })}
    </Accordion.Body></Accordion.Panel>
  </Accordion.Item></Accordion>;
}

function Prices({ values, update, disabled }: {
  values: Record<string,string>; update: (values: Record<string,string>) => void; disabled:boolean;
}) {
  return <div className="billing-prices">{Object.entries(unitLabels).map(([key, label]) =>
    <TextField key={key} fullWidth value={values[key] ?? ""} isDisabled={disabled}
      onChange={value => update({...values, [key]:value})}>
      <Label>{key === "audio_seconds" ? label + " / 秒" : key === "cache_write" ? "缓存写入（普通）" : label}</Label>
      <Input inputMode="decimal" placeholder="未设置" />
    </TextField>)}</div>;
}

type Selection = { baseline: RateBook; provider: string; model: string; current?: Rate };
function RateEditor({ token, selected, close, reload }: {
  token: string; selected: Selection; close: () => void; reload: () => void;
}) {
  const { baseline, current } = selected;
  const manual = !selected.model;
  const [provider, setProvider] = useState(selected.provider);
  const [model, setModel] = useState(selected.model);
  const [draft, change] = useState(() => editRate(current));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [removing, setRemoving] = useState(false);
  const client = useQueryClient();
  async function submit() {
    if (saving || conflict) return;
    setError("");
    try {
      const rates = baseline.rates.filter(r => r.provider_id !== provider || r.model_id !== model);
      if (manual && rates.length !== baseline.rates.length) throw new Error("该组合已有自定义费率，请从列表中编辑。");
      if (!removing) rates.push(parseRate(draft, provider, model));
      if (rates.length > 256) throw new Error("费率表最多可设置 256 个模型。");
      setSaving(true);
      const next = await saveRates(token, baseline.revision, rates);
      if (next.revision !== baseline.revision + 1) throw new Error("请刷新并核对费率版本。");
      // Re-read rather than repopulating an authorization-scoped cache after sign-out.
      await client.invalidateQueries({ queryKey });
      toast.success(removing ? "已移除自定义费率" : "费率已保存");
      close();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(true);
      else setError(e instanceof Error ? e.message : "费率保存失败，请刷新后重试。");
    } finally { setSaving(false); }
  }
  return <Modal.Backdrop isOpen isDismissable={!saving} onOpenChange={open => { if (!open && !saving) close(); }}>
    <Modal.Container size="lg"><Modal.Dialog className="billing-dialog">
      <Modal.Header><Modal.Heading>{removing ? "移除自定义费率" : "自定义费率"}{!manual && " · " + model}</Modal.Heading>
        <p className="small-note">{!manual && provider + " · "}费率表版本 {baseline.revision}</p></Modal.Header>
      <Modal.Body className="stack">
        {removing ? <p>移除后，该模型仍优先使用平台扣款回执。无法匹配官方费率时，费用将标为未知。历史记录保持不变。</p> : <>
          {manual && <>
            <p className="small-note">适用于插件专属模型等未发布到 PCS 的目录。请填写回执里的准确标识，同一组合的调用将共享此费率。</p>
            <div className="billing-currency">
              <TextField fullWidth isRequired isDisabled={saving} value={provider} onChange={setProvider}><Label>供应商标识</Label><Input /></TextField>
              <TextField fullWidth isRequired isDisabled={saving} value={model} onChange={setModel}><Label>模型标识</Label><Input /></TextField>
            </div>
          </>}
          <div className="billing-currency">
            <TextField fullWidth isRequired isDisabled={saving} value={draft.currency} onChange={value => change({...draft,currency:value.toUpperCase()})}>
              <Label>币种</Label><Input maxLength={3} placeholder="CNY / USD" /></TextField>
            <TextField fullWidth isRequired isDisabled={saving} value={draft.version} onChange={version => change({...draft,version})}>
              <Label>费率版本</Label><Input placeholder="例如 合同 2026-12" /></TextField>
          </div>
          <section className="stack"><div><h4>基础费率</h4>
            <p className="small-note">单价按每百万 Token 填写，音频时长按秒填写。留空表示未知，明确免费才填 0。</p></div>
            <Prices disabled={saving} values={draft.prices} update={prices => change({...draft,prices})} />
          </section>
          <div className="split-header"><h4>输入阶梯</h4>
            <Button size="sm" variant="secondary" isDisabled={saving || draft.tiers.length >= 16}
              onPress={() => change({...draft,tiers:[...draft.tiers,{threshold:"",prices:{}}]})}><Plus />添加阶梯</Button>
          </div>
          {draft.tiers.length > 0 && <p className="small-note">输入总量超过阈值时，整次调用采用命中的最高阶梯。请填写该档所有单价，空项不沿用基础费率。</p>}
          {draft.tiers.map((tier,i) => {
            const patch = (value: Partial<typeof tier>) => change({...draft,tiers:draft.tiers.map((t,j) => i === j ? {...t,...value} : t)});
            return <section className="billing-tier stack" aria-label={"阶梯 " + (i+1)} key={i}>
              <div className="split-header">
                <TextField isRequired isDisabled={saving} value={tier.threshold} onChange={threshold => patch({threshold})}>
                  <Label>阶梯 {i+1} · 输入超过（Token）</Label><Input inputMode="numeric" /></TextField>
                <Button size="sm" variant="ghost" isDisabled={saving} onPress={() => change({...draft,tiers:draft.tiers.filter((_,j) => i !== j)})}>移除阶梯</Button>
              </div>
              <Prices disabled={saving} values={tier.prices} update={prices => patch({prices})} />
            </section>;
          })}
        </>}
      </Modal.Body>
      <Modal.Footer className="billing-actions">
        {error && <p role="alert" className="field-error w-full">{error}</p>}
        {conflict && <p role="alert" className="w-full">其他窗口已更新费率。请先核对当前输入，再放弃本次修改并加载新版。</p>}
        {current && !removing && !conflict && <Button className="me-auto" variant="danger-soft" isDisabled={saving} onPress={() => {setRemoving(true);setError("");}}>移除费率</Button>}
        <Button variant="ghost" isDisabled={saving} onPress={() => { if (removing) {setRemoving(false);setError("");} else close(); }}>
          {removing ? "返回" : "取消"}</Button>
        {conflict ? <Button onPress={() => {close();reload();}}>放弃并重载</Button> :
          <Button variant={removing ? "danger" : "primary"} onPress={() => void submit()} isPending={saving}>{removing ? "确认移除" : "保存费率"}</Button>}
      </Modal.Footer>
    </Modal.Dialog></Modal.Container>
  </Modal.Backdrop>;
}

function RatePreview({ rate }: { rate:Rate }) {
  const entries = Object.entries(rate.prices).sort(([a],[b]) => Object.keys(unitLabels).indexOf(a) - Object.keys(unitLabels).indexOf(b));
  return <span className="billing-identity">
    <span>{rate.currency} · {entries.slice(0,2).map(([key,value]) =>
      (unitLabels[key] ?? key) + " " + decimalAmount(value) + (key === "audio_seconds" ? "/秒" : "")).join(" · ")}</span>
    <small>{rate.version} · {entries.length} 项单价{rate.tiers?.length ? " · " + rate.tiers.length + " 档阶梯" : ""}</small>
  </span>;
}

export function BillingSettings({ token, providers, models, presets, busy }: {
  token:string; providers:Fields[]; models:Fields[]; presets:Preset[]; busy:boolean;
}) {
  const [selected, select] = useState<Selection>();
  const query = useQuery({queryKey,queryFn:({signal}) => readRates(token,signal),retry:false,gcTime:0,refetchOnWindowFocus:false});
  const { data, error } = query;
  const reload = () => void query.refetch();
  const rows = models.map(m => ({model:str(m.id),provider:str(m.provider),remote:str(m.remote_name)}));
  for (const rate of data?.rates ?? []) {
    if (!rows.some(r => r.model === rate.model_id && r.provider === rate.provider_id)) {
      rows.push({model:rate.model_id,provider:rate.provider_id,remote:"未关联已发布模型"});
    }
  }
  return <section className="billing-settings stack">
    <div className="split-header"><div className="wrap-actions"><h3>模型计费</h3>
      {data && <Chip size="sm" variant="soft"><Chip.Label>费率表版本 {data.revision}</Chip.Label></Chip>}</div>
      <div className="wrap-actions"><Button variant="secondary" size="sm" isPending={query.isFetching} onPress={reload}><RefreshCw />刷新费率</Button>
        {data && !error && <Button size="sm" isDisabled={busy || query.isFetching}
          onPress={() => select({baseline:data,provider:"",model:""})}><Plus />按标识添加</Button>}</div>
    </div>
    {error ? <p role="alert">{error instanceof ApiError && [404,501].includes(error.status) ? "当前 PCS 暂不支持计费设置。" : "读取费率失败，请刷新后重试。"}</p> :
      data && <>
        <p className="small-note">按已发布的供应商与模型匹配。平台扣款回执优先，其次使用自定义或官方费率。单价按每百万 Token 展示，修改只影响后续调用。</p>
        <div>{rows.map(({provider,model,remote}) => {
          const preset = str(providers.find(p => p.id === provider)?.preset);
          const guide = data.support.find(s => s.preset === preset);
          const current = data.rates.find(r => r.provider_id === provider && r.model_id === model);
          return <div className="billing-rate" key={JSON.stringify([provider,model])}>
            <div className="billing-model"><ProviderMark id={preset || provider} />
              <span className="billing-identity"><strong>{model}</strong><small>{provider} · {remote}</small></span>
            </div>
            <Chip size="sm" variant="soft" color={current ? "accent" : "default"}>
              <Chip.Label>{current ? "自定义" : statusNames.get(guide?.status ?? "") ?? "未设置"}</Chip.Label>
            </Chip>
            {current ? <RatePreview rate={current} /> : <p className="small-note">{guide?.notes ?? "缺少可用的计费依据时，费用显示为未知。"}</p>}
            <Button variant="secondary" size="sm" aria-label={(current ? "编辑费率 " : "配置费率 ") + model} isDisabled={busy || query.isFetching}
              onPress={() => select({baseline:data,provider,model,current})}>{current ? "编辑费率" : "配置费率"}</Button>
          </div>;
        })}</div>
        {rows.length === 0 && <p className="empty-copy">发布模型后可在此设置费率。</p>}
        <PricingGuide support={data.support} presets={presets} />
      </>}
    {selected && <RateEditor token={token} selected={selected} close={() => select(undefined)} reload={reload} />}
  </section>;
}

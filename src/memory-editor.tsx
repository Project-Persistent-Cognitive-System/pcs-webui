import { Button, Checkbox, Drawer, Label, SearchField, TextArea, TextField } from "@heroui/react";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { api, ApiError, disclosureNames, disclosureTiers, labelSchema, type DisclosureTier } from "./contracts";
import { Picker } from "./picker";

export const tierEffects: Record<DisclosureTier, string> = {
  shareable: "任何场合的召回都可以放出正文。",
  discretionary: "可信群聊中的召回可以放出正文，由 agent 自行判断是否提及；公开场合最多只知道有这条记录。",
  sealed: "只有原场合能看到正文，其他场合最多只知道有这条记录。",
};
export const sourceNames: Record<string, string> = {
  verified_turn: "核验轮次", self_inferred: "自主推断", seed_lore: "先验记忆", manual: "手动录入",
};
const identifier = z.string().uuid();
const episode = z.object({
  episode_id: identifier, arena_key: z.string(), content: z.string(), entity_ids: z.array(z.string()),
  created_unix_ms: z.number(), valid_until_unix_ms: z.number().nullable(), label: labelSchema,
  previous_id: identifier.nullish(), reason: z.string().nullish(), source_type: z.string().nullish(),
  disclosure: z.enum(disclosureTiers), original_disclosure: z.enum(disclosureTiers).nullish(),
});
const entity = z.object({ entity_id: z.string(), canonical_name: z.string() });
export const graphSchema = z.object({
  episodes: z.array(episode), entities: z.array(entity), next_cursor: z.string().nullable(),
  edges: z.array(z.object({ source: z.string(), target: z.string(), score: z.number().nullish(),
    kind: z.enum(["entity", "revision", "similarity"]) })),
});
export type Episode = z.infer<typeof episode>;
export type Entity = z.infer<typeof entity>;
export type MemoryPage = z.infer<typeof graphSchema>;
export const tierOptions = disclosureTiers.map(key => [key, disclosureNames[key]] as const);
const bytes = (text: string) => new TextEncoder().encode(text.trim()).byteLength;
type Props = {
  arena: string; token: string; entities: Entity[]; original?: Episode; close: () => void;
  saved: (id: string) => void;
};

export function MemoryEditor({ arena, token, entities, original, close, saved }: Props) {
  const [content, setContent] = useState(original?.content ?? "");
  const [reason, setReason] = useState("");
  const [linked, setLinked] = useState(original?.entity_ids ?? []);
  const [tier, setTier] = useState<DisclosureTier>(original?.disclosure ?? "sealed");
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const matches = entities.filter(person => [person.canonical_name, person.entity_id].some(field =>
    field.toLowerCase().includes(filter.toLowerCase().trim())));
  const valid = content.trim() && (!original || reason.trim()) && bytes(content) <= 16384 && bytes(reason) <= 1024 && linked.length <= 64;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    setError("");
    const path = "/memory/episodes" + (original ? "/" + original.episode_id + "/revisions" : "");
    try {
      const receipt = await api(path, {
        token, body: { arena_key: arena, content: content.trim(), entity_ids: linked, disclosure: tier,
          ...(original ? { reason: reason.trim() } : {}) },
        schema: z.object({ episode_id: identifier }),
      });
      saved(receipt.episode_id);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 409 ? "原情景已变更，请先刷新并核对历史版本。" :
        cause instanceof ApiError && cause.status === 422 ? "无法保存，请核对正文、披露级别和当前场域可用的实体。" :
        "未收到保存回执。请先核对记忆列表，再决定是否重试。");
      setSaving(false);
    }
  }
  return <Drawer.Backdrop isOpen onOpenChange={open => { if (!open && !saving) close(); }}>
    <Drawer.Content placement="right"><Drawer.Dialog className="memory-editor">
      {!saving && <Drawer.CloseTrigger aria-label="关闭记忆编辑" />}
      <Drawer.Header><Drawer.Heading>{original ? "修订记忆" : "新增记忆"}</Drawer.Heading>
        <p className="small-note">写入场域 · {arena}</p>
        <p className="small-note">{original ? "原记录将过期并保留历史。修订版不会沿用附件或向量。" :
          "手动记录通过文本和关联实体参与召回，不自动生成向量。"}</p>
      </Drawer.Header>
      <Drawer.Body><form className="stack" id="memory-editor-form" onSubmit={submit}>
        <TextField fullWidth isRequired isDisabled={saving} value={content} onChange={setContent}>
          <Label>情景正文</Label><TextArea rows={6} placeholder="记录发生的事、相关对象和必要背景" />
        </TextField>
        {bytes(content) > 16384 && <p role="alert" className="field-error">正文不能超过 16 KiB。</p>}
        {original && <TextField fullWidth isDisabled={saving} isRequired value={reason} onChange={setReason}>
          <Label>修订原因</Label><TextArea rows={2} placeholder="说明修订依据，方便追溯" /></TextField>}
        {bytes(reason) > 1024 && <p role="alert" className="field-error">修订原因不能超过 1 KiB。</p>}
        <div className="grid gap-1">
          <Picker label="披露级别" value={tier} disabled={saving} options={tierOptions}
            onChange={key => { const next = disclosureTiers.find(t => t === key); if (next) setTier(next); }} />
          <p className="small-note">{tierEffects[tier]}</p>
        </div>
        <fieldset className="grid min-w-0 gap-2"><legend className="mb-2 text-sm font-medium">关联实体 · 已选 {linked.length} / 64</legend>
          {entities.length > 6 && <SearchField value={filter} onChange={setFilter} isDisabled={saving} aria-label="筛选关联实体">
            <SearchField.Group><SearchField.SearchIcon /><SearchField.Input placeholder="按名称或标识查找" /><SearchField.ClearButton /></SearchField.Group>
          </SearchField>}
          <div className="memory-people">{matches.map(({ entity_id: id, canonical_name: name }) => {
            const checked = linked.includes(id);
            return <Checkbox key={id} isSelected={checked} isDisabled={saving || (!checked && linked.length >= 64)}
              onChange={next => setLinked(next ? [...linked, id] : linked.filter(item => item !== id))}>
              <Checkbox.Content className="w-full"><Checkbox.Control><Checkbox.Indicator /></Checkbox.Control>
                <Label>{name} <small>{id}</small></Label></Checkbox.Content>
            </Checkbox>;
          })}</div>
          {!matches.length && <p className="small-note">{entities.length ? "没有匹配的实体。" : "可在实体管理中新建实体。"}</p>}
        </fieldset>
        {error && <p role="alert" className="field-error">{error}</p>}
      </form></Drawer.Body>
      <Drawer.Footer><Button variant="secondary" isDisabled={saving} onPress={close}>取消</Button>
        <Button type="submit" form="memory-editor-form" isDisabled={!valid || saving} isPending={saving}>
          {original ? "提交修订" : "保存记忆"}</Button></Drawer.Footer>
    </Drawer.Dialog></Drawer.Content>
  </Drawer.Backdrop>;
}

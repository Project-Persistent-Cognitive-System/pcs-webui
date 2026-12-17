import { encodeImage, ImageAttachments } from "./image-attachments";
import { MemoryWorkbench } from "./memory-workbench";
import { MemoryAtlas } from "./memory-atlas";
import { entityKey, episodeKey, type Network } from "./memory-network";
import { sourceNames, tierEffects } from "./memory-editor";
import { FieldSwitch } from "./field-switch";
import { Alert, AlertDialog, Drawer, Button, Card, Chip, Input, Label, Meter, SearchField, Link, Tabs, TextArea, TextField } from "@heroui/react";
import { paths } from "./routing";
import { Picker } from "./picker";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Database, LockKeyhole, RefreshCw, Search } from "lucide-react";
import { api, ApiError, disclosureNames, disclosureSourceNames, disclosureTiers, extractErrorMessage, invalidateEpisode, items, labelSchema,
  listMemoryReleases, memoryOverview, memoryRecall, num, perceptIdentities, record, releaseListLimit, releaseNames, setEpisodeDisclosure, str, updateMemoryEntity,
  type Clearance, type DisclosureTier, type EntityUpdate, type Fields, type PerceptIdentity, type Principal, type RecallHit, type RecallRelease,
  type RecallRequest } from "./contracts";
import { clearanceName, dateTime, decimal, InfoTip, LabelChips, MetricCard, PageHeading, SvgMeter } from "./presentation";

const statNames: Record<string, string> = {
  entities: "实体", episodes: "情景记忆", invalidated: "过期情景", valid_episodes: "有效情景记忆",
  arena_count: "场域", public_episodes: "公开情景记忆", private_episodes: "私域情景记忆",
  entity_count: "实体", episode_count: "情景记忆", invalidated_count: "过期情景",
  active_episodes: "有效情景记忆", invalidated_episodes: "过期情景", embedding_dim: "向量维度",
};
function clearance(value: unknown): Clearance | undefined {
  if (typeof value === "string") return value;
  const arena = str(record(value).ArenaScoped);
  if (arena) return { ArenaScoped: arena };
}
function entityName(entity: Fields) { return str(entity.canonical_name ?? entity.name ?? entity.entity_id, "未命名实体"); }
function entityId(entity: Fields) { return str(entity.entity_id ?? entity.id); }
function hitId(hit: Fields) { return str(hit.episode_id ?? hit.id); }
function invalidated(hit: Fields) {
  const until = num(hit.valid_until_unix_ms);
  return num(hit.invalidated_at ?? hit.invalidated_at_unix_ms) ?? (until !== undefined && until <= Date.now() ? until : undefined);
}
function hitEntities(hit: Fields) {
  return items(hit.entity_ids ?? hit.linked_entities ?? hit.entities).map((value) => str(value) || entityId(record(value))).filter(Boolean);
}
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const viewerNames: Record<PerceptIdentity, string> = { PrincipalVerified: "委托人", TrustedPeer: "群内同伴", UntrustedExternal: "外部访客" };
const tierColors = { shareable: "success", discretionary: "warning", sealed: "default" } as const;
const releaseColors = { native: "default", shareable: "success", discretionary: "warning", pointer: "default" } as const;
type TierChange = { id: string; from: DisclosureTier; to: DisclosureTier };

function ReleaseChip({ release }: { release: RecallRelease }) {
  return <Chip size="sm" variant="soft" color={releaseColors[release]} className="release-chip" data-release={release}>
    {release === "pointer" && <LockKeyhole aria-hidden="true" />}<Chip.Label>{releaseNames[release]}</Chip.Label></Chip>;
}
const texts = (value: unknown) => items(value).filter((item): item is string => typeof item === "string");

function profileFacets(entity: Fields): Fields[] {
  const source = entity.scoped_facets ?? entity.facets;
  return Array.isArray(source) ? source.map(record) :
    Object.entries(record(source)).map(([scope, value]) => ({ clearance: scope, ...record(value) }));
}
function facetScope(facet: Fields) {
  return clearance(facet.confidentiality ?? facet.clearance ?? facet.scope);
}
function scopeKey(scope: Clearance | undefined) {
  return typeof scope === "object" ? "ArenaScoped:" + scope.ArenaScoped : scope;
}
function correctionError(error: unknown) {
  if (error instanceof ApiError && error.status === 409 && !extractErrorMessage(error.detail))
    return "该硬锚点已被其他实体占用（409）";
  return error instanceof Error ? error.message : "记忆纠偏失败";
}

type FacetDraft = { confidentiality: Clearance; trust: string; warmth: string; facet_summary: string };
function facetDraft(facet: Fields): FacetDraft[] {
  const confidentiality = facetScope(facet);
  if (confidentiality !== "Public" && confidentiality !== "PrincipalPrivate" && typeof confidentiality !== "object") return [];
  return [{ confidentiality, trust: String(num(facet.trust) ?? ""), warmth: String(num(facet.warmth) ?? ""),
    facet_summary: str(facet.facet_summary ?? facet.summary) }];
}

function ProfileEditor({ entity, full, existingIds, busy, onCancel, onSave }: {
  entity: Fields; full: Fields; existingIds?: Set<string>; busy: boolean; onCancel: () => void;
  onSave: (id: string, update: EntityUpdate) => Promise<void>;
}) {
  const creating = existingIds !== undefined;
  const [id, setId] = useState(entityId(entity));
  const [name, setName] = useState(creating ? "" : entityName(entity));
  const [aliases, setAliases] = useState(texts(entity.aliases).join("\n"));
  const [anchors, setAnchors] = useState(() => Object.entries(record(full.hard_anchors)).map(([platform, anchor]) => ({ platform, anchor: str(anchor) })));
  const [profile, setProfile] = useState(str(entity.public_profile ?? entity.public_impression));
  const [baseline, setBaseline] = useState(str(full.baseline_style ?? entity.baseline_style));
  const [facets, setFacets] = useState(() => profileFacets(entity).flatMap(facetDraft));
  const [originalScopes] = useState(() => new Set(facets.map(facet => scopeKey(facet.confidentiality))));
  const hidden = profileFacets(full).flatMap(facetDraft).filter(facet => !originalScopes.has(scopeKey(facet.confidentiality)));
  const usedScopes = new Set([...hidden, ...facets].map(facet => scopeKey(facet.confidentiality)));
  const options = [["Public","公开"],["PrincipalPrivate","管理员私域"],["ArenaScoped","指定场域"]].filter(([key]) => !usedScopes.has(key));
  const [choice, setChoice] = useState("");
  const [arena, setArena] = useState("");
  const kind = options.some(([key]) => key === choice) ? choice : options[0][0];
  const scope: Clearance = kind === "ArenaScoped" ? {ArenaScoped:arena.trim()} : kind;
  const canAdd = (kind !== "ArenaScoped" || Boolean(arena.trim())) && !usedScopes.has(scopeKey(scope));
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (creating) {
      if (!id || /[\s\p{Cc}]/u.test(id)) { setError("实体标识不能为空或包含空白、控制字符。"); return; }
      if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._~-]*$/.test(id) || id.includes("..")) {
        setError("请输入网关可用的标识，例如 contact-01。可用英文字母、数字、下划线和连字符，也可在中间使用点或波浪号，不能包含连续的点。"); return;
      }
      if (existingIds.has(id)) { setError("实体标识已存在，请从画像卡片编辑。"); return; }
    }
    if (!name.trim()) { setError("请输入实体名称。"); return; }
    const entries = anchors.map(({ platform, anchor }) => [platform.trim(), anchor.trim()] as const);
    if (entries.some(([platform, anchor]) => !platform || !anchor)) { setError("每条硬锚点都需要填写平台和锚点。"); return; }
    if (new Set(entries.map(([platform]) => platform)).size !== entries.length) { setError("每个平台只能填写一个硬锚点。"); return; }
    // Preserve scopes outside the opening projection, including after a visible facet is removed.
    const values = [...facets, ...hidden];
    const validRating = (value: string) => Boolean(value.trim()) && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= 1;
    if (values.some(({ trust, warmth }) => !validRating(trust) || !validRating(warmth))) {
      setError("每个分片的信任与温暖都必须是 [-1, 1] 内的有限数值。"); return;
    }
    try {
      await onSave(id, {
        canonical_name: name.trim(), aliases: [...new Set(aliases.split(/\r?\n/u).map((alias) => alias.trim()).filter(Boolean))],
        hard_anchors: Object.fromEntries(entries), public_profile: profile.trim(), baseline_style: baseline.trim(),
        scoped_facets: values.map((facet) => ({ ...facet, trust: Number(facet.trust), warmth: Number(facet.warmth) })),
      });
    } catch (failure) { setError(correctionError(failure)); }
  }

  return <form noValidate onSubmit={save} className="stack" aria-label={creating ? "新建实体" : "编辑实体与分片"}>
    {creating && <TextField fullWidth className="form-field" isRequired isDisabled={busy}><Label>实体标识</Label><Input value={id} placeholder="contact-01" onChange={event => setId(event.target.value)} /></TextField>}
    <TextField fullWidth className="form-field" isRequired isDisabled={busy}><Label>实体名称</Label><Input value={name} onChange={(event) => setName(event.target.value)} /></TextField>
    <TextField fullWidth className="form-field" isDisabled={busy}><Label>别名（每行一个）</Label><TextArea rows={2} value={aliases} onChange={(event) => setAliases(event.target.value)} /></TextField>
    <section className="stack" aria-label="硬锚点">
      <div className="section-title"><h3>硬锚点</h3><Button type="button" size="sm" variant="outline" isDisabled={busy}
        onPress={() => setAnchors((rows) => [...rows, { platform: "", anchor: "" }])}>添加锚点</Button></div>
      {anchors.map(({ platform, anchor }, index) => <div key={index} className="form-flow">
        <TextField fullWidth className="form-field" isDisabled={busy}><Label>平台 {index + 1}</Label><Input value={platform} placeholder="platform_b"
          onChange={(event) => setAnchors((rows) => rows.map((row, i) => i === index ? { ...row, platform: event.target.value } : row))} /></TextField>
        <TextField fullWidth className="form-field" isDisabled={busy}><Label>锚点 {index + 1}</Label><Input value={anchor} placeholder="platform_b:visitor_1"
          onChange={(event) => setAnchors((rows) => rows.map((row, i) => i === index ? { ...row, anchor: event.target.value } : row))} /></TextField>
        <Button type="button" size="sm" variant="ghost" aria-label={"移除锚点 " + (index + 1)} isDisabled={busy}
          onPress={() => setAnchors((rows) => rows.filter((_, i) => index !== i))}>移除</Button>
      </div>)}
    </section>
    <TextField fullWidth className="form-field" isDisabled={busy}><Label>公开画像</Label><TextArea rows={3} value={profile} onChange={(event) => setProfile(event.target.value)} /></TextField>
    <TextField fullWidth className="form-field" isDisabled={busy}><Label>表达基准</Label><TextArea rows={2} value={baseline} onChange={event => setBaseline(event.target.value)} /></TextField>
    <h3>可见画像分片 · {facets.length}</h3>
    {facets.map((facet, index) => <fieldset className="facet-row stack" key={scopeKey(facet.confidentiality)} disabled={busy}>
      <legend>{clearanceName(facet.confidentiality)}</legend>
      <div className="profile-metrics">{(["trust", "warmth"] as const).map((field) => <TextField fullWidth className="form-field" key={field} isDisabled={busy}><Label>{field === "trust" ? "信任" : "温暖"} [-1, 1]</Label><Input type="number" min={-1} max={1} step="any" value={facet[field]}
          onChange={(event) => setFacets((rows) => rows.map((row, i) => i === index ? { ...row, [field]: event.target.value } : row))} /></TextField>)}</div>
      <TextField fullWidth className="form-field" isDisabled={busy}><Label>分片描述</Label><TextArea rows={2} value={facet.facet_summary}
        onChange={(event) => setFacets((rows) => rows.map((row, i) => i === index ? { ...row, facet_summary: event.target.value } : row))} /></TextField>
      <Button type="button" variant="ghost" size="sm" aria-label={"移除分片 " + clearanceName(facet.confidentiality)} isDisabled={busy}
        onPress={() => setFacets(rows => rows.filter((_, i) => i !== index))}>移除分片</Button>
    </fieldset>)}
    <div className="form-flow">
      <Picker label="新分片密级" value={kind} options={options.map(([key, label]) => [key, label])} onChange={setChoice} disabled={busy} />
      {kind === "ArenaScoped" && <TextField fullWidth className="form-field" isDisabled={busy}><Label>分片场域标识</Label><Input value={arena} onChange={event => setArena(event.target.value)} /></TextField>}
      <Button type="button" variant="outline" isDisabled={busy || !canAdd} onPress={() => {
        setFacets(rows => [...rows, {confidentiality:scope, trust:"0", warmth:"0", facet_summary:""}]); setArena("");
      }}>添加分片</Button>
    </div>
    {error && <p className="error-list" role="alert">{error}</p>}
    <div className="wrap-actions">
      <Button type="submit" isDisabled={busy}>{busy ? "正在保存…" : creating ? "创建实体" : "保存实体与分片"}</Button>
      <Button type="button" variant="secondary" isDisabled={busy} onPress={onCancel}>取消编辑</Button>
    </div>
  </form>;
}

function Profile({ entity, full, busy, onSave }: {
  entity: Fields; full?: Fields; busy: boolean; onSave: (id: string, update: EntityUpdate) => Promise<string>;
}) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const facets = profileFacets(entity);
  const publicFacet = facets.find((facet) => (facet.clearance ?? facet.scope ?? facet.confidentiality) === "Public");
  const trust = num(entity.trust ?? publicFacet?.trust);
  const warmth = num(entity.warmth ?? publicFacet?.warmth);
  const alias = texts(entity.aliases);
  const name = entityName(entity);
  const impression = str(entity.public_profile ?? entity.public_impression);
  return <Card className="profile-card">
    <Card.Header><div className="profile-heading"><span className="profile-avatar" aria-hidden="true">{Array.from(name)[0]}</span>
      <div><Card.Title>{name}</Card.Title><Card.Description>{alias.join(" · ") || entityId(entity)}</Card.Description></div></div></Card.Header>
    <Card.Content className="stack">
      {impression && <p className="profile-impression">{impression}</p>}
      <div className="profile-metrics">
        <div><span>信任</span><strong>{trust === undefined ? "—" : decimal.format(trust)}</strong><SvgMeter value={trust} bipolar /></div>
        <div><span>温暖</span><strong>{warmth === undefined ? "—" : decimal.format(warmth)}</strong><SvgMeter value={warmth} tone="peach" bipolar /></div>
      </div>
    </Card.Content>
    <Card.Footer><Drawer isOpen={open} onOpenChange={(next) => {
      if (!next && busy) return;
      setOpen(next); if (!next) { setEditing(false); setFeedback(""); }
    }}>
      <Button size="sm" variant="ghost" className="profile-open" aria-label={name + "的画像详情"}>
        可见画像分片 · {facets.length}<ArrowUpRight size={16} /></Button>
      <Drawer.Backdrop><Drawer.Content placement="right"><Drawer.Dialog className="profile-detail">
        <Drawer.CloseTrigger aria-label="关闭画像详情" /><Drawer.Header><Drawer.Heading>{name}</Drawer.Heading>
          {alias.length > 0 && <p className="small-note">{alias.join(" · ")}</p>}
        </Drawer.Header>
        <Drawer.Body>{editing && full ? <ProfileEditor entity={entity} full={full} busy={busy} onCancel={() => setEditing(false)}
          onSave={async (id, update) => { setFeedback(await onSave(id, update)); setEditing(false); }} /> : <>
          {feedback && <p role="status">{feedback}</p>}
          {impression && <p>{impression}</p>}
          {str(entity.baseline_style ?? full?.baseline_style).trim() && <dl><dt>表达基准</dt><dd>{str(entity.baseline_style ?? full?.baseline_style)}</dd></dl>}
          {full && <Button size="sm" variant="outline" className="justify-self-start" isDisabled={busy}
            onPress={() => { setFeedback(""); setEditing(true); }}>编辑实体与分片</Button>}
          <h3>可见画像分片 · {facets.length}</h3>
          {facets.map((facet, index) => <section className="facet-row" key={index}>
            <header><Chip size="sm" variant="soft"><LockKeyhole aria-hidden="true" /><Chip.Label>{clearanceName(clearance(facet.clearance ?? facet.scope ?? facet.confidentiality))}</Chip.Label></Chip>
              {num(facet.updated_unix_ms) !== undefined && <time>{dateTime(num(facet.updated_unix_ms))}</time>}</header>
            <p>{str(facet.facet_summary ?? facet.summary)}</p>
            <dl>{(["trust", "warmth"] as const).map((key) => <div key={key}><dt>{key === "trust" ? "信任" : "温暖"}</dt>
              <dd>{num(facet[key]) === undefined ? "—" : decimal.format(num(facet[key])!)}</dd></div>)}</dl>
          </section>)}
          {!facets.length && <p className="empty-copy">当前没有可见分片。</p>}
        </>}</Drawer.Body>
      </Drawer.Dialog></Drawer.Content></Drawer.Backdrop>
    </Drawer></Card.Footer>
  </Card>;
}

function Episode({ hit, busy, agentView, onInvalidate, onDisclosure }: {
  hit: RecallHit; busy: boolean; agentView: boolean; onInvalidate: (id: string) => void; onDisclosure?: (change: TierChange) => void;
}) {
  const label = labelSchema.safeParse(hit.label ?? { integrity: hit.integrity, confidentiality: hit.confidentiality });
  const ended = invalidated(hit);
  const score = num(hit.score);
  const ppr = num(hit.ppr_score ?? hit.ppr);
  const source = str(hit.source_type ?? hit.source);
  const accesses = num(hit.access_count);
  const id = hitId(hit);
  const live = ended === undefined && uuid.test(id);
  const tier = hit.disclosure;
  const decidedBy = hit.disclosure_decided_by;
  // MC-1 §5: a pointer only proves that a record exists, so its content and ranking stay hidden.
  const pointer = hit.release === "pointer";
  const releasedFrom = hit.released_from ?? undefined;
  return <article className="episode" data-release={hit.release}>
    <div className="section-title"><strong>{str(hit.title) || id || "召回情景"}</strong>
      <div className="wrap-actions">{agentView && hit.release && <ReleaseChip release={hit.release} />}
        {!pointer && score !== undefined && <Chip size="sm" variant="soft"><Chip.Label>总分 {decimal.format(score)}</Chip.Label></Chip>}
        {!pointer && ppr !== undefined && <Chip size="sm" variant="soft" className="ppr-chip"><Chip.Label>PPR {decimal.format(ppr)}</Chip.Label></Chip>}
        <Chip size="sm" variant="soft" className={ended !== undefined ? "invalidated-chip" : undefined}><Chip.Label>{ended !== undefined ? "已过期" : "未标记过期"}</Chip.Label></Chip></div></div>
    {!pointer && score !== undefined && <Meter value={score} maxValue={Math.max(1, score)} aria-label="召回相关度" size="sm"><Meter.Track><Meter.Fill /></Meter.Track></Meter>}
    {pointer ? <p className="sealed-copy">内容未获授权透露</p> : <p>{str(hit.content ?? hit.summary, "此条情景记忆未返回正文。")}</p>}
    <div className="wrap-actions">{label.success && <LabelChips label={label.data} />}
      {tier && <span className="disclosure-tier"><Chip size="sm" variant="soft" color={tierColors[tier]} className="tier-chip" data-tier={tier}>
        {tier === "sealed" && <LockKeyhole aria-hidden="true" />}<Chip.Label>{disclosureNames[tier]}</Chip.Label></Chip>
        {decidedBy && <small title="披露级别的判定来源">判定 · {disclosureSourceNames[decidedBy]}</small>}</span>}</div>
    <div className="episode-times">
      <span title="记录时间">记录 {dateTime(num(hit.created_unix_ms ?? hit.created_at))}</span>
      {num(hit.valid_from_unix_ms ?? hit.valid_from) !== undefined && <span title="生效时间">生效 {dateTime(num(hit.valid_from_unix_ms ?? hit.valid_from))}</span>}{ended !== undefined && <span title="过期时间">过期 {dateTime(ended)}</span>}
      {source && <span>来源 {Object.hasOwn(sourceNames, source) ? sourceNames[source] : source}</span>}
      {hit.arena_key && <span>原场域 {hit.arena_key}</span>}
      {releasedFrom && <span>放行自 {clearanceName(releasedFrom)}</span>}
      {accesses !== undefined && <span>访问 {accesses} 次</span>}
    </div>
    {live && !pointer && <div className="wrap-actions episode-actions">
      {onDisclosure && tier && <Picker label="披露级别" value={tier} disabled={busy} options={disclosureTiers.map((key) => [key, disclosureNames[key]])}
        onChange={(key) => { const to = disclosureTiers.find((item) => item === key); if (to && to !== tier) onDisclosure({ id, from: tier, to }); }} />}
      <Button size="sm" variant="outline" isDisabled={busy} onPress={() => onInvalidate(id)}>标记过期</Button>
    </div>}
  </article>;
}

function ReleaseLog({ token }: { token: string }) {
  const log = useQuery({
    queryKey: ["pcs", "memory", "releases"],
    queryFn: ({ signal }) => listMemoryReleases(token, signal),
    retry: false,
  });
  const rows = log.data?.releases ?? [];
  return <Card>
    <Card.Header className="split-header"><div><Card.Title>跨场合调取记录</Card.Title><Card.Description>最近 {releaseListLimit} 条 · 按时间倒序</Card.Description></div>
      <div className="wrap-actions"><InfoTip label="调取记录说明">agent 在对话中把更私密场合的记忆放行到当前场域时记录一条，只透露存在的指针也会记录。召回调试与 agent 视角检查不会产生记录。</InfoTip>
        <Button size="sm" variant="outline" isDisabled={log.isFetching} onPress={() => void log.refetch()}><RefreshCw data-icon="inline-start" />刷新记录</Button></div>
    </Card.Header>
    <Card.Content>
      {log.isError && <p className="error-list" role="alert">{log.error.message}</p>}
      {log.isSuccess && !rows.length && <p className="empty-copy">暂无跨场合调取记录。</p>}
      {rows.length > 0 && <ol className="release-list" aria-label="跨场合调取记录列表">{rows.map((row) => <li className="release-row" key={row.release_id}>
        <div className="section-title"><span className="wrap-actions"><ReleaseChip release={row.release} /><span>调取场域 <code>{row.viewer_arena_key}</code></span></span>
          <time className="small-note">{dateTime(row.released_unix_ms)}</time></div>
        <p>{row.content_preview || "此条情景记忆未返回正文。"}</p>
        <div className="wrap-actions"><LabelChips label={row.label} /><code className="small-note">{row.episode_id}</code></div>
      </li>)}</ol>}
    </Card.Content>
  </Card>;
}

function RecallGraph({ hits, entities, selected, onSelect }: {
  hits: RecallHit[]; entities: Fields[]; selected: string; onSelect: (id: string) => void;
}) {
  const [picked, setPicked] = useState("");
  const shown = hits.filter(hit => hit.release !== "pointer" && hitId(hit));
  const targets = new Set(shown.flatMap(hitEntities));
  const people = entities.filter(entity => targets.has(entityId(entity)));
  const graph: Network = {
    nodes: [
      ...people.map(person => ({ key: entityKey(entityId(person)), text: entityName(person), kind: "entity" as const })),
      ...shown.map(hit => ({ key: episodeKey(hitId(hit)), kind: "episode" as const, expired: invalidated(hit) != null,
        text: (hit.ppr_score == null ? "" : "PPR " + decimal.format(hit.ppr_score) + " · ") + str(hit.content, hitId(hit)) })),
    ],
    edges: shown.flatMap(hit => hitEntities(hit).map(id => ({ from: episodeKey(hitId(hit)), to: entityKey(id), kind: "entity" as const }))),
  };
  return <MemoryAtlas compact graph={graph} selected={selected ? entityKey(selected) : picked}
    select={key => { if (key.startsWith("episode/")) { onSelect(""); setPicked(key); } else setPicked(""); }}
    onEntity={onSelect} />;
}

export function Memory({ token, principal, mock }: { token: string; principal?: Principal; mock?: boolean }) {
  const client = useQueryClient();
  const [view, setView] = useState("graph");
  const [entityTerm, setEntityTerm] = useState("");
  const [arena, setArena] = useState("");
  const [query, setQuery] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [readError, setReadError] = useState("");
  const [requestId, setRequestId] = useState("");
  const [limit, setLimit] = useState(12);
  const [withInvalidated, setWithInvalidated] = useState(false);
  const [agentView, setAgentView] = useState(false);
  const [viewer, setViewer] = useState<PerceptIdentity>("TrustedPeer");
  const [tierChange, setTierChange] = useState<TierChange>();
  const [request, setRequest] = useState<RecallRequest>();
  const [entityFilter, setEntityFilter] = useState("");
  const [confirmation, setConfirmation] = useState<{ id: string; afterExpire?: () => void }>();
  const [correcting, setCorrecting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [correction, setCorrection] = useState<{ ok: boolean; text: string }>();
  const authorized = Boolean(principal);
  const overview = useQuery({
    queryKey: ["pcs", "memory"],
    queryFn: ({ signal }) => api("/memory/overview", { schema: memoryOverview, signal, token }),
    enabled: authorized, retry: false,
  });
  const overviewData = authorized ? overview.data : undefined;
  const arenas = overviewData?.arenas ?? principal?.contexts ?? [];
  const active = arenas.find((item) => item.arena_key === arena) ?? arenas[0];
  const arenaKey = active?.arena_key;
  const submitted = request?.arena_key === arenaKey ? request : undefined;
  const recallQuery = useQuery({
    queryKey: ["pcs", "memory", "recall", requestId],
    gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: ({ signal }) => api("/memory/recall", { schema: memoryRecall, signal, token, body: submitted }),
    enabled: authorized && Boolean(submitted), retry: false,
  });
  const result = authorized && submitted ? recallQuery.data : undefined;
  const busy = correcting || preparing || recallQuery.isFetching;
  const profiles = view === "entities" ? (overviewData?.entities ?? []).filter(entity =>
    [entityName(entity), entityId(entity), ...texts(entity.aliases)].some(value =>
      value.toLowerCase().includes(entityTerm.trim().toLowerCase()))) : result?.entities ?? [];
  const fullProfiles = new Map(overviewData?.entities.map((entity) => [entityId(entity), entity]));
  const activated = result?.activated_entities ?? [];
  const activeFilter = entityFilter && (activated.some((item) => item.entity_id === entityFilter) ||
    result?.hits.some((hit) => hitEntities(hit).includes(entityFilter))) ? entityFilter : "";
  const hits = activeFilter ? result?.hits.filter((hit) => hitEntities(hit).includes(activeFilter)) ?? [] : result?.hits ?? [];
  const filterName = activated.find((item) => item.entity_id === activeFilter)?.canonical_name ??
    entityName(profiles.find((item) => entityId(item) === activeFilter) ?? { entity_id: activeFilter });
  const tierCounts = overviewData?.stats.disclosure_counts;
  const agentResult = Boolean(submitted?.as_agent);

  async function recall(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !arenaKey || (!query.trim() && !images.length) || !authorized) return;
    setReadError("");
    setPreparing(true);
    try {
      const attachments = await Promise.all(images.map(encodeImage));
      const next: RecallRequest = { arena_key: arenaKey, query: query.trim(), limit, include_invalidated: withInvalidated,
        ...(attachments.length ? { attachments } : {}),
        ...(agentView ? { as_agent: true, viewer_integrity: viewer } : {}) };
      setEntityFilter("");
      setRequestId(crypto.randomUUID());
      setRequest(next);
    } catch { setReadError("图片读取失败，请重新选择。"); }
    finally { setPreparing(false); }
  }

  async function correct(action: (() => Promise<unknown>) | null, success: string, refreshGraph = Boolean(action)) {
    setCorrecting(true);
    setCorrection(undefined);
    try {
      await action?.();
      const reads = await Promise.allSettled([overview.refetch({ throwOnError: true }),
        // A revised/expired focal row is no longer a valid query. Its replacement loads on selection.
        ...(refreshGraph ? [client.invalidateQueries({ queryKey: ["pcs", "memory", "graph"] }, { throwOnError: true })] : []),
        ...(submitted ? [recallQuery.refetch({ throwOnError: true })] : [])]);
      const failed = reads.some((read) => read.status === "rejected");
      const text = failed ? success + " 但读回失败，请刷新后核对。" : success;
      setCorrection({ ok: !failed, text });
      return text;
    } finally { setCorrecting(false); }
  }

  function expire({ id, afterExpire }: { id: string; afterExpire?: () => void }) {
    setConfirmation(undefined);
    void correct(async () => { await invalidateEpisode(id, token); afterExpire?.(); }, "情景已标记过期。", !afterExpire)
      .catch((error) => setCorrection({ ok: false, text: correctionError(error) }));
  }

  function changeTier({ id, to }: TierChange) {
    setTierChange(undefined);
    void correct(() => setEpisodeDisclosure(id, to, token), "披露级别已调整为「" + disclosureNames[to] + "」。")
      .catch((error) => setCorrection({ ok: false, text: correctionError(error) }));
  }

  return <>
    <PageHeading title="记忆与实体" description={overviewData ?
      [overviewData.entities.length + " 个实体", overviewData.stats.valid_episodes != null && overviewData.stats.valid_episodes + " 条有效情景",
        overviewData.stats.embedding_dim != null && overviewData.stats.embedding_dim + " 维向量"].filter(Boolean).join(" · ") : undefined}
      action={authorized && <div className="memory-heading"><Tabs selectedKey={view} onSelectionChange={key => { setView(String(key)); setCorrection(undefined); }}>
        <Tabs.ListContainer><Tabs.List aria-label="记忆视图">
          <Tabs.Tab id="graph">记忆星图<Tabs.Indicator /></Tabs.Tab>
          <Tabs.Tab id="episodes">记忆管理<Tabs.Indicator /></Tabs.Tab>
          <Tabs.Tab id="entities">实体管理<Tabs.Indicator /></Tabs.Tab>
          <Tabs.Tab id="recall">召回与审计<Tabs.Indicator /></Tabs.Tab>
        </Tabs.List></Tabs.ListContainer>
      </Tabs></div>} />
    {!principal && <Alert><Alert.Indicator><LockKeyhole /></Alert.Indicator><Alert.Content><Alert.Title>需要控制令牌</Alert.Title><Alert.Description><Link href={paths.settings}>打开令牌设置</Link></Alert.Description></Alert.Content></Alert>}
    {principal && overview.isError && <Alert status="danger"><Alert.Indicator><Database /></Alert.Indicator><Alert.Content><Alert.Title>记忆概览暂不可用</Alert.Title><Alert.Description>{overview.error.message}</Alert.Description></Alert.Content></Alert>}
    {overviewData?.stats.offline_database === true && <Alert status="warning">
      <Alert.Indicator><Database /></Alert.Indicator><Alert.Content><Alert.Title>正在使用隔离的离线向量库</Alert.Title>
        <Alert.Description>当前实例使用 <code>{".offline-" + (overviewData.stats.embedding_dim ?? "<dim>")}</code> 分库。请核对启动模式与嵌入凭证，切回主向量库需要重新启动。</Alert.Description>
      </Alert.Content>
    </Alert>}
    {correction && <Alert status={correction.ok ? "success" : "warning"} role={correction.ok ? "status" : "alert"}>
      <Alert.Indicator /><Alert.Content><Alert.Title>{correction.text}</Alert.Title></Alert.Content></Alert>}
    {authorized && overviewData && (view === "graph" || view === "episodes") && <MemoryWorkbench
      token={token} mock={mock} mode={view} arenas={arenas} busy={busy} onDisclosure={setTierChange} onInvalidate={(id, afterExpire) => setConfirmation({ id, afterExpire })}
      entities={overviewData.entities.filter(entityId).map(entity => ({ entity_id: entityId(entity), canonical_name: entityName(entity) }))}
      onSaved={revised => { void correct(null, revised ? "已提交修订，原情景已过期。" : "记忆已保存。"); }} />}
    {(!authorized || view === "recall") && <>
    <Card>
      <Card.Header className="split-header"><Card.Title>召回调试</Card.Title><InfoTip label="召回范围说明">仅返回所选场域密级可见的记忆。开启 agent 视角后，按披露分级预览 agent 在该场域面对所选对方时能看到的内容；检查不写访问统计，也不写调取记录。</InfoTip></Card.Header>
      <Card.Content>
        <form className="recall-form" onSubmit={recall}>
          <div className="recall-query">
            <SearchField value={query} isDisabled={!principal || busy} onChange={setQuery}><Label>检索内容</Label><SearchField.Group><SearchField.SearchIcon/><SearchField.Input placeholder="检索运行笔记"/><SearchField.ClearButton/></SearchField.Group></SearchField>
            <Picker label="召回场域" value={arenaKey ?? ""} disabled={!principal || busy || !arenas.length} options={arenas.map((a) => [a.arena_key, a.arena_key])}
              onChange={(key) => { setArena(key); setRequest(undefined); setImages([]); setReadError(""); setEntityFilter(""); }} />
            <TextField fullWidth className="form-field" isDisabled={!principal || busy}><Label>结果上限</Label><Input type="number" min="1" max="100" value={limit} onChange={(event) => { if (Number.isFinite(event.target.valueAsNumber)) setLimit(event.target.valueAsNumber); }} /></TextField>
          </div>
          <div className="recall-options">
            <FieldSwitch label="包含已过期" isSelected={withInvalidated} isDisabled={!principal || busy} onChange={setWithInvalidated} />
            {principal && <FieldSwitch label="以 agent 视角查看" isSelected={agentView} isDisabled={busy} onChange={setAgentView} />}
            {principal && agentView && <Picker label="对方完整性" value={viewer} disabled={busy} options={perceptIdentities.map((key) => [key, viewerNames[key]])}
              onChange={(key) => { const next = perceptIdentities.find((item) => item === key); if (next) setViewer(next); }} />}
            {principal && <ImageAttachments files={images} onChange={setImages} disabled={busy} key={arenaKey} />}
            <Button type="submit" isDisabled={!principal || busy || !arenaKey || (!query.trim() && !images.length)}><Search data-icon="inline-start" />召回</Button>
          </div>
        </form>
        {readError && <p className="field-error" role="alert">{readError}</p>}
        {submitted && recallQuery.isError && <p className="error-list" role="alert">{recallQuery.error.message}</p>}
      </Card.Content>
    </Card>
    <div className="memory-totals">
    {overviewData && <div className="stats-grid">
      {Object.entries(overviewData.stats).filter(([key, value]) => typeof value === "number" &&
        (key !== "active_episodes" || overviewData.stats.valid_episodes === undefined)).map(([key, value]) =>
        <MetricCard key={key} label={statNames[key] ?? key} value={num(value)} />)}
    </div>}
    {tierCounts && <div className="stats-grid tier-stats" role="group" aria-label="有效情景的披露分级">{disclosureTiers.map((tier) =>
      <MetricCard key={tier} label={"披露 · " + disclosureNames[tier]} value={tierCounts[tier]} suffix="条" />)}</div>}
    </div>
    {result && <div className="overview-grid analysis-pair recall-pair">
      <Card>
        <Card.Header><Card.Title>召回情景 · {hits.length} 条</Card.Title><Card.Description>{result.query || "以图检索"}{submitted?.attachments?.length ? " · " + submitted.attachments.length + " 张图片" : ""} · {clearanceName(result.clearance)}
          {submitted?.as_agent && " · agent 视角 · 对方为" + viewerNames[submitted.viewer_integrity ?? "TrustedPeer"]}</Card.Description></Card.Header>
        <Card.Content className="stack" role="region" aria-label="召回结果列表" tabIndex={0}>
          {activated.length > 0 && <section className="stack" aria-label="激活实体"><h3 className="small-note">激活实体 · 二部图 PPR</h3>
            <div className="wrap-actions">{activated.map((item) => <Button key={item.entity_id} size="sm"
              variant={activeFilter === item.entity_id ? "primary" : "outline"} className="rounded-full"
              aria-pressed={activeFilter === item.entity_id} onPress={() => setEntityFilter(item.entity_id)}>
              {item.canonical_name} · {decimal.format(item.ppr_score)}</Button>)}</div></section>}
          {activeFilter && <div className="wrap-actions" role="status"><span>按 {filterName} 筛选（{hits.length} / {result.hits.length}）</span>
            <Button size="sm" variant="ghost" onPress={() => setEntityFilter("")}>清除筛选</Button></div>}
          {hits.map((hit, index) => <Episode hit={hit} key={hitId(hit) || index} busy={busy} agentView={agentResult}
            onInvalidate={id => setConfirmation({ id })} onDisclosure={authorized ? setTierChange : undefined} />)}
          {!hits.length && <p className="empty-copy">{activeFilter ? "当前召回结果中没有此实体的关联情景。" : "这个场域下没有匹配的情景记忆。"}</p>}
        </Card.Content>
      </Card>
      <Card><Card.Header className="split-header"><Card.Title>实体与情景记忆关联</Card.Title><InfoTip label="关联图说明">虚线圆圈表示过期记忆。节点旁的数值为召回返回的 PPR 分数。</InfoTip></Card.Header>
        <Card.Content><RecallGraph hits={result.hits} entities={result.entities} selected={activeFilter} onSelect={setEntityFilter} /></Card.Content></Card>
    </div>}
    </>}
    {(view === "entities" || (view === "recall" && result)) && <section className="stack" aria-label="实体画像">
      <div className="section-title"><h2>{view === "recall" ? "本次召回关联实体" : "实体画像"}</h2>
      <div className="wrap-actions">
      {view === "entities" && <SearchField aria-label="搜索实体" value={entityTerm} onChange={setEntityTerm}>
        <SearchField.Group><SearchField.SearchIcon /><SearchField.Input placeholder="名称、别名或实体标识" /><SearchField.ClearButton /></SearchField.Group>
      </SearchField>}
      {authorized && overviewData && <Drawer isOpen={creating} onOpenChange={open => { if (!busy) setCreating(open); }}>
        <Button size="sm" variant="outline" isDisabled={busy}>新建实体</Button>
        <Drawer.Backdrop><Drawer.Content placement="right"><Drawer.Dialog className="profile-detail">
          <Drawer.CloseTrigger aria-label="关闭新建实体" /><Drawer.Header><Drawer.Heading>新建实体</Drawer.Heading></Drawer.Header>
          <Drawer.Body>{creating && <ProfileEditor entity={{}} full={{}} busy={busy} existingIds={new Set(fullProfiles.keys())}
            onCancel={() => setCreating(false)} onSave={async (id, update) => {
              await correct(() => updateMemoryEntity(id, update, token), "实体已创建。"); setCreating(false);
            }} />}</Drawer.Body>
        </Drawer.Dialog></Drawer.Content></Drawer.Backdrop>
      </Drawer>}</div></div>
      <div className="profiles-grid">{profiles.map((item, index) =>
        <Profile entity={item} full={authorized ? fullProfiles.get(entityId(item)) : undefined} busy={busy} key={entityId(item) || index}
          onSave={(id, update) => correct(() => updateMemoryEntity(id, update, token), "实体与分片已保存。")} />)}</div>
      {principal && !profiles.length && <p className="empty-copy">当前没有可展示的实体画像。</p>}
    </section>}
    {principal && view === "recall" && <ReleaseLog token={token} />}
    <AlertDialog.Backdrop isOpen={Boolean(confirmation)} onOpenChange={(open) => { if (!open) setConfirmation(undefined); }}>
      <AlertDialog.Container><AlertDialog.Dialog><AlertDialog.Header><AlertDialog.Heading>标记此情景为过期？</AlertDialog.Heading>
        <AlertDialog.Body>此情景将退出默认召回。开启「包含已过期」后仍可查阅历史记录。</AlertDialog.Body></AlertDialog.Header>
        <AlertDialog.Footer><Button slot="close" variant="secondary">返回</Button>
          <Button variant="danger" isDisabled={busy} onPress={() => { if (confirmation) expire(confirmation); }}>确认标记过期</Button>
        </AlertDialog.Footer>
      </AlertDialog.Dialog></AlertDialog.Container>
    </AlertDialog.Backdrop>
    <AlertDialog.Backdrop isOpen={Boolean(tierChange)} onOpenChange={(open) => { if (!open) setTierChange(undefined); }}>
      <AlertDialog.Container><AlertDialog.Dialog><AlertDialog.Header><AlertDialog.Heading>调整此情景的披露级别？</AlertDialog.Heading>
        <AlertDialog.Body>{tierChange && <>从「{disclosureNames[tierChange.from]}」改为「{disclosureNames[tierChange.to]}」：{tierEffects[tierChange.to]}判定来源将记为委托人。</>}</AlertDialog.Body></AlertDialog.Header>
        <AlertDialog.Footer><Button slot="close" variant="secondary">返回</Button>
          <Button isDisabled={busy} onPress={() => { if (tierChange) changeTier(tierChange); }}>确认调整</Button>
        </AlertDialog.Footer>
      </AlertDialog.Dialog></AlertDialog.Container>
    </AlertDialog.Backdrop>
  </>;
}

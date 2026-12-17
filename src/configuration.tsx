import { Alert, Accordion, Button, Card, Chip, Modal, Tabs, TextArea, Radio, RadioGroup, Label, Description, toast, Link } from "@heroui/react";
import { paths, useWorkspaceSearch } from "./routing";
import { PluginImpact, usePluginConfirmation } from "./plugin-impact";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { parse, stringify } from "smol-toml";
import { CircleAlert, FileCode2, LockKeyhole, Maximize2, RefreshCw } from "lucide-react";
import { ApiError, api, configBundleSchema, configSaved, configValidation, items, record, reloadReceipt, scrubSecrets, str, type ConfigBundle, type ConfigTarget, type Fields, type Principal, type Validation } from "./contracts";
import { fieldNames, locks } from "./config-fields";
import { OperationalFields, PersonaBudget } from "./config-highlights";
import { REDACTED, type CredentialEdit } from "./providers";
import { ModelsWorkspace, type SectionKey, type Sections } from "./models-workspace";
import { providerImpact, routeImpact, stripCandidates } from "./model-catalog";
import { mergeSections, sameConfig, type Conflict } from "./config-merge";
import { InfoTip, PageHeading } from "./presentation";

const compactTargets = { models: "模型路由", runtime: "运行", persona: "人格稳态", seeds: "记忆种子" };
const targets = { models: "模型与认知路由", runtime: "运行与 QoS", persona: "人格与稳态先验", seeds: "先验记忆 (Seeds)" } as const;

type Mode = "form" | "raw";
type Draft = { version: number; source: "form"; value: Fields } | { version: number; source: "raw"; value: string };
type Review = { result: Validation; version: number };
type Banner = { text: string; error?: boolean; conflict?: boolean };

function initial(bundle: ConfigBundle, target: ConfigTarget): Fields {
  const parsed = record(bundle.parsed[target]);
  return Object.keys(parsed).length ? parsed : record(parse(bundle.files[target]));
}

// `effective_kind` is a read-only projection; `credential_configured` is display metadata. Neither is ever written.
function cleanModel(model: Fields): Fields {
  const { effective_kind: _derived, ...spec } = model;
  return spec;
}

function cleanProvider(provider: Fields): Fields {
  const { credential_configured: _metadata, ...spec } = provider;
  return spec;
}

function publishedSections(bundle: ConfigBundle): Sections {
  const doc = initial(bundle, "models");
  return { providers: items(doc.providers).map(record), models: items(doc.models).map((row) => cleanModel(record(row))), routes: record(doc.routes) };
}

const sectionKeys: SectionKey[] = ["providers", "models", "routes"];
const same = sameConfig;
const sectionLabels = { models: "模型目录", routes: "任务路由", providers: "供应商" };
type Base = { version: number; value: Sections[SectionKey] };
type Reconciliation = {
  version: number; conflicts: Conflict[]; baseline: Partial<Sections>; overrides: Partial<Sections>;
  secrets: Set<string>; decisions: Map<string, "local" | "remote">;
};

function summarizeConflict(row: Fields | undefined, fields: string[], section: SectionKey) {
  if (!row) return "已移除";
  return fields.map(field => {
    const title = fieldNames[field] ?? field;
    if (section === "providers" && !["display_name", "preset", "protocol", "timeout_ms", "auth_required"].includes(field))
      return title + "（已隐藏）";
    return title + " · " + (row[field] === undefined ? "未设置" : JSON.stringify(row[field]));
  }).join("　") || "保留当前记录";
}

function at(value: unknown, path: string) {
  return path.split(".").reduce((object, key) => record(object)[key], value);
}

function lockedChanges(bundle: ConfigBundle, target: ConfigTarget, next: Fields, liveDimension?: number) {
  const baseline = initial(bundle, target);
  return locks(bundle).flatMap((raw) => {
    const prefix = raw.split(".")[0] as ConfigTarget;
    if (Object.hasOwn(targets, prefix) && prefix !== target) return [];
    const path = raw.startsWith(target + ".") ? raw.slice(target.length + 1) : raw;
    function effective(value: Fields) {
      if (path.endsWith("memory_embedder.dimension")) {
        const candidate = items(record(record(value.routes).memory_embedder).models)[0];
        const model = items(value.models).map(record).find((item) => item.id === candidate);
        return model?.dimension ?? record(value.embedding).dimension ?? (candidate ? undefined : liveDimension);
      }
      return at(value, path);
    }
    return JSON.stringify(effective(baseline)) === JSON.stringify(effective(next)) ? [] :
      [{ path, message: "字段已锁定，需由 PCS 在重启时应用。" }];
  });
}

function errorRow(error: unknown, index: number) {
  const e = record(error);
  return <li key={index}>{str(e.path ?? e.field) && <code>{str(e.path ?? e.field)} · </code>}
    {str(error) || str(e.message ?? e.error, "校验失败")}</li>;
}

function inlineKeyInRaw(text: string) {
  try {
    function hasInlineValue(value: unknown): boolean {
      if (Array.isArray(value)) return value.some(hasInlineValue);
      return Object.entries(record(value)).some(([key, child]) => key === "api_key" && child !== REDACTED || hasInlineValue(child));
    }
    return hasInlineValue(parse(text));
  } catch {
    return /^\s*(?:api_key|"api_key"|'api_key')\s*=\s*(?!["']?\[redacted\])\S/m.test(text);
  }
}

// Both PCS and Mock can send a complete before/after document. Other diff formats pass through.
function focusDiff(content: string): string {
  const rows = content.replace(/\r?\n$/, "").split(/\r?\n/);
  const first = rows[0]?.startsWith("--- ") && rows[1]?.startsWith("+++ ") ? 2 : 0;
  const pivot = rows.findIndex((row, index) => index >= first && row.startsWith("+"));
  if (pivot <= first) return content;
  const before = rows.slice(first, pivot);
  const after = rows.slice(pivot);
  if (!before.every((row) => row.startsWith("-")) || !after.every((row) => row.startsWith("+"))) return content;

  const limit = Math.min(before.length, after.length);
  let commonStart = 0;
  let commonEnd = 0;
  while (commonStart < limit && before[commonStart].slice(1) === after[commonStart].slice(1)) commonStart++;
  while (commonEnd < limit - commonStart && before[before.length - 1 - commonEnd].slice(1) === after[after.length - 1 - commonEnd].slice(1)) commonEnd++;
  if (commonStart < 2 && commonEnd < 2) return content;
  return [
    ...(commonStart > 1 ? [`… 前 ${commonStart - 1} 行相同`] : []),
    ...(commonStart ? [" " + before[commonStart - 1].slice(1)] : []),
    ...before.slice(commonStart, before.length - commonEnd),
    ...after.slice(commonStart, after.length - commonEnd),
    ...(commonEnd ? [" " + after[after.length - commonEnd].slice(1)] : []),
    ...(commonEnd > 1 ? [`… 后 ${commonEnd - 1} 行相同`] : []),
  ].join("\n");
}

function ConfigDiff({ content, changedCredentials, expanded = false }: { content?: string | null; changedCredentials: boolean; expanded?: boolean }) {
  const [showOriginal, setShowOriginal] = useState(false);
  const original = content || (changedCredentials ? "供应商凭证已修改，内容已隐藏。" : "没有差异。");
  const focused = useMemo(() => focusDiff(original), [original]);
  return <>
    {expanded && focused !== original && <Tabs aria-label="差异展示方式" selectedKey={showOriginal ? "all" : "focus"} onSelectionChange={(key) => setShowOriginal(key === "all")}>
      <Tabs.ListContainer><Tabs.List aria-label="差异展示方式">
        <Tabs.Tab id="focus">变更片段<Tabs.Indicator /></Tabs.Tab>
        <Tabs.Tab id="all">完整原文<Tabs.Indicator /></Tabs.Tab>
      </Tabs.List></Tabs.ListContainer>
    </Tabs>}
    <pre className="diff-preview studio-diff" data-expanded={expanded} tabIndex={0} role="region" aria-label={expanded ? "完整配置差异" : "配置差异"}>{(showOriginal ? original : focused).split("\n").map((line, index) =>
      <span key={index} data-change={line.startsWith("+++") || line.startsWith("---") ? "header" :
        line.startsWith("+") ? "add" : line.startsWith("-") ? "remove" : undefined}>{line + "\n"}</span>)}</pre>
  </>;
}

export function Configuration({ token, principal, onRefresh, onDraftChange }: {
  token: string; principal?: Principal; onRefresh: () => void; onDraftChange: (dirty: boolean) => void;
}) {
  const [target, setTarget] = useState<ConfigTarget>("models");
  const search = useWorkspaceSearch();
  const pluginConsent = usePluginConfirmation();
  const [modes, setModes] = useState<Partial<Record<ConfigTarget, Mode>>>({});
  const [drafts, setDrafts] = useState<Partial<Record<ConfigTarget, Draft>>>({});
  const [reviews, setReviews] = useState<Partial<Record<ConfigTarget, Review>>>({});
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Banner>();
  const [showLatest, setShowLatest] = useState(false);
  // PMC-1 §6.2: each models section keeps its own draft; absent key = section equals the published document.
  const [sections, setSections] = useState<Partial<Sections>>({});
  const bases = useRef<Partial<Record<SectionKey, Base>>>({});
  const [conflict, setConflict] = useState<Reconciliation>();
  const [preview, setPreview] = useState(false);
  const [rawConfirm, setRawConfirm] = useState(false);
  const credentials = useRef(new Map<string, string>());
  const bundleQuery = useQuery({
    queryKey: ["pcs", "config-bundle"],
    queryFn: ({ signal }) => api("/config/bundle", { schema: configBundleSchema, signal, token }),
    enabled: Boolean(principal), retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const bundle = bundleQuery.data;
  const mode = modes[target] ?? "form";
  const draft = drafts[target];
  const checked = reviews[target];
  const review = checked?.result;
  const outOfDate = Boolean(bundle && draft && bundle.version !== draft.version);

  function mark(edited: Draft) {
    setDrafts((all) => ({ ...all, [target]: edited }));
    setReviews((all) => ({ ...all, [target]: undefined }));
    setBanner(undefined);
  }

  function getStructured(baseline = bundle, pending = draft) {
    if (pending?.source === "form") return pending.value;
    if (pending?.source === "raw") return record(parse(pending.value));
    return baseline ? initial(baseline, target) : {};
  }

  const published = bundle ? publishedSections(bundle) : undefined;
  const current: Sections | undefined = published && { providers: sections.providers ?? published.providers,
    models: sections.models ?? published.models, routes: sections.routes ?? published.routes };
  const dirty: Record<SectionKey, boolean> = { providers: sections.providers !== undefined, models: sections.models !== undefined, routes: sections.routes !== undefined };
  const anyDirty = sectionKeys.some((key) => dirty[key]);
  const sectioned = target === "models" && mode === "form";
  const hasUnsaved = anyDirty || Object.values(drafts).some(Boolean);
  useEffect(() => {
    for (const key of sectionKeys) if (sections[key] === undefined) delete bases.current[key];
  }, [sections]);
  useEffect(() => { onDraftChange(hasUnsaved); }, [hasUnsaved, onDraftChange]);
  useEffect(() => {
    if (search.get("section") === "billing") {
      setTarget("models");
      if (drafts.models?.source !== "raw") setModes(all => ({ ...all, models:"form" }));
      else setBanner({text:"请先处理未保存的模型原文，再切换到可视化表单查看计费设置。"});
    }
  }, [search]);
  const reviewRef = useRef<HTMLDivElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (banner?.error) bannerRef.current?.focus();
  }, [banner]);
  useEffect(() => {
    if (review && !review.valid) reviewRef.current?.focus();
  }, [review]);

  function remember(key: SectionKey) {
    if (published && bundle && (!dirty[key] || !bases.current[key])) bases.current[key] = { version: bundle.version, value: published[key] };
  }

  function setSection<K extends SectionKey>(key: K, value: Sections[K]) {
    remember(key);
    setSections((all) => ({ ...all, [key]: value }));
    setReviews((all) => ({ ...all, models: undefined }));
    setBanner(undefined);
  }

  function discardSection(key: SectionKey) {
    delete bases.current[key];
    setSections((all) => { const next = { ...all }; delete next[key]; return next; });
    if (key === "providers") credentials.current.clear();
    setReviews((all) => ({ ...all, models: undefined }));
    setBanner(undefined);
  }

  function setCredential(providerId: string, credential?: CredentialEdit) {
    if (credential && "replace" in credential) credentials.current.set(providerId, credential.replace);
    else if (credential) credentials.current.delete(providerId);
  }

  function resolveConflict() {
    if (!conflict || !published || conflict.version !== bundle?.version) return;
    const { conflicts, baseline, overrides, decisions, secrets } = conflict;
    const result = mergeSections(baseline, overrides, published, secrets, decisions);
    if (result.conflicts.length) return;
    for (const row of conflicts) {
      if (row.section === "providers" && decisions.get(row.section + "/" + row.id) === "remote") credentials.current.delete(row.id);
    }
    const next = { ...sections };
    for (const key of sectionKeys) {
      if (!result.merged[key]) continue;
      if (same(result.merged[key], published[key]) && (key !== "providers" || !credentials.current.size)) {
        delete next[key];
        delete bases.current[key];
      } else {
        bases.current[key] = { version: bundle.version, value: published[key] };
        Object.assign(next, { [key]: result.merged[key] });
      }
    }
    setSections(next);
    setConflict(undefined);
    setBanner({ text: "已按选择更新草稿。请核对后再保存。" });
  }

  // Only inject credentials after reconciling against the published snapshot.

  function compose(latest: ConfigBundle, overrides: Partial<Sections>, includeCredentials: boolean): Fields {
    const base = initial(latest, "models");
    const latestSections = publishedSections(latest);
    return { ...base,
      providers: overrides.providers ? overrides.providers.map(includeCredentials ? inject : cleanProvider) : latestSections.providers.map(cleanProvider),
      models: overrides.models ?? latestSections.models,
      routes: overrides.routes ?? latestSections.routes,
    };
  }

  async function saveSections(overrides: Partial<Sections>, settle?: (drafts: Partial<Sections>) => Partial<Sections>, previewOnly = false): Promise<boolean> {
    if (busy || !bundle) return false;
    setBusy(true);
    setBanner(undefined);
    try {
      const newest = await bundleQuery.refetch();
      if (newest.isError || !newest.data) throw newest.error ?? new Error("读取配置失败");
      const latest = newest.data;
      const remote = publishedSections(latest);
      const baseline: Partial<Sections> = {};
      const secrets = new Set<string>();
      for (const key of sectionKeys) {
        if (!overrides[key]) continue;
        const start = bases.current[key];
        // A cascade only removes published IDs. Unrelated local edits stay in the draft.
        const anchor = settle ? undefined : start;
        Object.assign(baseline, { [key]: anchor?.value ?? published?.[key] });
        if (key === "providers" && (anchor?.version ?? bundle.version) !== latest.version)
          for (const id of credentials.current.keys()) secrets.add(id);
      }
      if (settle && latest.version !== bundle.version) {
        setBanner({ error: true, text: "删除前配置已更新。请核对最新引用后重新确认删除。" });
        return false;
      }
      const { merged, conflicts } = mergeSections(baseline, overrides, remote, secrets);
      if (conflicts.length) {
        setRawConfirm(false);
        if (settle) {
          setBanner({ error: true, text: "待删除的记录或引用已修改。请先保存或放弃本分区草稿，再确认删除。" });
        } else setConflict({ version: latest.version, baseline, overrides, conflicts, secrets, decisions: new Map() });
        return false;
      }
      if (merged.routes && !merged.models && dirty.models) {
        const missing = Object.values(merged.routes).flatMap(route => items(record(route).models))
          .find(id => sections.models?.some(model => model.id === id) && !remote.models.some(model => model.id === id));
        if (missing) {
          setBanner({ error: true, text: "路由引用了尚未保存的模型 " + str(missing) + "。请先保存模型目录，路由草稿会保留。" });
          return false;
        }
      }
      const structured = compose(latest, merged, !settle);
      let changed: ReturnType<typeof lockedChanges> = [];
      try { changed = lockedChanges(latest, "models", structured, principal?.model_routing?.embedding_space?.dimension); }
      catch { /* PCS reports malformed documents itself. */ }
      let serverResult: Validation;
      try { serverResult = await api("/config/validate", { body: { target: "models", structured }, schema: configValidation, token }); }
      catch (error) {
        const details = error instanceof ApiError ? configValidation.safeParse(error.detail) : undefined;
        if (!details?.success) throw error;
        serverResult = details.data;
      }
      const result = safeReview(changed.length ? { ...serverResult, valid: false, errors: [...changed, ...serverResult.errors] } : serverResult);
      setReviews((all) => ({ ...all, models: { result, version: latest.version } }));
      if (!result.valid) { setRawConfirm(false); return false; }
      if (previewOnly) { setPreview(true); return true; }
      if (!await pluginConsent.confirmChanges(result)) return false;
      const receipt = await api("/config/models", { method: "PUT", body: { structured, expected_version: latest.version,
        plugin_confirmation: result.plugin_impacts?.length ? result.plugin_confirmation : undefined }, schema: configSaved, token });
      setSections((all) => {
        if (settle) return settle(all);
        const next = { ...all };
        for (const key of Object.keys(overrides) as SectionKey[]) delete next[key];
        return next;
      });
      for (const key of sectionKeys) {
        if (overrides[key] && !settle) delete bases.current[key];
      }
      if (overrides.providers && !settle) credentials.current.clear();
      setBanner({ text: "配置已保存并热重载 · 版本 " + receipt.version });
      toast.success("已发布配置版本 " + receipt.version);
      await bundleQuery.refetch();
      onRefresh();
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setBanner({ error: true, text: "配置版本冲突（409）。各分区草稿已保留，请重新保存以叠加到最新版本。" });
        await bundleQuery.refetch();
      } else if (error instanceof ApiError && error.status === 422) {
        const parsed = configValidation.safeParse(error.detail);
        const errors = record(error.detail).errors;
        const result = safeReview({ valid: false, errors: parsed.success ? parsed.data.errors : Array.isArray(errors) ? errors : ["PCS 拒绝保存当前配置"] });
        setReviews((all) => ({ ...all, models: { result, version: bundle.version } }));
      } else setBanner({ error: true, text: error instanceof Error ? scrub(error.message) : "保存失败" });
      return false;
    } finally { setBusy(false); }
  }

  // Deleting a provider that owns models changes providers, models and routes in one atomic save.
  async function removeProvider(id: string, cascade: boolean) {
    if (!published || !current) return;
    const nextProviders = current.providers.filter((row) => row.id !== id);
    if (!cascade) { credentials.current.delete(id); setSection("providers", nextProviders); return; }
    const draftImpact = providerImpact(id, current.models, current.routes);
    if (!published.providers.some((row) => row.id === id)) {
      credentials.current.delete(id);
      remember("providers"); remember("models");
      if (draftImpact.touchedRoutes.length) remember("routes");
      setSections((all) => ({ ...all, providers: nextProviders, models: current.models.filter((row) => row.provider !== id),
        ...(routeImpact(draftImpact.removedModels, current.routes).length ? { routes: stripCandidates(current.routes, draftImpact.removedModels) } : {}) }));
      return;
    }
    const gone = providerImpact(id, published.models, published.routes).removedModels;
    const models = published.models.filter((row) => row.provider !== id);
    const routes = stripCandidates(published.routes, gone);
    const providers = published.providers.filter(row => row.id !== id);
    const keepOtherSecrets = [...credentials.current.keys()].some(key => key !== id);
    const saved = await saveSections({ providers, models, routes }, (all) => {
      const next = { ...all };
      if (next.providers) {
        next.providers = nextProviders;
        if (!keepOtherSecrets && same(nextProviders, providers)) delete next.providers;
      }
      if (next.models) next.models = next.models.filter((row) => row.provider !== id && !gone.includes(str(row.id)));
      if (next.routes) next.routes = stripCandidates(next.routes, [...gone, ...draftImpact.removedModels]);
      if (next.models && same(next.models, models)) delete next.models;
      if (next.routes && same(next.routes, routes)) delete next.routes;
      return next;
    });
    if (saved) credentials.current.delete(id);
  }

  async function removeModel(id: string) {
    if (!published || !current) return;
    const models = current.models.filter((row) => row.id !== id);
    if (!published.models.some((row) => row.id === id)) {
      remember("models");
      if (routeImpact([id], current.routes).length) remember("routes");
      setSections((all) => ({ ...all, models, ...(routeImpact([id], current.routes).length ? { routes: stripCandidates(current.routes, [id]) } : {}) }));
      return;
    }
    const routes = stripCandidates(published.routes, [id]);
    const remaining = published.models.filter(row => row.id !== id);
    await saveSections({ models: remaining, routes }, (all) => {
      const next = { ...all };
      if (next.models) {
        next.models = models;
        if (same(models, remaining)) delete next.models;
      }
      if (next.routes) next.routes = stripCandidates(next.routes, [id]);
      if (next.routes && same(next.routes, routes)) delete next.routes;
      return next;
    });
  }

  async function switchToRawAfterSave() {
    if (!current) return;
    const overrides: Partial<Sections> = {};
    for (const key of sectionKeys) if (dirty[key]) Object.assign(overrides, { [key]: current[key] });
    if (await saveSections(overrides)) { setRawConfirm(false); setReviews((all) => ({ ...all, models: undefined })); setModes((all) => ({ ...all, models: "raw" })); }
  }

  function discardAndSwitchToRaw() {
    bases.current = {};
    setSections({});
    credentials.current.clear();
    setReviews((all) => ({ ...all, models: undefined }));
    setRawConfirm(false);
    setModes((all) => ({ ...all, models: "raw" }));
  }

  function rawToSections(text: string): boolean {
    if (!published || !bundle) return false;
    let parsed: Fields;
    try { parsed = record(parse(text)); }
    catch { setBanner({ error: true, text: "修正 Raw TOML 语法后可切换为可视化表单。" }); return false; }
    const doc = initial(bundle, "models");
    const others = (value: Fields) => Object.fromEntries(Object.entries(value).filter(([key]) => !sectionKeys.includes(key as SectionKey)));
    if (!same(others(parsed), others(doc))) {
      setBanner({ error: true, text: "Raw TOML 修改了表单未覆盖的顶层字段，请先在 Raw 模式下保存。" });
      return false;
    }
    const next: Partial<Sections> = {};
    const providers = items(parsed.providers).map(record);
    const models = items(parsed.models).map((row) => cleanModel(record(row)));
    const routes = record(parsed.routes);
    if (!same(providers.map(cleanProvider), published.providers.map(cleanProvider))) next.providers = providers;
    if (!same(models, published.models)) next.models = models;
    if (!same(routes, published.routes)) next.routes = routes;
    for (const key of sectionKeys) if (next[key]) remember(key);
    setSections(next);
    setDrafts((all) => ({ ...all, models: undefined }));
    return true;
  }

  function switchMode(next: Mode) {
    if (busy || next === mode || !bundle) return;
    if (target === "models") {
      if (next === "raw" && anyDirty) { setRawConfirm(true); return; }
      if (next === "form" && outOfDate) {
        setBanner({ error: true, text: "Raw TOML 草稿基于旧版本，请先核对最新配置。" }); return;
      }
      if (next === "form" && draft?.source === "raw" && !rawToSections(draft.value)) return;
      setReviews((all) => ({ ...all, models: undefined }));
      setModes((all) => ({ ...all, models: next }));
      return;
    }
    if (next === "form" && draft?.source === "raw") {
      try { mark({ version: draft.version, source: "form", value: record(parse(draft.value)) }); }
      catch { setBanner({ error: true, text: "修正 Raw TOML 语法后可切换为可视化表单。" }); return; }
    } else if (next === "raw" && draft?.source === "form") {
      try { mark({ version: draft.version, source: "raw", value: stringify(draft.value) }); }
      catch { setBanner({ error: true, text: "草稿无法转换为 TOML，请先校验字段。" }); return; }
    }
    setModes((all) => ({ ...all, [target]: next }));
  }

  function patchFields(patch: Fields) {
    if (!bundle) return;
    mark({ source: "form", version: draft?.version ?? bundle.version, value: { ...getStructured(), ...patch } });
  }
  function edit(name: string, value: unknown) { patchFields({[name]:value}); }

  function inject(provider: Fields) {
    const spec = cleanProvider(provider);
    const secret = credentials.current.get(str(spec.id));
    return secret && spec.api_key === REDACTED ? { ...spec, api_key: secret } : spec;
  }

  function body(baseline: ConfigBundle, pending = draft) {
    const isRaw = pending?.source === "raw" || (pending === undefined && mode === "raw");
    const raw = pending?.source === "raw" ? pending.value : baseline.files[target];
    if (isRaw && (target !== "models" || !credentials.current.size)) return { toml: raw };
    let value = getStructured(baseline, pending);
    if (target === "models" && Array.isArray(value.providers)) {
      value = { ...value, providers: items(value.providers).map((provider) => inject(record(provider))) };
    }
    return isRaw ? { toml: stringify(value) } : { structured: value };
  }

  function scrub(value: string, requestKey = "") {
    return scrubSecrets(value, [...credentials.current.values(), token, requestKey]);
  }

  function safeReview(result: Validation): Validation {
    return { ...result,
      errors: result.errors.map((error) => {
        if (typeof error === "string") return scrub(error);
        const data = record(error);
        return { path: scrub(str(data.path ?? data.field)), message: scrub(str(data.message ?? data.error, "校验失败")) };
      }),
      diff_toml: typeof result.diff_toml === "string" ? scrub(result.diff_toml) : result.diff_toml,
      normalized_toml: typeof result.normalized_toml === "string" ? scrub(result.normalized_toml) : result.normalized_toml,
    };
  }

  async function validate(baseline = bundle, pending = draft) {
    if (!baseline || busy) return;
    setBusy(true);
    setBanner(undefined);
    const version = pending?.version ?? baseline.version;
    try {
      let changed: ReturnType<typeof lockedChanges> = [];
      try { changed = lockedChanges(baseline, target, getStructured(baseline, pending), principal?.model_routing?.embedding_space?.dimension); }
      catch { /* Send malformed TOML to PCS for its validation error. */ }
      const serverResult = await api("/config/validate", { body: { target, ...body(baseline, pending) }, schema: configValidation, token });
      const result = changed.length ? { ...serverResult, valid: false, errors: [...changed, ...serverResult.errors] } : serverResult;
      setReviews((all) => ({ ...all, [target]: { result: safeReview(result), version } }));
    } catch (error) {
      const details = error instanceof ApiError ? configValidation.safeParse(error.detail) : undefined;
      if (details?.success) setReviews((all) => ({ ...all, [target]: { result: safeReview(details.data), version } }));
      else {
        setReviews((all) => ({ ...all, [target]: undefined }));
        setBanner({ error: true, text: error instanceof Error ? scrub(error.message) : "配置校验失败" });
      }
    } finally { setBusy(false); }
  }

  async function save() {
    if (!bundle || busy || !checked?.result.valid) return;
    setBusy(true);
    setBanner(undefined);
    try {
      if (!await pluginConsent.confirmChanges(checked.result)) return;
      const result = await api("/config/" + target, {
        method: "PUT", body: { ...body(bundle), expected_version: checked.version,
          plugin_confirmation: checked.result.plugin_impacts?.length ? checked.result.plugin_confirmation : undefined }, schema: configSaved, token,
      });
      if (target === "models") credentials.current.clear();
      setDrafts((all) => ({ ...all, [target]: undefined }));
      setReviews((all) => ({ ...all, [target]: undefined }));
      setShowLatest(false);
      setBanner({ text: target === "seeds" ? "种子已保存 · 版本 " + result.version + "。下次启动仅导入新种子 ID。" :
        "配置已保存并热重载 · 版本 " + result.version + (target === "runtime" ? "。启动时装配的并发限制重启后生效。" : "") });
      toast.success("已发布配置版本 " + result.version);
      await bundleQuery.refetch();
      onRefresh();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setBanner({ error: true, conflict: true, text: "配置版本冲突（409）。草稿已保留。请先查看最新版本，再决定如何校验并保存。" });
        setReviews((all) => ({ ...all, [target]: undefined }));
        await bundleQuery.refetch();
      } else if (error instanceof ApiError && error.status === 422) {
        const parsed = configValidation.safeParse(error.detail);
        const errors = record(error.detail).errors;
        const result = safeReview({ valid: false, errors: parsed.success ? parsed.data.errors :
          Array.isArray(errors) ? errors : ["PCS 拒绝保存当前配置"] });
        setReviews((all) => ({ ...all, [target]: { result, version: checked.version } }));
      } else setBanner({ error: true, text: error instanceof Error ? scrub(error.message) : "保存失败" });
    } finally { setBusy(false); }
  }

  async function discardDraft() {
    if (busy) return;
    setBusy(true);
    try {
      const newest = await bundleQuery.refetch();
      if (newest.isError) throw newest.error;
      if (target === "models") credentials.current.clear();
      setDrafts((all) => ({ ...all, [target]: undefined }));
      setReviews((all) => ({ ...all, [target]: undefined }));
      setShowLatest(false);
      setBanner({ text: "已载入最新配置。" });
    } catch (error) {
      setBanner({ error: true, text: error instanceof Error ? scrub(error.message) : "读取配置失败" });
    } finally { setBusy(false); }
  }

  function keepDraft() {
    if (!bundle || !draft || busy || !(outOfDate || banner?.conflict)) return;
    const pending = { ...draft, version: bundle.version };
    mark(pending);
    void validate(bundle, pending);
  }

  async function reload() {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api("/control/reload", { body: {}, token, schema: reloadReceipt, expected: 200 });
      setBanner({ text: "现有配置已重载 · 版本 " + result.version });
      await bundleQuery.refetch();
      onRefresh();
    } catch (error) {
      setBanner({ error: true, text: error instanceof Error ? scrub(error.message) : "配置重载失败" });
    } finally { setBusy(false); }
  }

  let structured: Fields | undefined;
  try { if (mode === "form" || target === "persona" || target === "runtime") structured = getStructured(); }
  catch { /* The raw tab remains available if visualization fails. */ }
  const raw = draft?.source === "raw" ? draft.value : bundle?.files[target] ?? "";
  const frozen = bundle ? locks(bundle) : [];
  // Backend lock names carry no target prefix (`sqlite_path`, `memory_embedder.dimension`); list each under the file that owns it.
  const targetLocks = frozen.filter((path) => {
    if (Object.hasOwn(targets, path.split(".")[0])) return path.startsWith(target + ".");
    if (!bundle) return false;
    return path.startsWith("memory_embedder.") ? target === "models" : at(initial(bundle, target), path) !== undefined;
  });
  const recovery = banner?.conflict || outOfDate;
  const runtimeConfig = target === "runtime" ? structured : record(bundle?.parsed.runtime);
  const legacyTables = runtimeConfig && str(runtimeConfig.models_file).trim() ?
    ["system_two", "embedding"].filter(key => Object.keys(record(runtimeConfig[key])).length) : [];

  const diffAvailable = review?.valid && review.diff_toml?.trim();
  const summary = review && <div className="validation-summary" tabIndex={-1} ref={reviewRef}>
    <p className="review-status" role="status" data-valid={review.valid}>{review.valid ? "干跑校验通过" : "干跑校验失败"}</p>
    <PluginImpact result={review} link />
    {review.errors.length > 0 && <ul className="error-list" role="alert">{review.errors.map(errorRow)}</ul>}
    {diffAvailable && <Button variant="secondary" size="sm" onPress={() => setPreview(true)}><Maximize2 />展开差异</Button>}
  </div>;

  return <>
    <PageHeading title="在线配置与模型路由"
      action={<div className="wrap-actions">
        {bundle && principal && <Chip variant="soft"><Chip.Label>版本 {bundle.version}</Chip.Label></Chip>}
        <Button size="sm" variant="outline" className="config-reload" aria-label="重载现有配置" isDisabled={!principal || busy} onPress={() => void reload()}><RefreshCw /><span>重载现有配置</span></Button>
      </div>} />
    {!principal ? <Alert><Alert.Indicator><LockKeyhole /></Alert.Indicator><Alert.Content><Alert.Title>需要控制令牌</Alert.Title><Alert.Description><Link href={paths.settings}>打开令牌设置</Link></Alert.Description></Alert.Content></Alert> :
      !bundle ? <Alert status={bundleQuery.isError ? "danger" : "accent"}><Alert.Indicator><FileCode2 /></Alert.Indicator><Alert.Content><Alert.Title>{bundleQuery.isError ? "配置接口暂不可用" : "正在读取 PCS 配置"}</Alert.Title>
        {bundleQuery.error && <Alert.Description>{bundleQuery.error.message}</Alert.Description>}</Alert.Content></Alert> : <>
      <div className="studio-switches">
      <Tabs selectedKey={target} isDisabled={busy} onSelectionChange={(key) => {
        setTarget(key as ConfigTarget); setBanner(undefined); setShowLatest(false);
      }} className="studio-tabs">
        <Tabs.ListContainer><Tabs.List aria-label="配置文件类别">
          {Object.entries(targets).map(([key, title]) => <Tabs.Tab key={key} id={key} aria-label={title}>
            <span className="hidden sm:inline">{title}</span><span className="sm:hidden">{compactTargets[key as ConfigTarget]}</span>
            {(drafts[key as ConfigTarget] || (key === "models" && anyDirty)) && <span className="draft-dot" aria-label="有未保存草稿" />}<Tabs.Indicator /></Tabs.Tab>)}
        </Tabs.List></Tabs.ListContainer>
      </Tabs>
            <Tabs selectedKey={mode} isDisabled={busy} onSelectionChange={(next) => switchMode(next as Mode)}>
              <Tabs.ListContainer><Tabs.List aria-label="编辑方式"><Tabs.Tab id="form">可视化表单<Tabs.Indicator /></Tabs.Tab>
                <Tabs.Tab id="raw">Raw TOML<Tabs.Indicator /></Tabs.Tab></Tabs.List></Tabs.ListContainer>
            </Tabs>
      </div>
      {banner && <Alert ref={bannerRef} tabIndex={-1} className="scroll-mt-24" status={banner.error ? "danger" : "accent"} role={banner.error ? "alert" : "status"}><Alert.Indicator><CircleAlert /></Alert.Indicator><Alert.Content><Alert.Title>{banner.text}</Alert.Title></Alert.Content></Alert>}
      {recovery && <>
        {outOfDate && !banner?.conflict && <p className="small-note">草稿版本 {draft?.version} · PCS 当前版本 {bundle.version}</p>}
        <div className="wrap-actions">
          <Button size="sm" variant="outline" isDisabled={busy} onPress={() => setShowLatest(!showLatest)}>{showLatest ? "收起最新配置" : "查看最新配置"}</Button>
          {showLatest && draft && <Button size="sm" variant="outline" isDisabled={busy} onPress={keepDraft}>按最新版本校验此草稿</Button>}
          <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void discardDraft()}>载入最新版本并放弃此草稿</Button>
        </div>
        {showLatest && <pre className="diff-preview" aria-label="最新配置文件">{bundle.files[target]}</pre>}
      </>}
      <div className="studio-layout" data-review={Boolean(!sectioned && review)}>

        <Card className="studio-editor">
          <Card.Content className="stack">
            {target === "seeds" && <Alert><Alert.Indicator /><Alert.Content>
              <Alert.Title>种子在启动时导入</Alert.Title>
              <Alert.Description>只导入新的种子 ID。要修正已有资料，请前往<Link href={paths.memory}>记忆工作区</Link>。</Alert.Description>
            </Alert.Content></Alert>}
            {target === "runtime" && <p className="small-note">并发配额在下次启动时应用。锁定项由启动配置决定。</p>}
            {target === "persona" && <PersonaBudget value={structured} />}
            {(target === "runtime" || target === "models") && legacyTables.length > 0 &&
              <Alert status="warning"><Alert.Indicator /><Alert.Content><Alert.Title>显式模型路由优先</Alert.Title>
                <Alert.Description>当前 {str(runtimeConfig?.models_file)} 路由优先于 runtime.toml 的旧版兼容字段 {legacyTables.join("、")}。</Alert.Description></Alert.Content></Alert>}
            {mode === "raw" && <><p className="small-note"><LockKeyhole className="lock-icon" />{target === "models"
              ? "在供应商卡片中编辑 API Key。TOML 保留凭证掩码。" : "锁定字段改动会在干跑时拒绝。"}</p>
              <TextArea className="toml-editor mono" aria-label="Raw TOML 配置" spellCheck={false} value={raw} rows={20} disabled={busy} onChange={(event) => {
                const value = event.target.value;
                if (inlineKeyInRaw(value)) {
                  setBanner({ error: true, text: "请在模型配置的供应商卡片中编辑 API Key。" });
                  return;
                }
                mark({ source: "raw", version: draft?.version ?? bundle.version, value });
              }} /></>}
            {sectioned && published && current && <ModelsWorkspace bundle={bundle} principal={principal} token={token} busy={busy}
              onPreview={(overrides) => void saveSections(overrides, undefined, true)} review={summary}
              current={current} published={published} dirty={dirty} onSection={setSection} onDiscard={discardSection} onSave={saveSections}
              onCredential={setCredential} onRemoveProvider={removeProvider} onRemoveModel={removeModel} scrub={scrub}
              testPayload={(id) => inject(current.providers.find((row) => row.id === id) ?? {})} />}
            {mode === "form" && target !== "models" && (structured ?
              <OperationalFields value={structured} onChange={edit} scope={target} locked={frozen} busy={busy} /> :
              <p className="empty-copy">此文件可通过 Raw TOML 编辑。</p>)}
          </Card.Content>
        </Card>
        {!sectioned && <Card className="studio-review" data-compact={!review}>
          <Card.Content className="stack">
            {summary}
            {review?.valid && <ConfigDiff content={review.diff_toml} changedCredentials={target === "models" && credentials.current.size > 0} />}
            {review?.valid && review.normalized_toml && <Accordion><Accordion.Item><Accordion.Heading><Accordion.Trigger>查看规范化 TOML<Accordion.Indicator /></Accordion.Trigger></Accordion.Heading><Accordion.Panel><Accordion.Body><pre className="diff-preview">{review.normalized_toml}</pre></Accordion.Body></Accordion.Panel></Accordion.Item></Accordion>}
            <div className="studio-publish-actions">
              <Chip color={draft ? "warning" : "default"} variant="soft" size="sm">{draft ? "草稿未保存" : "已与 PCS 同步"}</Chip>
              <InfoTip label="发布流程说明">干跑只校验草稿并展示差异，通过后可发布。{targetLocks.length ? "启动锁定项包括 " + targetLocks.map(path => fieldNames[path.split(".").at(-1) ?? ""] ?? path).join("、") : ""}</InfoTip>
              {draft && <Button variant="ghost" size="sm" isDisabled={busy} onPress={() => void discardDraft()}>放弃草稿</Button>}
              <Button size="sm" variant={review?.valid ? "outline" : "primary"} isDisabled={busy} onPress={() => void validate()}>干跑校验</Button>
              <Button size="sm" variant={review?.valid ? "primary" : "secondary"} isDisabled={!review?.valid || busy} onPress={() => void save()}>{target === "seeds" ? "保存种子" : "保存并热重载"}</Button>
            </div>
          </Card.Content>
        </Card>}
      </div>
      {pluginConsent.dialog}
      <Modal.Backdrop isOpen={preview && Boolean(review)} onOpenChange={setPreview}><Modal.Container><Modal.Dialog className="diff-dialog">
        <Modal.CloseTrigger aria-label="关闭差异预览" />
        <Modal.Header><Modal.Heading>{targets[target]} · 配置差异</Modal.Heading>
          <p className="text-sm text-muted">干跑校验版本 {checked?.version}</p>
        </Modal.Header>
        <Modal.Body><PluginImpact result={review} /><ConfigDiff content={review?.diff_toml} changedCredentials={credentials.current.size > 0} expanded /></Modal.Body>
        <Modal.Footer><Button slot="close" variant="secondary">返回编辑</Button></Modal.Footer>
      </Modal.Dialog></Modal.Container></Modal.Backdrop>
      {conflict && <Modal.Backdrop isOpen onOpenChange={open => { if (!open) setConflict(undefined); }}><Modal.Container size="lg"><Modal.Dialog>
        <Modal.CloseTrigger aria-label="取消合并" />
        <Modal.Header><Modal.Heading>同一项配置有不同修改</Modal.Heading></Modal.Header>
        <Modal.Body className="stack">
          <p className="small-note">已读取版本 {conflict.version}。请逐条选择要保留的整项记录。其余改动会自动合并，选择后仍需保存。</p>
          {conflict.conflicts.map(row => {
            const id = row.section + "/" + row.id;
            return <RadioGroup className="merge-option" key={id} aria-label={sectionLabels[row.section] + " " + row.id}
              value={conflict.decisions.get(id) ?? null}
              onChange={choice => {
                if (choice === "local" || choice === "remote")
                  setConflict({ ...conflict, decisions: new Map(conflict.decisions).set(id, choice) });
              }}>
              <Label>{sectionLabels[row.section]} · {row.id}</Label>
              {(["remote", "local"] as const).map(key => <Radio key={key} value={key}>
                <Radio.Control><Radio.Indicator /></Radio.Control>
                <Radio.Content><Label>{key === "remote" ? "保留最新" : "使用草稿"}</Label>
                  <Description>{summarizeConflict(row[key], row.fields, row.section)}</Description>
                </Radio.Content>
              </Radio>)}
            </RadioGroup>;
          })}
        </Modal.Body>
        <Modal.Footer><Button variant="outline" slot="close">取消</Button>
          <Button isDisabled={conflict.decisions.size !== conflict.conflicts.length || conflict.version !== bundle.version} onPress={resolveConflict}>合并到草稿</Button>
        </Modal.Footer>
      </Modal.Dialog></Modal.Container></Modal.Backdrop>}
      <Modal.Backdrop isOpen={rawConfirm} onOpenChange={setRawConfirm}><Modal.Container size="sm"><Modal.Dialog>
        <Modal.CloseTrigger aria-label="关闭" />
        <Modal.Header><Modal.Heading>切换到 Raw TOML？</Modal.Heading></Modal.Header>
        <Modal.Body className="stack">
          <p>以下分区还有未保存的草稿：{sectionKeys.filter((key) => dirty[key]).map((key) => ({ providers: "供应商", models: "模型目录", routes: "任务路由" })[key]).join("、")}。Raw TOML 是整文件编辑，请先保存草稿或放弃它们。</p>
        </Modal.Body>
        <Modal.Footer><Button variant="outline" slot="close">取消</Button>
          <Button variant="danger-soft" isDisabled={busy} onPress={discardAndSwitchToRaw}>放弃草稿并切换</Button>
          <Button isDisabled={busy} onPress={() => void switchToRawAfterSave()}>先保存再切换</Button></Modal.Footer>
      </Modal.Dialog></Modal.Container></Modal.Backdrop>
    </>}
  </>;
}

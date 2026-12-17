import { Button, Chip, Tabs, toast } from "@heroui/react";
import { BillingSettings } from "./billing-settings";
import { useWorkspaceSearch } from "./routing";
import { useEffect, useMemo, useState } from "react";
import { items, num, record, str, type ConfigBundle, type Fields, type Principal } from "./contracts";
import { locks } from "./config-fields";
import { DiscoveryDialog, type Listing, type Lookup } from "./discovery-dialog";
import { fallbackSchema, providerProtocol, type SchemaLike } from "./model-catalog";
import { ModelCatalogSection } from "./models-section";
import { readPresets } from "./presets";
import { ProviderSection, type CredentialEdit } from "./providers";
import { RouteEditor } from "./route-editor";

export type SectionKey = "providers" | "models" | "routes";
export type Sections = { providers: Fields[]; models: Fields[]; routes: Fields };
const sectionNames: Record<SectionKey, string> = { providers: "供应商", models: "模型目录", routes: "任务路由" };

function SectionBar({ name, busy, onSave, onDiscard, onPreview }: { name: string; busy: boolean; onSave: () => void; onDiscard: () => void; onPreview?: () => void }) {
  return <div className="section-bar" role="group" aria-label={name + "分区操作"}>
    <Chip size="sm" variant="soft" color="warning"><Chip.Label>{name} · 草稿未保存</Chip.Label></Chip>
    {onPreview && <Button size="sm" variant="secondary" isDisabled={busy} onPress={onPreview}>查看差异</Button>}
    <Button size="sm" variant="ghost" isDisabled={busy} onPress={onDiscard}>放弃草稿</Button>
    <Button size="sm" isDisabled={busy} onPress={onSave}>保存{name}</Button>
  </div>;
}

export function ModelsWorkspace({ bundle, principal, token, busy, current, published, dirty, onSection, onDiscard, onSave, onCredential, onRemoveProvider, onRemoveModel, testPayload, scrub, review, onPreview }: {
  bundle: ConfigBundle; principal?: Principal; token: string; busy: boolean; current: Sections; published: Sections; dirty: Record<SectionKey, boolean>;
  onSection: <K extends SectionKey>(key: K, value: Sections[K]) => void;
  onDiscard: (key: SectionKey) => void;
  onSave: (overrides: Partial<Sections>) => Promise<boolean>;
  onPreview?: (overrides: Partial<Sections>) => void;
  review?: React.ReactNode;
  onCredential: (providerId: string, credential?: CredentialEdit) => void;
  onRemoveProvider: (providerId: string, cascade: boolean) => Promise<void>;
  onRemoveModel: (modelId: string) => Promise<void>;
  testPayload: (id: string) => Fields; scrub: (value: string, requestKey?: string) => string;
}) {
  const search = useWorkspaceSearch();
  const [section, setSection] = useState<SectionKey | "billing">(() => search.get("section") === "billing" ? "billing" : "providers");
  useEffect(() => { if (search.get("section") === "billing") setSection("billing"); }, [search]);
  const [discovery, setDiscovery] = useState<{ provider?: string }>();
  const [discovered, setDiscovered] = useState(new Map<string, Listing>());
  const presets = useMemo(() => readPresets(bundle.presets), [bundle.presets]);
  const schema: SchemaLike = bundle.model_schema ?? fallbackSchema;
  const embedding = principal?.model_routing?.embedding_space;
  const locked = locks(bundle);
  const dimensionLocked = Boolean(embedding?.dimension_locked || locked.some((path) => path.endsWith("memory_embedder.dimension")));
  const firstEmbed = items(record(published.routes.memory_embedder).models)[0];
  const dimension = embedding?.dimension ?? num(schema.embedding_dimension) ?? num(published.models.find((m) => m.id === firstEmbed)?.dimension);
  const providers = current.providers.map((provider) => ({ ...provider, id: str(provider.id), presetKinds: presets.find(preset => preset.id === provider.preset)?.kinds, protocol: providerProtocol(provider, presets,
    principal?.model_routing?.providers.find((row) => row.id === provider.id)?.protocol) }));
  const savedIds = published.providers.map((row) => str(row.id));
  const discoverableIds = dirty.providers ? savedIds.filter(id => JSON.stringify(current.providers.find(p => p.id === id)) ===
    JSON.stringify(published.providers.find(p => p.id === id))) : savedIds;
  const lookup: Lookup = { token, version: bundle.version, scrub, onResult: listing => {
    setDiscovered(all => new Map(all).set(listing.providerId, listing));
  } };
  const overrides = section === "billing" ? {} : { [section]: current[section] };

  function updateModels(changes: Fields[]) {
    const updates = new Map(changes.map(model => [model.id, model]));
    onSection("models", current.models.map(model => updates.get(model.id) ?? model));
    toast.success("已将 " + changes.length + " 个模型的资料更新到草稿。");
  }

  function open(providerId?: string) {
    setDiscovery({ provider: providerId });
  }

  return <div className="stack models-workspace">
    <Tabs variant="secondary" selectedKey={section} onSelectionChange={(key) => setSection(key as SectionKey | "billing")} className="studio-tabs">
      <Tabs.ListContainer><Tabs.List aria-label="模型配置分区">
        {(Object.keys(sectionNames) as SectionKey[]).map((key) => <Tabs.Tab key={key} id={key}>{sectionNames[key]}
          {dirty[key] && <span className="draft-dot" aria-label="有未保存草稿" />}<Tabs.Indicator /></Tabs.Tab>)}
        <Tabs.Tab id="billing">计费设置<Tabs.Indicator /></Tabs.Tab>
      </Tabs.List></Tabs.ListContainer>
    </Tabs>
    {section === "providers" && <>
      <ProviderSection providers={current.providers} models={current.models} routes={current.routes} savedIds={savedIds} bundle={bundle}
        principal={principal} token={token} busy={busy} presets={presets}
        onChange={(next, id, credential) => { onCredential(id, credential); onSection("providers", next); }}
        onSave={(next) => onSave({ providers: next })} onRemove={onRemoveProvider}
        onDiscover={(id) => { setSection("models"); open(id); }} testPayload={testPayload} scrub={scrub} />
    </>}
    {section === "models" && <>
      <ModelCatalogSection models={current.models} providers={providers} routes={current.routes} schema={schema} lockedDimension={dimension}
        dimensionLocked={dimensionLocked} discovered={discovered} busy={busy} onChange={(next) => onSection("models", next)}
        lookup={lookup} savedIds={discoverableIds} onUpdate={updateModels}
        onDelete={onRemoveModel} onDiscover={() => open()} />
    </>}
    {section === "routes" && <>
      <RouteEditor routes={current.routes} publishedRoutes={published.routes} models={current.models} providers={providers} schema={schema}
        busy={busy} routing={principal?.model_routing} dimensionLocked={dimensionLocked} dimension={dimension}
        onChange={(next) => onSection("routes", next)} />
    </>}
    {section === "billing" && principal && <BillingSettings token={token} models={published.models} providers={published.providers} presets={presets} busy={busy} />}
    {section !== "billing" && review}
    {section !== "billing" && dirty[section] && <SectionBar name={sectionNames[section]} busy={busy} onDiscard={() => onDiscard(section)}
      onSave={() => void onSave(overrides)} onPreview={onPreview && (() => onPreview(overrides))} />}
    {discovery && <DiscoveryDialog key={bundle.version} providers={providers} savedIds={discoverableIds} models={current.models} schema={schema}
      lockedDimension={dimensionLocked ? dimension : undefined} lookup={lookup} initialProvider={discovery.provider}
      onClose={() => setDiscovery(undefined)} onUpdate={updateModels}
      onAdd={(specs) => {
        onSection("models", [...current.models, ...specs]);
        setSection("models");
        toast.success("已将 " + specs.length + " 个模型加入模型目录草稿，保存后生效。");
      }} />}
  </div>;
}

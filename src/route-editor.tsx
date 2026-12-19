import { FieldSwitch } from "./field-switch";
import { useState } from "react";
import { Button, ListBox, Modal } from "@heroui/react";
import { LockKeyhole, TriangleAlert } from "lucide-react";
import { items, modelKindNames, num, record, str, taskRoles, taskRoleName, type Fields, type Principal } from "./contracts";
import { effectiveKind, modelFitsRole, roleRule, type SchemaLike } from "./model-catalog";
import { Picker } from "./picker";
import { CandidateChain, GenerationParameters } from "./ai-fields";

const judgeRoles = new Set(["attention_judge", "memory_retention_judge"]);

function acceptText(schema: SchemaLike, role: string) {
  const accepts = roleRule(schema, role)?.accepts;
  if (!accepts) return "";
  return "接受：" + accepts.map((kind) => kind === "chat" && accepts.includes("judge") ? "对话（桥接）" :
    modelKindNames[kind as keyof typeof modelKindNames] ?? kind).join(" / ");
}

export function RouteEditor({ routes, publishedRoutes, models, providers, schema, routing, dimensionLocked, dimension, busy, onChange }: {
  routes: Fields; publishedRoutes: Fields; models: Fields[]; providers: Fields[]; schema: SchemaLike; routing?: Principal["model_routing"];
  dimensionLocked: boolean; dimension?: number; busy: boolean; onChange: (next: Fields) => void;
}) {
  const roles = Array.from(new Set([...Object.keys(taskRoles), ...Object.keys(routes)]));
  const [selected, setSelected] = useState(roles[0]);
  const [quickOpen, setQuickOpen] = useState(false);
  const [generator, setGenerator] = useState("");
  const [embedder, setEmbedder] = useState("");
  const role = roles.includes(selected) ? selected : roles[0];
  const route = record(routes[role]);
  const candidates = items(route.models).filter((id): id is string => typeof id === "string");
  const protocol = (m: Fields) => str(providers.find(p => p.id === m.provider)?.protocol);
  const lockedSize = dimensionLocked ? dimension ?? null : undefined;
  const chainDimension = role === "memory_embedder" ? num(models.find(m => m.id === candidates[0])?.dimension) : undefined;
  const routeDimension = dimensionLocked ? lockedSize : chainDimension;
  // Acceptance comes from the backend's role table; the embedding space additionally pins one vector size.
  function accepts(target: string, model: Fields, size?: number | null) {
    if (!modelFitsRole(schema, target, model, protocol(model))) return false;
    if (target !== "memory_embedder") return true;
    const own = num(model.dimension);
    return own !== undefined && Number.isInteger(own) && own > 0 && (size === undefined || own === size);
  }
  const available = models.filter(m => accepts(role, m, routeDimension) && !candidates.includes(str(m.id)));
  const kindOf = (m: Fields) => effectiveKind(m, protocol(m));
  const bridge = (m: Fields) => judgeRoles.has(role) && kindOf(m) === "chat";
  const jevOnly = candidates.length > 0 && candidates.every(id => {
    const model = models.find(m => m.id === id);
    return model && protocol(model) === "typesafe_jev";
  });
  const generators = models.filter(m => accepts("language_speaker", m));
  const embedders = models.filter(m => accepts("memory_embedder", m, lockedSize));
  const quickTargets = Object.keys(taskRoles).filter(id => {
    if (items(record(routes[id]).models).length) return false;
    const model = models.find(m => m.id === (id === "memory_embedder" ? embedder : generator));
    return model && accepts(id, model, lockedSize);
  });
  const active = routing?.routes[role]?.active_model;

  const warnings: string[] = [];
  const candidateModels = candidates.flatMap(id => models.filter(m => m.id === id));
  if (judgeRoles.has(role)) {
    for (const model of candidateModels) {
      if (kindOf(model) === "chat" && record(model.metadata).supports_structured_output === false)
        warnings.push("对话模型 " + str(model.id) + " 不支持结构化输出，LLM JSON 判别可能不稳定。");
    }
  }
  const routeMax = num(route.max_output_tokens);
  if (routeMax !== undefined) {
    for (const model of candidateModels) {
      const limit = num(record(model.metadata).max_output);
      if (limit !== undefined && routeMax > limit) warnings.push("路由最大输出 " + routeMax + " 超过模型 " + str(model.id) + " 的上限 " + limit + "。");
    }
  }
  const publishedFirst = items(record(publishedRoutes.memory_embedder).models)[0];
  if (role === "memory_embedder" && (routing?.embedding_space?.identity_drift === true ||
      (candidates.length > 0 && publishedFirst !== undefined && candidates[0] !== publishedFirst))) {
    warnings.push("更换嵌入模型会让新旧向量混入同一向量库，建议仅在新实例上更换。");
  }

  function edit(patch: Fields) {
    onChange({ ...routes, [role]: { models: [], fallback_to_offline: true, ...route, ...patch } });
  }
  const choices = models.map(model => {
    const preset = str(providers.find(p => p.id === model.provider)?.preset) || str(model.provider);
    const badge = bridge(model) ? "LLM JSON 判别桥接" : undefined;
    return { id: str(model.id), label: str(model.id) + (badge ? " · " + badge : ""), detail: str(model.provider), preset, badge };
  });
  return <section className="form-section route-section">
    <div className="section-title"><h3>认知模块与候选链</h3><div className="wrap-actions">
      {dimensionLocked && <span className="inline-flex items-center gap-1 text-xs text-muted"><LockKeyhole size={14} />向量维度 {dimension ?? "锁定"}</span>}
      <Button size="sm" variant="outline" isDisabled={busy} onPress={() => {
        const first = generators[0];
        setGenerator(str(first?.id));
        setEmbedder(str(embedders.find(m => m.provider === first?.provider)?.id));
        setQuickOpen(true);
      }}>快速填充基础路由</Button></div></div>
    <Modal.Backdrop isOpen={quickOpen} onOpenChange={setQuickOpen}><Modal.Container size="md"><Modal.Dialog>
      <Modal.CloseTrigger /><Modal.Header><Modal.Heading>快速填充基础路由</Modal.Heading></Modal.Header>
      <Modal.Body className="stack"><Picker label="通用生成模型" value={generator}
        options={generators.map(m => [str(m.id), str(m.id) + " · " + str(m.provider)])} onChange={id => {
          setGenerator(id);
          const provider = generators.find(m => m.id === id)?.provider;
          setEmbedder(str(embedders.find(m => m.provider === provider)?.id));
        }} />
        <Picker label="向量嵌入模型（可选）" value={embedder} options={[["","跳过嵌入路由"], ...embedders.map(m => [str(m.id), str(m.id) + " · " + str(m.provider)] as const)]} onChange={setEmbedder} />
        <p className="small-note" role="status">{quickTargets.length ? "将补全 " + quickTargets.map(taskRoleName).join("、") : "当前选择没有可补全的空路由。"} 已配置的候选链保留原顺序。</p>
      </Modal.Body><Modal.Footer><Button slot="close" variant="outline">取消</Button><Button isDisabled={busy || !quickTargets.length} onPress={() => {
        const next = { ...routes };
        for (const id of quickTargets) next[id] = { fallback_to_offline:true, ...record(routes[id]), models:[id === "memory_embedder" ? embedder : generator] };
        onChange(next); setQuickOpen(false);
      }}>填充 {quickTargets.length} 个空路由</Button></Modal.Footer>
    </Modal.Dialog></Modal.Container></Modal.Backdrop>
    <div className="route-workbench">
      <ListBox aria-label="选择认知模块" className="route-modules" selectionMode="single" disallowEmptySelection
        selectedKeys={[role]} onSelectionChange={(keys) => { if (keys !== "all" && keys.size) setSelected(String([...keys][0])); }}>
        {roles.map((id) => <ListBox.Item key={id} id={id} textValue={taskRoleName(id)}>
          <span>{taskRoleName(id)}</span><ListBox.ItemIndicator />
        </ListBox.Item>)}
      </ListBox>
      <div className="route-compact-picker"><Picker label="选择认知模块" value={role} options={roles.map((id) => [id, taskRoleName(id)])} onChange={setSelected} /></div>
      <section className="route-inspector" aria-label={taskRoleName(role) + "候选链"}>
        <header><h4>{taskRoleName(role)}</h4><span>凭据就绪候选 <b>{active || "暂无"}</b></span></header>
        {acceptText(schema, role) && <p className="small-note" data-testid="role-accepts">{acceptText(schema, role)}</p>}
        <CandidateChain catalog={choices} order={candidates} disabled={busy}
          eligible={choices.filter(item => available.some(model => model.id === item.id))}
          onChange={models => edit({ models })} />
        {warnings.map(text => <p key={text} className="route-warning" role="status"><TriangleAlert aria-hidden="true" />{text}</p>)}
        {judgeRoles.has(role) && candidates.length > 1 && <p className="small-note">首选置信度低于 confidence_low 时，级联至次选模型复核。</p>}
        {jevOnly && <p className="small-note">Jev 判别协议使用确定性校准概率，无需采样温度。</p>}
        <div className="form-flow route-parameters">
          {role !== "memory_embedder" && !jevOnly && <GenerationParameters value={route} disabled={busy} onChange={edit} />}
          <FieldSwitch label="允许离线回退" isSelected={route.fallback_to_offline !== false} isDisabled={busy} onChange={(next) => edit({fallback_to_offline: next})} />
        </div>
      </section>
    </div>
  </section>;
}

import { Button, Chip, ComboBox, Input, Label, ListBox, TextField } from "@heroui/react";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { num, type Fields } from "./contracts";
import { ProviderMark } from "./provider-mark";
import { Picker } from "./picker";

export interface CatalogChoice {
  id: string;
  label: string;
  detail?: string;
  preset?: string;
  badge?: string;
}

export function CatalogPicker({ choices, label, value, disabled, onChange, placeholder, searchable }: {
  choices: CatalogChoice[]; label: string; value: string; disabled?: boolean; onChange: (id: string) => void;
  placeholder?: string; searchable?: boolean;
}) {
  const current = choices.find(choice => choice.id === value);
  if (!searchable && choices.length <= 12) {
    return <Picker label={label} value={value} disabled={disabled || !choices.length} placeholder={placeholder}
      onChange={onChange} options={choices.map(choice => [choice.id, choice.label])} />;
  }
  return <ComboBox fullWidth className="min-w-0" isDisabled={disabled || !choices.length}
    value={current?.id ?? null} onChange={id => { if (id !== null) onChange(String(id)); }}>
    <Label>{label}</Label>
    <ComboBox.InputGroup><Input placeholder={placeholder ?? "输入名称搜索"} /><ComboBox.Trigger /></ComboBox.InputGroup>
    <ComboBox.Popover><ListBox items={choices} renderEmptyState={() => <p className="small-note p-3">没有匹配的选项</p>}>
      {item => <ListBox.Item id={item.id} textValue={item.label}>
        {item.preset && <ProviderMark id={item.preset} />}
        <div className="grid min-w-0 gap-0.5"><Label className="wrap-anywhere">{item.label}</Label>
          {item.detail && <small className="text-muted wrap-anywhere">{item.detail}</small>}</div>
        <ListBox.ItemIndicator />
      </ListBox.Item>}
    </ListBox></ComboBox.Popover>
  </ComboBox>;
}

// The caller owns eligibility, policy and persistence. This editor only changes the ordered IDs.
export function CandidateChain({ order, catalog, eligible, disabled, onChange, label = "添加候选" }: {
  order: string[]; catalog: CatalogChoice[]; eligible: CatalogChoice[]; disabled?: boolean;
  onChange: (next: string[]) => void; label?: string;
}) {
  const available = eligible.filter(item => !order.includes(item.id));
  function move(index: number, offset: number) {
    const next = [...order];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange(next);
  }
  return <>
    <div className="candidate-window" tabIndex={order.length > 2 ? 0 : undefined} role="region" aria-label="候选模型">
      {order.length ? <ol className="candidate-list" aria-label="模型尝试顺序">{order.map((id, index) => {
        const model = catalog.find(m => m.id === id);
        return <li key={id}>
          <ProviderMark id={model?.preset ?? ""} />
          <div className="candidate-model"><strong>{id}</strong>
            <small>{index === 0 ? "首选" : "回退 " + index}{model?.detail && " · " + model.detail}</small>
            {model?.badge && <Chip size="sm" variant="soft">{model.badge}</Chip>}
            {!model && <small className="text-danger">此模型已不可用</small>}
          </div>
          <div className="candidate-actions">
            <Button type="button" variant="ghost" size="sm" isIconOnly aria-label={"上移 " + id} isDisabled={disabled || !index} onPress={() => move(index, -1)}><ArrowUp /></Button>
            <Button type="button" variant="ghost" size="sm" isIconOnly aria-label={"下移 " + id} isDisabled={disabled || index === order.length-1} onPress={() => move(index, 1)}><ArrowDown /></Button>
            <Button type="button" variant="ghost" size="sm" isIconOnly aria-label={"移除 " + id} isDisabled={disabled} onPress={() => onChange(order.filter(item => item !== id))}><Trash2 /></Button>
          </div>
        </li>;
      })}</ol> : <p className="empty-copy">尚无候选模型。</p>}
    </div>
    <CatalogPicker label={label} placeholder={available.length ? "选择模型" : "没有兼容的候选模型"} value=""
      disabled={disabled} choices={available} onChange={id => onChange([...order, id])} />
  </>;
}

export function GenerationParameters({ value, disabled, onChange }: {
  value: Fields; disabled?: boolean; onChange: (patch: Fields) => void;
}) {
  return <>
    <TextField fullWidth className="form-field" isDisabled={disabled}><Label>温度</Label>
      <Input type="number" min="0" step="0.05" placeholder="默认" value={num(value.temperature) ?? ""}
        onChange={e => onChange({temperature: Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : undefined})} /></TextField>
    <TextField fullWidth className="form-field" isDisabled={disabled}><Label>最大输出 Token</Label>
      <Input type="number" min="1" step="1" placeholder="默认" value={num(value.max_output_tokens) ?? ""}
        onChange={e => onChange({max_output_tokens: Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : undefined})} /></TextField>
  </>;
}

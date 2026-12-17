import { Button, Input, Label, TextField } from "@heroui/react";
import { useState } from "react";

type Props = {
  label: string;
  entries: Record<string, string>;
  onChange: (entries: Record<string, string>) => void;
  disabled?: boolean;
  lockedKey?: (key: string) => boolean;
};

export function StringMapEditor({label, entries, onChange, disabled, lockedKey}: Props) {
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [error, setError] = useState("");
  const rows = Object.entries(entries);
  function available(key: string) {
    return Boolean(key && !Object.hasOwn(entries, key) && !lockedKey?.(key));
  }
  return <fieldset className="field-wide field-group-body"><legend>{label}</legend>
    {rows.map(([key, value], index) => {
      const locked = disabled || lockedKey?.(key) || value === "[redacted]";
      return <div key={key} className="form-flow">
        <TextField isReadOnly={locked}><Label>键名 {index + 1}</Label><Input defaultValue={key} onBlur={event => {
          const next = event.target.value.trim();
          if (next === key) return;
          if (!available(next)) { event.target.value = key; setError("键名重复、为空或已锁定。"); return; }
          onChange(Object.fromEntries(rows.map(([name, v]) => [name === key ? next : name, v])));
          setError("");
        }} /></TextField>
        <TextField value={value} isReadOnly={locked} onChange={next => onChange({...entries, [key]:next})}>
          <Label>键值 {index + 1}</Label><Input /></TextField>
        <Button size="sm" variant="ghost" type="button" aria-label={"移除条目 " + key} isDisabled={locked}
          onPress={() => onChange(Object.fromEntries(rows.filter(([name]) => name !== key)))}>移除</Button>
      </div>;
    })}
    <div className="form-flow">
      <TextField value={newKey} isDisabled={disabled} onChange={setNewKey}><Label>新键名</Label><Input /></TextField>
      <TextField value={newValue} isDisabled={disabled} onChange={setNewValue}><Label>新键值</Label><Input /></TextField>
      <Button size="sm" variant="outline" type="button" isDisabled={disabled || !available(newKey.trim())} onPress={() => {
        onChange({...entries,[newKey.trim()]:newValue}); setNewKey(""); setNewValue(""); setError("");
      }}>新增条目</Button>
    </div>
    {error && <small role="alert">{error}</small>}
  </fieldset>;
}

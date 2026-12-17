import { Label, ListBox, Select } from "@heroui/react";

export function Picker({ label, value, options, onChange, disabled, placeholder }: {
  label: string; value: string; options: readonly (readonly [string, string])[];
  onChange: (value: string) => void; disabled?: boolean; placeholder?: string;
}) {
  return <Select className="min-w-0" fullWidth value={options.some(([key]) => key === value) ? value : null}
    onChange={(key) => { if (key !== null) onChange(String(key)); }} isDisabled={disabled} placeholder={placeholder}>
    <Label>{label}</Label><Select.Trigger><Select.Value /><Select.Indicator /></Select.Trigger>
    <Select.Popover><ListBox>{options.map(([key, text]) => <ListBox.Item id={key} key={key} textValue={text}>
      {text}<ListBox.ItemIndicator />
    </ListBox.Item>)}</ListBox></Select.Popover>
  </Select>;
}

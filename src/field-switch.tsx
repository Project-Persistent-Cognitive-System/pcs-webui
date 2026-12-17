import { Label, Switch } from "@heroui/react";
import type { ComponentProps, ReactNode } from "react";

type FieldSwitchProps = Omit<ComponentProps<typeof Switch>, "children" | "className"> & { label: ReactNode; className?: string };

export function FieldSwitch({ label, className, ...props }: FieldSwitchProps) {
  return <Switch {...props} className={["field-switch", className].filter(Boolean).join(" ")}>
    <Switch.Content><Switch.Control><Switch.Thumb /></Switch.Control><Label>{label}</Label></Switch.Content>
  </Switch>;
}

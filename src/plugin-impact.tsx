import { Button, Link, Modal } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import type { Validation } from "./contracts";
import { paths } from "./routing";

export function PluginImpact({ result, link = false }: { result?: Validation; link?: boolean }) {
  const impacts = result?.plugin_impacts;
  if (!impacts?.length) return null;
  const blocked = impacts.some(row => row.change === "removed");
  return <div className="grid min-w-0 gap-2 text-sm">
    <strong>受影响的插件引用</strong>
    <ul className="divide-y divide-separator">
      {impacts.map(({instance,field,id,change,kind}, i) =>
        <li key={i} className="flex flex-wrap justify-between gap-2 py-2 wrap-anywhere">
          {link ? <Link href={paths.plugins + "?instance=" + encodeURIComponent(instance)}>{instance} / {field}</Link>
            : <span>{instance} / {field}</span>}
          <span>{kind === "provider" ? "供应商" : "模型"} {id} · {change === "removed" ? "引用将失效" : "配置变更"}</span>
        </li>)}
    </ul>
    <p className="small-note">{blocked ? "请先在插件设置中替换失效引用，再重新校验。当前草稿会保留。" :
      "这些插件引用了即将更新的目录项。插件专用密钥和调用权限保持不变。"}</p>
  </div>;
}

// The same in-flight save owns both the validated request and its one-time consent.
export function usePluginConfirmation() {
  const [pending, setPending] = useState<Validation>();
  const decision = useRef<((ok:boolean) => void) | undefined>(undefined);
  useEffect(() => () => { decision.current?.(false); decision.current = undefined; }, []);
  function finish(ok:boolean) {
    decision.current?.(ok);
    decision.current = undefined;
    setPending(undefined);
  }
  function confirmChanges(result:Validation) {
    if (!result.plugin_impacts?.length) return Promise.resolve(true);
    if (decision.current) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      decision.current = resolve;
      setPending(result);
    });
  }
  const dialog = <Modal.Backdrop isOpen={Boolean(pending)} onOpenChange={open => { if(!open) finish(false); }}>
    <Modal.Container><Modal.Dialog>
      <Modal.Header><Modal.Heading>确认关联变更</Modal.Heading></Modal.Header>
      <Modal.Body className="stack"><PluginImpact result={pending} />
        {!pending?.plugin_confirmation && <p role="alert">未取得确认凭证，请重新校验。</p>}
      </Modal.Body>
      <Modal.Footer><Button variant="ghost" onPress={() => finish(false)}>继续编辑</Button>
        <Button onPress={() => finish(true)} isDisabled={!pending?.plugin_confirmation ||
          pending.plugin_impacts?.some(i => i.change === "removed")}>确认更新关联项</Button></Modal.Footer>
    </Modal.Dialog></Modal.Container>
  </Modal.Backdrop>;
  return { confirmChanges, dialog };
}

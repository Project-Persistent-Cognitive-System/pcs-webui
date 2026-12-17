import { Button, Chip, Tooltip } from "@heroui/react";
import { FileTrigger } from "react-aria-components";
import { ImagePlus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function encodeImage(file: File): Promise<{ media_type: string; data_base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("图片读取失败，请重新选择。"));
    reader.onload = () => resolve({ media_type: file.type, data_base64: String(reader.result).split(",")[1] });
    reader.readAsDataURL(file);
  });
}

// Keep local bytes off URL attributes and retain the gateway's same-origin image policy.
function Thumbnail({ file }: { file: File }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setFailed(false);
    const element = canvas.current;
    const context = element?.getContext("2d");
    context?.clearRect(0, 0, 80, 80);
    if (!context || !window.createImageBitmap) { setFailed(true); return; }
    void createImageBitmap(file).then(bitmap => {
      if (active) {
        const size = Math.min(bitmap.width, bitmap.height);
        context.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 80, 80);
      }
      bitmap.close();
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [file]);
  return failed ? <ImagePlus aria-hidden="true" /> :
    <canvas ref={canvas} width={80} height={80} className="size-10 rounded-lg bg-surface-tertiary" aria-hidden="true" />;
}

export function ImageAttachments({ files, onChange, disabled, compact = false }: {
  files: File[]; onChange: (files: File[]) => void; disabled: boolean; compact?: boolean;
}) {
  const [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  function select(list: FileList | null) {
    if (disabled || !list?.length) return;
    const all = [...files, ...Array.from(list)];
    const message = all.some(file => !file.type.startsWith("image/") || !file.size) ? "请选择非空图片。" :
      all.length > 16 ? "每次最多选择 16 张图片。" :
      all.reduce((sum, file) => sum + file.size, 0) > 10 * 1024 * 1024 ? "图片合计不能超过 10 MiB。" : "";
    setError(message);
    if (!message) onChange(all);
  }
  useEffect(() => {
    const form = root.current?.closest("form");
    function paste(event: ClipboardEvent) {
      if (!disabled && event.clipboardData?.files.length && !event.defaultPrevented) {
        event.preventDefault();
        select(event.clipboardData.files);
      }
    }
    form?.addEventListener("paste", paste);
    return () => form?.removeEventListener("paste", paste);
  });
  const previews = <>
    {files.map((file, index) => <div className="attachment-tile" key={index} title={file.name}>
      <Thumbnail file={file} /><Chip size="sm" variant="soft">{index + 1}</Chip>
      <Button isIconOnly size="sm" type="button" variant="ghost" aria-label={"移除第 " + (index + 1) + " 张图片 " + file.name}
        isDisabled={disabled} onPress={() => { setError(""); onChange(files.filter((_, i) => i !== index)); }}><X /></Button>
    </div>)}
    {error && <p className="field-error" role="alert">{error}</p>}
  </>;
  const count = files.length ? " " + files.length + "/16" : "";
  return <div className={compact ? "composer-attachments" : "image-attachments"} ref={root}>
    {compact && (files.length > 0 || error) && <div className="composer-files" role="group" aria-label={"已选图片" + count}>{previews}</div>}
    <FileTrigger acceptedFileTypes={["image/*"]} allowsMultiple onSelect={select}>
      {compact ? <Tooltip delay={250}>
        <Button isIconOnly type="button" variant="ghost" aria-label="添加图片" isDisabled={disabled}><Plus /></Button>
        <Tooltip.Content>添加图片{count}</Tooltip.Content>
      </Tooltip> : <Button size="sm" type="button" variant="secondary" isDisabled={disabled}><ImagePlus data-icon="inline-start" />添加图片{count}</Button>}
    </FileTrigger>
    {!compact && previews}
  </div>;
}

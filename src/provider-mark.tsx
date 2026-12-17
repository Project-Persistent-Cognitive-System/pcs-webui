import azureAi from "@lobehub/icons-static-svg/icons/azureai-color.svg?no-inline";
import claude from "@lobehub/icons-static-svg/icons/claude-color.svg?no-inline";
import deepseek from "@lobehub/icons-static-svg/icons/deepseek-color.svg?no-inline";
import gemini from "@lobehub/icons-static-svg/icons/gemini-color.svg?no-inline";
import moonshot from "@lobehub/icons-static-svg/icons/moonshot.svg?no-inline";
import ollama from "@lobehub/icons-static-svg/icons/ollama.svg?no-inline";
import openai from "@lobehub/icons-static-svg/icons/openai.svg?no-inline";
import openrouter from "@lobehub/icons-static-svg/icons/openrouter.svg?no-inline";
import qwen from "@lobehub/icons-static-svg/icons/qwen-color.svg?no-inline";
import siliconcloud from "@lobehub/icons-static-svg/icons/siliconcloud-color.svg?no-inline";
import vllm from "@lobehub/icons-static-svg/icons/vllm-color.svg?no-inline";
import minimax from "@lobehub/icons-static-svg/icons/minimax-color.svg?no-inline";
import mistral from "@lobehub/icons-static-svg/icons/mistral-color.svg?no-inline";
import volcengine from "@lobehub/icons-static-svg/icons/volcengine-color.svg?no-inline";
import xai from "@lobehub/icons-static-svg/icons/xai.svg?no-inline";
import zhipu from "@lobehub/icons-static-svg/icons/zhipu-color.svg?no-inline";
import { FlaskConical, ScanSearch, Server, Workflow } from "lucide-react";

const brands = new Map<string, { src: string; monochrome?: boolean }>([
  ["openai", { src: openai, monochrome: true }],
  ["openai_responses", { src: openai, monochrome: true }],
  ["azure_openai", { src: azureAi }],
  ["anthropic", { src: claude }],
  ["gemini", { src: gemini }],
  ["deepseek", { src: deepseek }],
  ["openrouter", { src: openrouter, monochrome: true }],
  ["siliconflow", { src: siliconcloud }],
  ["dashscope", { src: qwen }],
  ["moonshot", { src: moonshot, monochrome: true }],
  ["ollama", { src: ollama, monochrome: true }],
  ["vllm", { src: vllm }],
  ["zhipu", { src: zhipu }],
  ["volcengine", { src: volcengine }],
  ["minimax", { src: minimax }],
  ["mistral", { src: mistral }],
  ["xai", { src: xai, monochrome: true }],
]);

const symbols = new Map([["typesafe_jev", ScanSearch], ["sglang", Workflow], ["mock", FlaskConical]]);

export function ProviderMark({ id }: { id: string }) {
  const brand = brands.get(id);
  const Symbol = symbols.get(id) ?? Server;
  return <span className="provider-mark" aria-hidden="true">
    {brand ? <img src={brand.src} alt="" width={24} height={24} data-monochrome={brand.monochrome || undefined} /> : <Symbol strokeWidth={1.7} />}
  </span>;
}

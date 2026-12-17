export const axes = ["energy", "certainty", "competence", "affiliation"] as const;
export type RootDrives = Record<typeof axes[number], number>;
export type PreviewPrior = { setpoints: RootDrives; eps_min: number; eps_max: number };

const finite = (value: number) => Number.isFinite(value) ? value : 0;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

// Mirrors mind.rs::limits and derive_modulators, including invalid-input handling.
export function computeModulators(roots: RootDrives, prior: PreviewPrior, emotionIntensity = 0) {
  const valid = prior.eps_min > 0 && prior.eps_max < 1 && prior.eps_min < prior.eps_max;
  const low = valid ? prior.eps_min : 0.02;
  const high = valid ? prior.eps_max : 0.98;
  const bounded = (n: number) => clamp(finite(n), low, high);
  let distance = 0;
  let radius = 0;
  for (const key of axes) {
    const target = bounded(prior.setpoints[key]);
    distance += (bounded(roots[key]) - target) ** 2;
    radius += Math.max((target - low) ** 2, (high - target) ** 2);
  }
  const deviation = radius > 0 ? clamp(distance / radius, 0, 1) : 0;
  const emotion = clamp(finite(emotionIntensity), 0, 1);
  const energy = bounded(roots.energy);
  const certainty = bounded(roots.certainty);
  const competence = bounded(roots.competence);
  const arousal = clamp((0.25 + 0.55 * deviation + 0.45 * emotion) * (0.50 + 0.50 * energy), 0.05, 0.98);
  return {
    arousal,
    selection_threshold: clamp(0.45 + 0.35 * (1 - energy) - 0.15 * (1 - certainty), 0.15, 0.88),
    resolution_level: clamp(0.65 * energy + 0.35 * competence - 0.25 * Math.max(0, arousal - 0.75), 0.05, 0.98),
  };
}

// Piecewise interpolation used by attention.rs::merge_window.
export function predictMergeWindowMs(arousal: number) {
  const a = clamp(Number.isFinite(arousal) ? arousal : 0.5, 0, 1);
  const ms = a <= 0.3 ? 800 - a * (400 / 0.3)
    : a < 0.7 ? 400 - (a - 0.3) * (300 / 0.4)
    : 100 - (a - 0.7) * (50 / 0.3);
  return Math.round(ms);
}

export function predictRecallLimit(resolution: number) {
  return Math.round(2 + 8 * resolution);
}

export function formatDmnThreshold(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const minutes = Math.floor(ms / 60000);
  const seconds = (ms % 60000) / 1000;
  return minutes ? minutes + "m " + seconds + "s" : seconds + "s";
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u;
const utf8 = new TextEncoder();

export function estimatePrefixTokens(text: string) {
  let tenths = 0;
  for (const glyph of text) {
    if (cjk.test(glyph)) tenths += 15;
    else tenths += glyph.codePointAt(0)! < 128 ? 3 : utf8.encode(glyph).length * 3;
  }
  return Math.ceil(tenths / 10);
}

export function personaBudget(persona: Record<string, unknown>) {
  const prefix = {
    name: persona.display_name ?? "", identity: persona.identity_summary ?? "",
    values: persona.core_values ?? [], style: persona.speaking_style ?? "", examples: persona.dialogue_examples ?? [],
  };
  const tokens = estimatePrefixTokens("<persona>\n" + JSON.stringify(prefix) + "\n</persona>\n");
  const tone = tokens < 400 ? "success" : tokens <= 500 ? "warning" : "danger";
  return { tokens, tone } as const;
}

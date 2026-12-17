import assert from "node:assert/strict";
import test from "node:test";
import { computeModulators, predictMergeWindowMs, predictRecallLimit, formatDmnThreshold, estimatePrefixTokens, personaBudget } from "../src/dynamics-preview.ts";

const roots = { energy:0.78, certainty:0.65, competence:0.72, affiliation:0.55 };
const prior = { setpoints:roots, eps_min:0.02, eps_max:0.98 };
const near = (actual, expected) => assert.ok(Math.abs(actual-expected) < 1e-12, `${actual} ≠ ${expected}`);

test("resting setpoints reproduce Rust's three modulators", () => {
  const m = computeModulators(roots,prior);
  near(m.arousal,0.2225);
  near(m.selection_threshold,0.4745);
  near(m.resolution_level,0.759);
  assert.equal(predictRecallLimit(m.resolution_level),8);
});

test("deviation uses all four axes, normalized by their farthest reachable corners", () => {
  const center = { energy:0.5, certainty:0.5, competence:0.5, affiliation:0.5 };
  const p = { setpoints:center, eps_min:0.1, eps_max:0.9 };
  near(computeModulators({ ...center, affiliation:0.9 },p).arousal, (0.25 + 0.55/4)*0.75);
  const corner = { energy:0.9, certainty:0.1, competence:0.9, affiliation:0.1 };
  const m = computeModulators(corner,p,3);
  near(m.arousal,0.98);
  near(m.resolution_level,0.8425);
  near(m.selection_threshold,0.35);
});

test("out-of-range roots, invalid bounds and nonfinite values follow Rust fallbacks", () => {
  const result = computeModulators({ ...roots, energy:NaN, competence:Infinity },{ ...prior, eps_min:1, eps_max:-1 },NaN);
  assert.deepEqual(result,computeModulators({ ...roots, energy:0.02, competence:0.02 },prior,0));
  assert.equal(result.resolution_level,0.05);
  const invalid = { ...roots, certainty:NaN };
  assert.deepEqual(computeModulators(roots,{ ...prior,setpoints:invalid }),computeModulators(roots,{ ...prior,setpoints:{ ...roots,certainty:0.02 } }));
});

test("fatigue changes only energy and scenario outputs use the v0.6 rounding rules", () => {
  near(computeModulators(roots,prior).selection_threshold,0.4745);
  near(computeModulators({...roots,energy:0.30+0.02},prior).selection_threshold,0.6355);
  assert.equal(predictRecallLimit(0.3125),5);
  assert.equal(predictRecallLimit(0.05),2);
  assert.equal(predictRecallLimit(0.98),10);
});

test("attention merge window interpolates between the four Rust knots and bounds invalid arousal", () => {
  for (const [arousal, ms] of [[-1,800],[0,800],[0.15,600],[0.3,400],[0.32,385],[0.5,250],
    [0.7,100],[0.755,91],[1,50],[1.4,50],[NaN,250],[Infinity,250]]) {
    assert.equal(predictMergeWindowMs(arousal), ms, String(arousal));
  }
});

test("idle formatting retains residual seconds including subsecond thresholds", () => {
  assert.deepEqual([0,500,59000,60000,185250,-1,Infinity].map(formatDmnThreshold),
    ["0s","0.5s","59s","1m 0s","3m 5.25s","—","—"]);
});

test("budget counts CJK code points, ASCII and remaining UTF-8 bytes", () => {
  assert.equal(estimatePrefixTokens(""),0);
  assert.equal(estimatePrefixTokens("0123456789"),3);
  assert.equal(estimatePrefixTokens("中𠀀かな한！"),9);
  assert.equal(estimatePrefixTokens("é😀"),2);
});

test("budget counts only the serialized static prompt including escapes and delimiters", () => {
  const persona = { display_name:"示例", identity_summary:'换行\n"quoted"', core_values:["a"], speaking_style:"简短", dialogue_examples:[{context:"?",reply:"!"}] };
  const json = JSON.stringify({name:"示例",identity:'换行\n"quoted"',values:["a"],style:"简短",examples:[{context:"?",reply:"!"}]});
  assert.equal(personaBudget(persona).tokens,estimatePrefixTokens("<persona>\n"+json+"\n</persona>\n"));
  assert.deepEqual(personaBudget({...persona, persona_id:"a".repeat(900), dynamics_prior:prior}),personaBudget(persona));
});

test("budget distinguishes the ideal, near-limit and over-budget boundaries", () => {
  const tones = new Map();
  for (let n=1100; n<=1700; n++) {
    const result = personaBudget({speaking_style:"a".repeat(n)});
    tones.set(result.tokens,result.tone);
  }
  assert.deepEqual([399,400,500,501].map(n=>tones.get(n)),["success","warning","warning","danger"]);
});

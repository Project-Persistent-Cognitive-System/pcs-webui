import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { scopeEntries } from "../src/trace-data.ts";
import { decisionEvidence, decisionTitle, goalEvents, resultTitle, reviewMoments } from "../src/agency-history.ts";

const concern = randomUUID(), goal = randomUUID(), wave = randomUUID();
const offer = {
  id:1, kind:"AgencyDecision", run:"A", data:{
    source:"concern", disposition:"offered", arena_key:"studio", trigger_seq:4, wave_id:null,
    concern_id:concern, concern_revision:2, goal_id:null, goal_revision:null, proposed:false, action_count:0,
    competition:{ value:0.43, alternative:0, candidates:1, effort:0.08, switching:0 },
  },
};
const reply = { ...offer, id:2, data:{ ...offer.data, disposition:"adopted", proposed:true,
  wave_id:wave, goal_id:goal, goal_revision:1, competition:undefined } };

test("复核机会只在同一运行、场域、触发且结果唯一时与决定合并", () => {
  const list = [reply, offer, { ...offer, id:3, run:"B" },
    { ...offer, id:4, data:{ ...offer.data, arena_key:"elsewhere" } },
    { ...offer, id:5, data:{ ...offer.data, trigger_seq:44 } }];
  const { moments } = reviewMoments(list, {});
  assert.equal(moments.length, 4);
  assert.equal(moments[0].offer, offer);
  assert.equal(moments[0].competition.value, 0.43);
  assert.ok(moments.slice(1).every(item => !item.offer && item.data.wave_id === null));
  assert.equal(reviewMoments([...list, { ...reply, id:6 }], {}).moments.length, 6);
  assert.equal(reviewMoments(list, { goal_id:goal }).moments[0].offer, undefined);
  assert.equal(reviewMoments(list, { run_id:"B", arena_key:"studio", trigger_seq:4 }).moments.length, 1);
  assert.equal(reviewMoments([{ ...reply, data:{ ...reply.data, disposition:"new_kind" } }], {}).unrecognized, 1);
  assert.equal(decisionTitle({ ...reply.data, disposition:"declined" }), "这次明确搁置");
  for (const source of ["goal","observation","drive"]) assert.doesNotMatch(
    decisionTitle({ ...reply.data, source, disposition:"declined" }), /明确搁置/);
});

test("快照原文需要唯一的波次和场域，历史广播独立核对，当前关切不能替代原文", () => {
  const moment = reviewMoments([reply], {}).moments[0];
  const note = { wave_id:wave, arena_key:"studio", topic:"联调", note:"当时的记录" };
  const broadcast = { run:"A", kind:"ConsciousWaveBroadcast", data:{ wave_id:wave, arena_key:"studio" } };
  const wrong = [{ ...broadcast, run:"B" }, { ...broadcast, data:{ ...broadcast.data, arena_key:"private" } }];
  const early = { run:"A", kind:"ModelCallTrace", data:{ arena_key:"studio", trigger_seq:4, wave_id:null } };
  const observed = decisionEvidence(moment, [broadcast,...wrong,early,{ ...early, run:"B" }], { recent_decisions:[note,{ ...note, wave_id:randomUUID() }] });
  assert.equal(observed.note, note);
  assert.equal(observed.broadcast, broadcast);
  assert.deepEqual(observed.earlyCalls, [early]);
  assert.deepEqual(observed.calls, []);
  for (const recent_decisions of [undefined, [], [note,note], [{ ...note, arena_key:"private" }]]) {
    const unknown = decisionEvidence(moment, wrong, { recent_decisions, concerns:[{ id:concern, note:"后来修改的想法" }] });
    assert.equal(unknown.note, undefined);
    assert.equal(unknown.broadcast, undefined);
  }
});

test("目标结果与撤回按目标和场域独立核对，不能由历史动作或采纳推断", () => {
  const evidence = randomUUID();
  const complete = { run:"B", kind:"GoalEvidenceApplied", data:{ goal_id:goal, goal_revision:2, concern_id:concern,
    task_id:null, arena_key:"studio", evidence_id:evidence, result:"fulfilled", status:"completed" } };
  const retract = { ...complete, data:{ ...complete.data, evidence_id:randomUUID(), result:{retract:evidence},
    goal_revision:3, status:"active" } };
  const rows = [retract, complete, reply, { ...complete, data:{ ...complete.data, goal_id:randomUUID() } },
    { ...complete, data:{ ...complete.data, arena_key:"elsewhere" } }, { ...complete, kind:"OutcomeVerified" }];
  const task = randomUUID();
  const action = { kind:"TaskStateChanged", run:"B", data:{ arena_key:"studio", task_id:task, wave_id:wave } };
  const proof = { ...complete, data:{ ...complete.data, task_id:task } };
  assert.deepEqual(scopeEntries([action,proof], { wave }), [action]);
  const matches = goalEvents(rows, "studio", goal);
  assert.deepEqual(matches.map(m => resultTitle(m.proof)), ["撤回证据", "确认达成"]);
  assert.equal(matches[0].proof.result.retract, matches[1].proof.evidence_id);
});

export function createUsage() {
  const value = { total_calls: 0, failed_calls: 0, total_tokens: 0, trusted_tokens: 0, external_tokens: 0,
    by_role: Object.create(null), by_model: Object.create(null) };
  function record(trace) {
    const tokens = trace.usage_tokens ?? 0;
    const failed = trace.ok ? 0 : 1;
    value.total_calls++;
    value.failed_calls += failed;
    value.total_tokens += tokens;
    if (trace.integrity === "PrincipalVerified") value.trusted_tokens += tokens;
    else value.external_tokens += tokens;
    const role = value.by_role[trace.task_role] ??= { calls: 0, failed_calls: 0, tokens: 0, total_latency_ms: 0 };
    role.calls++;
    role.failed_calls += failed;
    role.tokens += tokens;
    role.total_latency_ms += trace.latency_ms;
    if (trace.model_id === null) return;
    const model = value.by_model[trace.model_id] ??= { calls: 0, failed_calls: 0, tokens: 0 };
    model.calls++;
    model.failed_calls += failed;
    model.tokens += tokens;
    model.provider_id = trace.provider_id;
    model.last_latency_ms = trace.latency_ms;
  }

  const initial = [
    ["executive_planner", "claude_sonnet", 1442, 164, true, "PrincipalVerified"],
    ["language_speaker", "gpt4o", 2067, 230, true, "PrincipalVerified"],
    ["attention_judge", "jev_latest", 506, 106, true, "TrustedPeer"],
    ["memory_compactor", "gemini_flash", 2254, 671, true, "UntrustedExternal"],
    ["memory_retention_judge", "jev_latest", 680, 98, true, "UntrustedExternal"],
    ["introspection_reviewer", "claude_sonnet", 762, 310, true, "PrincipalVerified"],
    ["skill_planner", "gpt4o_mini", null, 181, false, "TrustedPeer"],
    ["skill_planner", null, null, 12, true, "TrustedPeer"],
  ];
  const traces = initial.map(([task_role, model_id, usage_tokens, latency_ms, ok, integrity], index) => ({
    task_role, model_id, usage_tokens, latency_ms, ok, integrity, wave_id: null,
    provider_id: model_id === null ? null : model_id.startsWith("claude") ? "anthropic_main" :
      model_id.startsWith("gemini") ? "gemini_main" : model_id.startsWith("jev") ? "jev_main" : "openai_main",
    protocol: model_id === null ? "mock" : model_id.startsWith("claude") ? "anthropic" :
      model_id.startsWith("gemini") ? "gemini" : model_id.startsWith("jev") ? "typesafe_jev" : "open_ai_compat",
    qos: index < 3 ? "realtime" : "background", fallback_index: model_id === null ? 1 : 0,
  }));
  for (const item of traces) record(item);
  return { value, traces, record };
}

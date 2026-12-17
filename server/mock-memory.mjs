import { randomUUID } from "node:crypto";

// Demo-only lexical vectors. This does not read embeddings from a real instance.
function similarity(a, b) {
  const tokens = text => new Set(Array.from(text.toLowerCase()).filter(ch => /[\p{L}\p{N}]/u.test(ch)));
  const left = tokens(a), right = tokens(b);
  const common = [...left].filter(t => right.has(t)).length;
  return common / (Math.sqrt(left.size * right.size) || 1);
}

const graphFields = ["arena_key", "cursor", "limit", "episode_id", "entity_id", "include_invalidated", "include_similarity"];
const fields = ["arena_key", "content", "entity_ids", "disclosure"];
const knownKeys = (data, keys) => data && Object.keys(data).every(key => keys.includes(key));
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const active = hit => hit.valid_until_unix_ms == null;
function projected(hit, arena_key) {
  const { episode_id, content, entity_ids, disclosure, created_unix_ms, valid_until_unix_ms, label, previous_id, reason,
    original_disclosure, disclosure_decided_by, source_type } = hit;
  return { episode_id, arena_key, content, entity_ids, disclosure, created_unix_ms, valid_until_unix_ms, label, previous_id,
    reason, original_disclosure, disclosure_decided_by, source_type };
}

export function createMemoryMock(memory, arenas, canRead) {
  function native(hit, arena) {
    const seed = hit.source_type === "seed_lore" && (!hit.arena_key || hit.arena_key === "seed");
    return (hit.arena_key === arena.arena_key || (seed && canRead(arena.clearance, hit.label.confidentiality))) &&
      canRead(hit.label.confidentiality, arena.clearance);
  }
  function graph(c, body, arena) {
    const limit = body.limit ?? 24;
    if (!knownKeys(body, graphFields) || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (body.cursor !== undefined && !uuid.test(body.cursor)) || (body.entity_id != null && body.episode_id != null) ||
      (body.episode_id !== undefined && !uuid.test(body.episode_id)) ||
      (body.entity_id !== undefined && typeof body.entity_id !== "string") ||
      ["include_similarity", "include_invalidated"].some(key => body[key] !== undefined && typeof body[key] !== "boolean")) {
      return c.json({ errors: ["星图查询条件不正确。"] }, 422);
    }
    if (body.entity_id && !memory.entities.some(entity => entity.entity_id === body.entity_id)) return c.json({}, 404);
    // Both endpoints must be visible before any neighborhood, counts or edges are computed.
    let rows = memory.hits.filter(hit => native(hit, arena) && (body.include_invalidated || active(hit)));
    if (body.entity_id) rows = rows.filter(hit => hit.entity_ids.includes(body.entity_id));
    const root = rows.find(hit => hit.episode_id === body.episode_id);
    if (body.episode_id && !root) return c.json({}, 404);
    if (root) {
      rows = rows.filter(hit => hit !== root && (root.previous_id === hit.episode_id ||
        hit.previous_id === root.episode_id || hit.entity_ids.some(id => root.entity_ids.includes(id)) ||
        (body.include_similarity && active(root) && active(hit) && similarity(root.content, hit.content) > 0)));
    }
    rows.sort((a, b) => b.created_unix_ms - a.created_unix_ms || b.episode_id.localeCompare(a.episode_id));
    const offset = body.cursor ? rows.findIndex(row => row.episode_id === body.cursor) + 1 : 0;
    if (body.cursor && !offset) return c.json({}, 422);
    const page = rows.slice(offset, offset + limit);
    const next_cursor = offset + page.length < rows.length ? page.at(-1).episode_id : null;
    if (root) page.unshift(root);
    const ids = new Set(page.flatMap(hit => hit.entity_ids));
    if (body.entity_id) ids.add(body.entity_id);
    const entities = memory.entities.filter(item => ids.has(item.entity_id))
      .map(({ entity_id, canonical_name }) => ({ entity_id, canonical_name }));
    const edges = [];
    for (const [index, hit] of page.entries()) {
      const source = hit.episode_id;
      for (const target of hit.entity_ids) edges.push({ source, target, kind: "entity" });
      if (page.some(row => row.episode_id === hit.previous_id)) edges.push({ source: hit.previous_id, target: source, kind: "revision" });
      if (!body.include_similarity || !active(hit)) continue;
      for (const other of page.slice(index + 1).filter(active)) {
        const score = similarity(hit.content, other.content);
        if (score > 0) edges.push({ source, target: other.episode_id, kind: "similarity", score });
      }
    }
    return c.json({ episodes: page.map(hit => projected(hit, arena.arena_key)), entities, edges, next_cursor });
  }

  return async function handleMemory(c, path, body) {
    const revision = /^\/api\/v1\/memory\/episodes\/([^/]+)\/revisions$/.exec(path);
    if (!revision && path !== "/api/v1/memory/graph" && path !== "/api/v1/memory/episodes") return;
    const arena = arenas.find(item => item.arena_key === body?.arena_key);
    if (!arena) return c.json({ errors: ["场域不可用。"] }, 404);
    if (path === "/api/v1/memory/graph") return graph(c, body, arena);
    if (!knownKeys(body, revision ? [...fields, "reason"] : fields) ||
      typeof body.content !== "string" || !body.content.trim() || Buffer.byteLength(body.content) > 16384 ||
      !Array.isArray(body.entity_ids) || body.entity_ids.length > 64 ||
      body.entity_ids.some(id => !memory.entities.some(entity => entity.entity_id === id)) ||
      new Set(body.entity_ids).size !== body.entity_ids.length ||
      !["sealed", "discretionary", "shareable"].includes(body.disclosure) ||
      (revision && (typeof body.reason !== "string" || !body.reason.trim() || Buffer.byteLength(body.reason) > 1024))) {
      return c.json({ errors: ["请检查情景正文、实体关联、披露级别和修订说明。"] }, 422);
    }
    const now = Date.now();
    const old = revision && memory.hits.find(hit => hit.episode_id === revision[1] && native(hit, arena));
    if (revision && !old) return c.json({ errors: ["原情景不可用。"] }, 404);
    if (old && (!active(old) || !canRead(arena.clearance, old.label.confidentiality))) {
      return c.json({ errors: ["原情景已失效或场域不一致，请刷新后核对。"] }, 409);
    }
    if (old) old.valid_until_unix_ms = now;
    const episode_id = randomUUID();
    memory.hits.unshift({ episode_id, content: body.content.trim(), entity_ids: body.entity_ids,
      label: { integrity: old?.label.integrity ?? "PrincipalVerified", confidentiality: arena.clearance },
      arena_key: arena.arena_key, created_unix_ms: now, valid_from_unix_ms: now, valid_until_unix_ms: null,
      access_count: 0, source_type: "manual", disclosure: body.disclosure, original_disclosure: body.disclosure, disclosure_decided_by: "principal",
      ...(old ? { previous_id: old.episode_id, reason: body.reason.trim() } : {}) });
    return c.json({ episode_id });
  };
}

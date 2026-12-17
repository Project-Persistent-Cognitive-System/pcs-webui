import type { Fields } from "./contracts";
import type { SectionKey, Sections } from "./models-workspace";

export type Conflict = {
  section: SectionKey;
  id: string;
  local?: Fields;
  remote?: Fields;
  fields: string[];
};

export function sameConfig(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameConfig(v, b[i]));
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) || Array.isArray(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => sameConfig((a as Fields)[key], (b as Fields)[key]));
}

function entries(section: SectionKey, value: Sections[SectionKey]) {
  return new Map<string, Fields>(section === "routes"
    ? Object.entries(value as Fields).map(([role, row]) => [role, row as Fields])
    : (value as Fields[]).map(row => [String(row.id), row]));
}

function changes(base: Fields | undefined, row: Fields | undefined) {
  return [...new Set([...Object.keys(base ?? {}), ...Object.keys(row ?? {})])]
    .filter(key => !sameConfig(base?.[key], row?.[key]));
}

// Treat a candidate order, a metadata snapshot or a provider's transport and credentials as a unit.
// The base is the first edited snapshot, never the result of the refetch just before a write.
export function mergeSections(baseline: Partial<Sections>, overrides: Partial<Sections>, latest: Sections,
  pendingCredentials: ReadonlySet<string> = new Set(), choices: ReadonlyMap<string, "local" | "remote"> = new Map()) {
  const merged: Partial<Sections> = {};
  const conflicts: Conflict[] = [];
  for (const section of Object.keys(overrides) as SectionKey[]) {
    const source = baseline[section] ?? latest[section];
    const proposed = overrides[section];
    if (!proposed) continue;
    const base = entries(section, source);
    const mine = entries(section, proposed);
    const server = entries(section, latest[section]);
    // Never let Map silently collapse malformed duplicate IDs in an edited list.
    if (Array.isArray(proposed) && mine.size !== proposed.length) throw new Error("草稿含有重复标识，请先修正后再保存。");
    const result = new Map(server);
    for (const id of new Set([...base.keys(), ...mine.keys()])) {
      const previous = base.get(id), local = mine.get(id), remote = server.get(id);
      const secret = section === "providers" && pendingCredentials.has(id);
      if (!secret && (sameConfig(previous, local) || sameConfig(local, remote))) continue;
      let next = local;
      if (!sameConfig(previous, remote) || (secret && previous)) {
        const edits = changes(previous, local);
        const changed = changes(previous, remote);
        const fields = [...new Set([...edits, ...changed])];
        const coupled = section === "providers" || (section === "models" &&
          fields.some(field => ["provider", "remote_name", "kind", "dimension", "request_dimension", "capabilities"].includes(field)));
        if (previous && local && remote && !coupled &&
          edits.every(key => !changed.includes(key) || sameConfig(local[key], remote[key]))) {
          next = { ...remote };
          for (const key of edits) {
            if (Object.hasOwn(local, key)) next[key] = local[key]; else delete next[key];
          }
        } else {
          const choice = choices.get(section + "/" + id);
          if (!choice) conflicts.push({ section, id, local, remote, fields: secret ? [...new Set([...fields, "api_key"])] : fields });
          if (choice !== "local") continue;
        }
      }
      if (next) result.set(id, next); else result.delete(id);
    }
    if (section === "routes") merged.routes = Object.fromEntries(result);
    else merged[section] = Array.from(result.values());
  }
  return { merged, conflicts };
}

import { randomUUID } from "node:crypto";

// Static offline sample. It encodes only "offline-demo-only" and is never sent to an external service.
const sample = "iVBORw0KGgoAAAANSUhEUgAAAK4AAACuAQAAAACHdwtDAAAA9klEQVR4nO1XMW4DMQyjTwY6+n6kPF15Sh9QwDcWUMDCdhAUTYZO4ZBoMHRcRBASiSvEg7psj1DgDb+qJiDXprh1Zx+dkSkiaCQ7sgXgV2IqqY5SgVJO64WGSb119rXzeMbI7R9wff7IP8MbceC7Ig9wQerbMeXtlN9uX1Po9liacAnSOMTRaAKSOd5I+JTEtUwwZVlkTMeE3Y2RLchAo5CJMazDGOxOhlKTWZi5Y7NXMcEoH3vSYiSyOouB83CS/SzPYsA/Bh8XuX29daX1Cs+KVGexfZbLjhU9qgS0ZSnD2bA+tbdjc0kou53y/vO6q+0ewqvDP0kzs3CGGkt1AAAAAElFTkSuQmCC";

export function createConnectionMock(generation, voices) {
  let current, online = false, voice = null, revision = 0;
  const denied = {receive:false, reply:false, answer:false, dial:false};
  let peers = [{id:"p1",label:"林溪",kind:"direct",...denied}, {id:"p2",label:"夏至",kind:"direct",...denied},
    {id:"g1",label:"夜间观测组",kind:"group",...denied}];
  function status(c) {
    return c.json({generation,features:["login","access","voice"],state:online ? "online" : "offline",
      ...(online ? {account:"演示账号"} : {}),revision,peers:online ? peers : [],voices,voice});
  }
  function result(c) {
    const {session,state,expires_ms} = current;
    return c.json({generation,session,state,...(state === "waiting" ? {qr_png:sample,expires_ms,reason:"离线演示将自动模拟扫码，无需使用手机。"} : {})});
  }
  function reset() {
    current.state = "waiting";
    current.expires_ms = Date.now() + 60000;
    current.polls = 0;
  }
  return (c,path,body) => {
    const method = c.req.method;
    if (path === "status") return status(c);
    if (method === "PUT" || method === "POST") {
      if (body.generation !== generation) return c.body(null,409);
    }
    if (path === "access") {
      if (!online || body.revision !== revision) return c.body(null,409);
      if (body.voice !== null && !voices.includes(body.voice)) return c.body(null,422);
      if (!Array.isArray(body.peers) || body.peers.length !== peers.length) return c.body(null,422);
      const next = [];
      for (const peer of peers) {
        const entry = body.peers.find(item => item?.id === peer.id);
        if (!entry || !Object.keys(denied).every(key => typeof entry[key] === "boolean") ||
            (peer.kind === "group" && (entry.answer || entry.dial))) return c.body(null,422);
        const {receive,reply,answer,dial} = entry;
        next.push({...peer,receive,reply,answer,dial});
      }
      peers = next;
      voice = body.voice;
      revision++;
      return status(c);
    }
    if (path === "interactions") {
      if (body.kind !== (online ? "logout" : "login")) return c.body(null,409);
      current = {session:randomUUID(),state:"offline"};
      if (online) { online = false; revision++; }
      else reset();
      return result(c);
    }
    const [operation,session] = path.split("/");
    if (operation !== "interactions" || !current || session !== current.session) return c.body(null,404);
    if (method === "DELETE") { current = undefined; return c.body(null,204); }
    if (method === "POST") {
      if (!["waiting","scanned","expired"].includes(current.state)) return c.body(null,409);
      if (body.action === "cancel") current.state = "cancelled";
      else if (body.action === "refresh") reset();
      else return c.body(null,422);
    } else if (["waiting","scanned"].includes(current.state)) {
      if (current.expires_ms <= Date.now()) current.state = "expired";
      else if (++current.polls >= 4) { current.state = "online"; online = true; revision++; }
      else if (current.polls === 3) current.state = "scanned";
    }
    return result(c);
  };
}

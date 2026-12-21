/* Daybook groups — a few people keeping one habit side by side.

   A group has a code, shared by invitation. The app turns the code into an id,
   a group key and an encryption key; only the first two reach this function.
   Each member keeps one small encrypted note here (their display name and
   recent marks), which the others fetch and open on their own phones. This
   server never sees a name, a habit or a mark.

     GET    /group/:gid        → { owner, members: [{ id, t, d }] }   (d = base64 ciphertext)
     PUT    /group/:gid/:mid   → store or replace this member's note
                                 (?new=1 starts the group; without it the group must exist)
     DELETE /group/:gid/:mid   → leave; the owner may remove anyone, and
                                 the owner leaving closes the group

   X-Daybook-Key carries the group key on every call. X-Daybook-Member
   carries the caller's own secret: the first PUT for a member id claims it,
   and only that secret can replace it afterwards. */
import type { Config, Context } from "@netlify/functions";
import { getStore } from "@netlify/blobs";

const MAX_BYTES = 6_000;                             // a name and five weeks of marks is a few hundred bytes
const MAX_MEMBERS = 12;
const ORIGINS = new Set([
  "https://snipprompts.com",
  "https://www.snipprompts.com",
  "http://localhost:3111",                           // local development
]);

const cors = (req: Request): Record<string, string> => {
  const origin = req.headers.get("origin") || "";
  return {
    // the app is served from another domain, so browsers need this to talk to us
    "access-control-allow-origin": ORIGINS.has(origin) ? origin : "https://snipprompts.com",
    "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, x-daybook-key, x-daybook-member",
    "access-control-max-age": "86400",
    "vary": "origin",
    "cache-control": "no-store",
  };
};
const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json" } });

async function sha256hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let text = "";
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return btoa(text);
}

type Group = { a: string; o: string; x: string[] };  // group key proof, owner's member id, removed ids

export default async (req: Request, context: Context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });

  const gid = String(context.params.gid || "");
  const mid = String(context.params.mid || "");
  const key = req.headers.get("x-daybook-key") || "";
  const secret = req.headers.get("x-daybook-member") || "";
  if (!/^[0-9a-f]{32}$/.test(gid) || (mid && !/^[0-9a-f]{32}$/.test(mid))) return json(req, 400, { error: "bad id" });
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return json(req, 401, { error: "key needed" });

  const store = getStore({ name: "groups", consistency: "strong" });
  const group = (await store.get(`${gid}/group`, { type: "json" })) as Group | null;
  if (group && !same(group.a, await sha256hex(key))) return json(req, 403, { error: "wrong key" });
  const slot = (id: string) => `${gid}/m/${id}`;

  if (req.method === "GET" && !mid) {
    if (!group) return json(req, 404, { error: "no group" });
    const { blobs } = await store.list({ prefix: `${gid}/m/` });
    const members = [];
    for (const b of blobs.slice(0, MAX_MEMBERS)) {
      const got = await store.getWithMetadata(b.key, { type: "arrayBuffer" });
      if (!got || !got.data) continue;
      members.push({ id: b.key.slice(b.key.lastIndexOf("/") + 1), t: Number(got.metadata?.t) || 0, d: toBase64(got.data) });
    }
    return json(req, 200, { owner: group.o, members });
  }

  if (!mid) return json(req, 405, { error: "method" });
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) return json(req, 401, { error: "member key needed" });
  const proof = await sha256hex(secret);
  const held = await store.getMetadata(slot(mid));
  const mine = !!held && same(String(held.metadata?.m || ""), proof);

  if (req.method === "PUT") {
    // joining needs a group that exists; only "?new=1" may start one, so a
    // group its owner closed is not brought back by a late note
    const starting = new URL(req.url).searchParams.has("new");
    if (!group && !starting) return json(req, 404, { error: "no group" });
    if (group && group.x.includes(mid)) return json(req, 403, { error: "removed" });
    if (held && !mine) return json(req, 403, { error: "not yours" });
    const body = await req.arrayBuffer();
    if (body.byteLength === 0) return json(req, 400, { error: "empty" });
    if (body.byteLength > MAX_BYTES) return json(req, 413, { error: "too big" });
    if (!held && group) {
      const { blobs } = await store.list({ prefix: `${gid}/m/` });
      if (blobs.length >= MAX_MEMBERS) return json(req, 409, { error: "full" });
    }
    // the first note anyone leaves under a new code starts the group, and they own it
    if (!group) await store.setJSON(`${gid}/group`, { a: await sha256hex(key), o: mid, x: [] } satisfies Group);
    await store.set(slot(mid), body, { metadata: { m: proof, t: Date.now() } });
    return json(req, 200, { ok: true, owner: group ? group.o : mid });
  }

  if (req.method === "DELETE") {
    if (!group) return json(req, 200, { ok: true });
    if (mine && group.o === mid) {
      // the owner leaving closes the group for everyone
      const { blobs } = await store.list({ prefix: `${gid}/` });
      for (const b of blobs) await store.delete(b.key);
      return json(req, 200, { ok: true, closed: true });
    }
    if (mine) { await store.delete(slot(mid)); return json(req, 200, { ok: true }); }
    // otherwise only the owner may take someone out, and they stay out
    const owner = await store.getMetadata(slot(group.o));
    if (!owner || !same(String(owner.metadata?.m || ""), proof)) return json(req, 403, { error: "not yours" });
    if (held) await store.delete(slot(mid));
    if (!group.x.includes(mid)) await store.setJSON(`${gid}/group`, { ...group, x: [...group.x, mid].slice(-50) });
    return json(req, 200, { ok: true, removed: true });
  }

  return json(req, 405, { error: "method" });
};

export const config: Config = {
  path: ["/group/:gid", "/group/:gid/:mid"],
  method: ["GET", "PUT", "DELETE", "OPTIONS"],
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 90 },
};

/* Daybook vault — one locked book per recovery code.

   The app turns a recovery code into three things on the phone: an id, a
   write key and an encryption key. Only the first two ever reach this
   function, and the book arrives already encrypted, so nothing stored here
   can be read by this server or by whoever runs it.

     GET    /book/:id          → the encrypted book
     GET    /book/:id?meta=1   → { t, n } only: when it was saved, how big
     PUT    /book/:id          → store it (body = ciphertext)
     DELETE /book/:id          → remove it

   Every call needs the write key in X-Daybook-Key. The first PUT for an id
   claims it; after that only the same key can read, replace or delete it. */
import type { Config, Context } from "@netlify/functions";
import { getStore } from "@netlify/blobs";

const MAX_BYTES = 1_500_000;                         // years of habits fit in a fraction of this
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
    "access-control-allow-headers": "content-type, x-daybook-key, x-daybook-saved",
    "access-control-expose-headers": "x-daybook-saved",
    "access-control-max-age": "86400",
    "vary": "origin",
    "cache-control": "no-store",
  };
};
const json = (req: Request, status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "content-type": "application/json", ...extra } });

async function sha256hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
// compare without leaking how many leading characters matched
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export default async (req: Request, context: Context) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });

  const id = String(context.params.id || "");
  const key = req.headers.get("x-daybook-key") || "";
  if (!/^[0-9a-f]{32}$/.test(id)) return json(req, 400, { error: "bad id" });
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return json(req, 401, { error: "key needed" });

  const store = getStore({ name: "books", consistency: "strong" });
  const proof = await sha256hex(key);
  const held = await store.getMetadata(id);
  const meta = (held?.metadata || {}) as { a?: string; t?: number; n?: number };
  if (held && !same(String(meta.a || ""), proof)) return json(req, 403, { error: "wrong key" });

  if (req.method === "GET") {
    if (!held) return json(req, 404, { error: "no book" });
    if (new URL(req.url).searchParams.has("meta")) return json(req, 200, { t: meta.t || 0, n: meta.n || 0 });
    const data = await store.get(id, { type: "arrayBuffer" });
    if (!data) return json(req, 404, { error: "no book" });
    return new Response(data, {
      status: 200,
      headers: { ...cors(req), "content-type": "application/octet-stream", "x-daybook-saved": String(meta.t || 0) },
    });
  }

  if (req.method === "PUT") {
    const declared = Number(req.headers.get("content-length") || 0);
    if (declared > MAX_BYTES) return json(req, 413, { error: "too big" });
    const body = await req.arrayBuffer();
    if (body.byteLength === 0) return json(req, 400, { error: "empty" });
    if (body.byteLength > MAX_BYTES) return json(req, 413, { error: "too big" });
    const stamp = Number(req.headers.get("x-daybook-saved"));
    const t = Number.isFinite(stamp) && stamp > 0 ? Math.floor(stamp) : Date.now();
    await store.set(id, body, { metadata: { a: proof, t, n: body.byteLength, u: Date.now() } });
    return json(req, 200, { ok: true, t });
  }

  if (req.method === "DELETE") {
    if (held) await store.delete(id);
    return json(req, 200, { ok: true });
  }

  return json(req, 405, { error: "method" });
};

export const config: Config = {
  path: "/book/:id",
  method: ["GET", "PUT", "DELETE", "OPTIONS"],
  // one phone needs a handful of calls a minute; this stops anyone hammering it
  rateLimit: { action: "rate_limit", aggregateBy: ["ip", "domain"], windowSize: 60, windowLimit: 90 },
};

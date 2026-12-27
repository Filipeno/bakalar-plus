// Runs the real Worker code against a fake school, an in-memory cache and node's own SQLite. No network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  try { return await n(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return n(s + ".ts", c); throw e; }
}`));
const { default: worker } = await import("../src/index.ts");
const { runChecks } = await import("../src/push.ts");
const { sealToken, signSession, schoolFetch } = await import("../src/util.ts");

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`✓ ${name}`); } catch (e) { failed++; console.log(`✗ ${name}\n    ${String(e.message).split("\n").slice(0, 3).join(" ")}`); }
}
const store = new Map();
globalThis.caches = { default: { match: async (r) => store.get(r.url)?.clone(), put: async (r, v) => void store.set(r.url, v.clone()) } };
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const prepare = (sql, args = []) => ({
    bind: (...a) => prepare(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { db, prepare, batch: (xs) => Promise.all(xs.map((x) => (/^\s*SELECT/i.test(x.sql ?? "") ? x.all() : x.run()))) };
}
const ctx = { waitUntil() {} };
const key = Buffer.alloc(32, 7).toString("base64url");
const newEnv = () => ({ ASSETS: { fetch: async () => new Response("app") }, DB: d1(), SESSION_SECRET: "s".repeat(40), TOKEN_KEY: key,
  VAPID_PUBLIC: "x", VAPID_PRIVATE_JWK: "{}", VAPID_SUBJECT: "mailto:a@b.cz", CHECK_INTERVAL_MIN: "3", CHECK_BATCH: "20" });
const get = (env, path, init) => worker.fetch(new Request(`https://app.example${path}`, init), env, ctx);

// ---- a page behind /relay or /canteen must never run as the app (it could read the saved sign-in) ----
for (const type of ["text/html", "image/svg+xml", "application/xhtml+xml", "text/xml", null]) {
  await test(`relayed ${type ?? "untyped"} answers can't run scripts in the app's origin`, async () => {
    store.clear();
    globalThis.fetch = async (u) => {
      const { pathname } = new URL(String(u));
      if (pathname === "/api") return Response.json({ ApiVersion: "3.0" });
      if (pathname === "/login") return new Response("iCanteen", { headers: { "content-type": "text/html" } });
      const r = new Response("<script>steal()</script>");
      if (type) r.headers.set("content-type", type); else r.headers.delete("content-type");
      return r;
    };
    for (const p of ["/relay?u=https://evil.example/api/x", "/canteen?u=https://evil.example/faces/x", "/relay?u=https://evil.example/api/x"]) {
      const r = await get(newEnv(), p);
      assert.equal(r.status, 200);
      assert.match(await r.text(), /<script>/, "the answer itself is passed on unchanged");
      assert.match(r.headers.get("content-security-policy") ?? "", /(^|;)\s*sandbox\s*(;|$)/, `${p}: no sandbox`);
      assert.equal(r.headers.get("x-content-type-options"), "nosniff", `${p}: no nosniff`);
    }
  });
}

// ---- a school that does not answer is not "not a school", and is asked again next time ----
await test("a silent school gives 504 through /relay and /canteen, and the verdict is not remembered", async () => {
  store.clear();
  let up = false;
  globalThis.fetch = async (u) => {
    if (!up) throw new DOMException("signal timed out", "TimeoutError");
    const { pathname } = new URL(String(u));
    if (pathname === "/api") return Response.json({ ApiVersion: "3.0" });
    if (pathname === "/login") return new Response("iCanteen");
    return new Response("ok");
  };
  const paths = ["/relay?u=https://slow.example/api/3/marks", "/canteen?u=https://slow.example/faces/x"];
  for (const p of paths) {
    const r = await get(newEnv(), p);
    assert.equal(r.status, 504, p);
    assert.equal(r.headers.get("x-relay"), "timeout", p);
  }
  up = true;
  for (const p of paths) assert.equal((await get(newEnv(), p)).status, 200, p);
});

await test("a 502 from the gateway or a 503 from the school is not remembered as 'not a school'", async () => {
  for (const viaGateway of [true, false]) {
    store.clear();
    let up = false;
    const answer = (u) => {
      if (!up) return new Response("upstream unreachable", { status: viaGateway ? 502 : 503 });
      return String(u).includes("login") ? new Response("iCanteen") : Response.json({ ApiVersion: "3.0" });
    };
    const env = viaGateway ? { ...newEnv(), GATEWAY_SECRET: "g", GATEWAY: { fetch: async (u) => answer(new URL(u).searchParams.get("u")) } } : newEnv();
    globalThis.fetch = async (u) => { if (viaGateway) throw new TypeError("connect failed"); return answer(u); };
    const paths = ["/relay?u=https://busy.example/api/3/marks", "/canteen?u=https://busy.example/faces/x"];
    for (const p of paths) assert.equal((await get(env, p)).status, 504, p);
    up = true;
    for (const p of paths) assert.equal((await get(env, p)).status, 200, p);
  }
});

// ---- the school's one-time refresh token ----
/** A school that accepts each refresh token once, like Bakaláři. `slow` = ms until it answers. */
function school(first, slow = 0) {
  const s = { valid: first, logins: 0, n: 0 };
  globalThis.fetch = async (u, init) => {
    const { pathname } = new URL(String(u));
    if (pathname === "/api/login") {
      s.logins++;
      const given = new URLSearchParams(init.body).get("refresh_token"), ok = given === s.valid;
      if (ok) s.valid = `r${++s.n}`;
      const mine = s.valid;
      await new Promise((r) => setTimeout(r, slow));
      return ok ? Response.json({ access_token: "a", refresh_token: mine }) : new Response("{}", { status: 400 });
    }
    return Response.json({ Subjects: [], Hours: [], Days: [] });
  };
  return s;
}
async function addUser(env, id = "u1") {
  await env.DB.prepare("INSERT INTO push_users (id, school, enc_refresh, status, prefs, lang, last_check, fails, created) VALUES (?,?,?,'active','{}','cs',0,0,0)")
    .bind(id, "https://school.example", await sealToken(env, "r0", id)).run();
}
const state = (env) => env.DB.db.prepare("SELECT status FROM push_users").get().status;

await test("two cron runs that overlap don't sign the user out", async () => {
  store.clear();
  const env = newEnv(), s = school("r0", 700);
  await addUser(env);
  await Promise.all([runChecks(env), new Promise((r) => setTimeout(r, 200)).then(() => runChecks(env))]);
  assert.equal(state(env), "active");
  assert.equal(s.logins, 1);
});
await test("a normal check still works and is repeated at the next interval", async () => {
  store.clear();
  const env = newEnv(), s = school("r0");
  await addUser(env);
  assert.deepEqual(await runChecks(env), { checked: 1, failed: 0 });
  assert.deepEqual(await runChecks(env), { checked: 0, failed: 0 });
  env.DB.db.exec("UPDATE push_users SET last_check = last_check - 600000");
  assert.deepEqual(await runChecks(env), { checked: 1, failed: 0 });
  assert.equal(s.logins, 2);
  assert.equal(state(env), "active");
});
await test("a token the school really rejects still asks for a new sign-in", async () => {
  store.clear();
  const env = newEnv(); school("something else");
  await addUser(env);
  await runChecks(env);
  assert.equal(state(env), "relogin");
});

// ---- the gateway fallback ----
const gwEnv = (calls) => ({ GATEWAY_SECRET: "g", GATEWAY: { fetch: async (u, i) => { calls.push(`gw ${i.method ?? "GET"}`); return new Response("ok"); } } });
await test("a POST the school may already have handled is not sent again through the gateway", async () => {
  store.clear();
  const calls = [];
  globalThis.fetch = async (u, i = {}) => {
    calls.push(`direct ${i.method ?? "GET"}`);
    if (i.method === "POST") throw new DOMException("timed out", "TimeoutError");   // slow, but it got there
    return new Response("alive");
  };
  await assert.rejects(schoolFetch(gwEnv(calls), "https://slow.example/api/login", { method: "POST", body: "x" }));
  assert.ok(!calls.includes("gw POST"), calls.join(", "));
});
await test("a POST to a school that blocks Cloudflare still goes through the gateway", async () => {
  store.clear();
  const calls = [];
  globalThis.fetch = async () => { throw new TypeError("connect failed"); };
  const r = await schoolFetch(gwEnv(calls), "https://blocked.example/api/login", { method: "POST", body: "x" });
  assert.equal(await r.text(), "ok");
  assert.deepEqual(calls, ["gw POST"]);
});

await test("a gateway request that fails at once (wrong tunnel connector) is sent again", async () => {
  store.clear();
  let n = 0;
  globalThis.fetch = async () => { throw new TypeError("connect failed"); };
  const env = { GATEWAY_SECRET: "g", GATEWAY: { fetch: async (u, i) => { if (++n < 3) throw new TypeError("refused"); return new Response(i.body); } } };
  const r = await schoolFetch(env, "https://blocked.example/api/login", { method: "POST", body: "x" });
  assert.equal(await r.text(), "x");
  assert.equal(n, 3);
});
await test("a gateway that keeps failing, or fails slowly, is given up", async () => {
  for (const [slow, tries] of [[false, 5], [true, 1]]) {
    store.clear();
    let n = 0;
    const now = Date.now;
    let clock = now();
    Date.now = () => clock;
    globalThis.fetch = async () => { throw new TypeError("connect failed"); };
    const env = { GATEWAY_SECRET: "g", GATEWAY: { fetch: async () => { n++; if (slow) clock += 30_000; throw new TypeError("refused"); } } };
    try { await assert.rejects(schoolFetch(env, "https://blocked.example/api")); } finally { Date.now = now; }
    assert.equal(n, tries);
  }
});

// ---- "sign out and delete my data" ----
await test("delete my data also removes my name from the teachers' cabinets", async () => {
  const env = newEnv();
  for (const [t, who, name] of [["T1", "me", "Jan N."], ["T2", "other", "Eva K."]])
    env.DB.db.prepare("INSERT INTO cabinets VALUES ('sk', ?, '101', ?, ?, 1)").run(t, who, name);
  const token = await signSession(env, { k: "k", u: "me", n: "Jan N.", c: "2.A", sk: "sk", exp: Date.now() / 1000 + 60 });
  assert.equal((await get(env, "/me", { method: "DELETE", headers: { Authorization: `Bearer ${token}` } })).status, 204);
  const rows = env.DB.db.prepare("SELECT teacher, room, author_hash, author_name FROM cabinets ORDER BY teacher").all();
  assert.ok(!JSON.stringify(rows).includes("Jan N.") && !rows.some((r) => r.author_hash === "me"), JSON.stringify(rows));
  assert.ok(rows.some((r) => r.author_name === "Eva K."), "other people's entries stay");
});
process.exit(failed ? 1 : 0);

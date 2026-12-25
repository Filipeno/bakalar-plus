// The school's refresh token works once. Two open tabs (or the installed app and a tab) share one saved sign-in.
import { register } from "node:module";
import assert from "node:assert/strict";
const hook = `
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const { transformWithOxc } = await import(${JSON.stringify(import.meta.resolve("vite"))});
export async function resolve(s, c, n) {
  try { return await n(s, c); }
  catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return n(s + ".ts", c); throw e; }
}
export async function load(url, c, n) {
  if (!/\\.ts(\\?|$)/.test(url)) return n(url, c);
  const f = fileURLToPath(url.split("?")[0]);
  const r = await transformWithOxc(readFileSync(f, "utf8"), f, { lang: "ts" });
  return { format: "module", source: "import.meta.env ??= {}; " + r.code, shortCircuit: true };
}`;
register("data:text/javascript," + encodeURIComponent(hook));
const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };

const S = "https://school.example";
let valid, n, logins;
globalThis.fetch = async (u, init) => {
  if (!String(u).endsWith("/api/login")) return Response.json({});
  logins++;
  const ok = new URLSearchParams(init.body).get("refresh_token") === valid;
  if (ok) valid = `r${++n}`;
  const mine = valid;
  await new Promise((r) => setTimeout(r, 50));
  return ok ? Response.json({ access_token: `a-${mine}`, refresh_token: mine, expires_in: 3600 }) : new Response("{}", { status: 400 });
};
const reset = (token = "r0") => {
  valid = "r0"; n = 0; logins = 0;
  mem.set("bp.auth", JSON.stringify({ school: S, access: "old", refresh: token, exp: 0 }));
};
const auth = () => JSON.parse(mem.get("bp.auth") ?? "null");
const tab1 = await import("../src/lib/bakalari.ts?tab=1"), tab2 = await import("../src/lib/bakalari.ts?tab=2");

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`✓ ${name}`); } catch (e) { failed++; console.log(`✗ ${name}\n    ${String(e.message).split("\n")[0]}`); }
}
await test("two tabs that renew the sign-in together stay signed in", async () => {
  reset();
  const r = await Promise.allSettled([tab1.accessToken(), tab2.accessToken()]);
  assert.deepEqual(r.map((x) => x.status), ["fulfilled", "fulfilled"]);
  assert.equal(auth()?.refresh, valid);
  assert.equal(logins, 1);
});
await test("same without the Web Locks API (older browsers)", async () => {
  reset();
  const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
  try {
    await Promise.allSettled([tab1.accessToken(), tab2.accessToken()]);
    assert.equal(auth()?.refresh, valid, "the good sign-in was thrown away");
    assert.match(await tab2.accessToken(), /^a-/);
  } finally { Object.defineProperty(globalThis, "navigator", real); }
});
await test("signing out while the sign-in is being renewed stays signed out", async () => {
  reset();
  const p = tab1.accessToken().catch((e) => e);
  await new Promise((r) => setTimeout(r, 10));
  await tab1.logout();
  await p;
  assert.equal(auth(), null);
});
await test("a sign-in the school no longer accepts is still removed", async () => {
  reset("dead");
  await assert.rejects(tab1.accessToken(), (e) => e.code === "expired");
  assert.equal(auth(), null);
});
await test("one tab renews normally", async () => {
  reset();
  assert.equal(await tab1.accessToken(), "a-r1");
  assert.equal(await tab1.accessToken(), "a-r1");
  assert.equal(logins, 1);
});
process.exit(failed ? 1 : 0);

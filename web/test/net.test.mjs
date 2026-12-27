// A school that never answers must end in the "server doesn't answer" error. Run: node web/test/net.test.mjs
import { register } from "node:module";
import assert from "node:assert/strict";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(s, c, n) { try { return await n(s, c); } catch (e) { if (s.startsWith(".")) return n(s + ".ts", c); throw e; } }
export async function load(url, c, n) {
  const r = await n(url, c);
  return url.endsWith(".ts") ? { ...r, source: "import.meta.env ??= {}; " + (await import("node:module")).stripTypeScriptTypes(String(r.source), { mode: "transform" }) } : r;
}`));
const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
set("window", {}); set("navigator", { onLine: true });
set("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
const { http, SCHOOL_TIMEOUT } = await import("../src/lib/net.ts");

const calls = [];
const slow = () => Promise.reject(new DOMException("signal timed out", "TimeoutError"));
globalThis.fetch = (u, init) => { calls.push(String(u)); assert.ok(init.signal, "request without a time limit"); return slow(); };
await assert.rejects(http({ url: "https://slow.example/api" }), (e) => e.code === "unreachable");
assert.equal(calls.length, 1, "a slow school is not asked again through the relay");

// Blocked by CORS, then the Worker says the school did not answer.
globalThis.fetch = async (u) => {
  if (!String(u).includes("/relay?")) throw new TypeError("cors");
  return new Response("school did not answer", { status: 504, headers: { "x-relay": "timeout" } });
};
await assert.rejects(http({ url: "https://cors.example/api" }), (e) => e.code === "unreachable");
assert.ok(SCHOOL_TIMEOUT >= 15_000);
// A maintenance page instead of data: a plain error, not a JSON.parse crash.
const { getMarks } = await import("../src/lib/bakalari.ts");
const auth = JSON.stringify({ school: "https://maint.example", access: "a", refresh: "r", exp: Date.now() + 3600_000 });
set("localStorage", { getItem: (k) => (k === "bp.auth" ? auth : null), setItem() {}, removeItem() {} });
for (const body of ["<html>maintenance</html>", ""]) {
  globalThis.fetch = async () => new Response(body, { status: 200 });
  await assert.rejects(getMarks(), (e) => e.message === "bad answer");
}
// The same page at sign-in, and an empty inbox answer.
const { login, getMessages } = await import("../src/lib/bakalari.ts");
globalThis.fetch = async () => new Response("<html>maintenance</html>", { status: 200 });
await assert.rejects(login("https://maint.example", "u", "p"), (e) => e.message === "bad answer");
globalThis.fetch = async () => new Response("", { status: 200 });
await assert.rejects(getMessages(), (e) => e.message === "bad answer");
// Safari before 16 and WebView before 103 have no AbortSignal.timeout.
delete AbortSignal.timeout;
const realTimeout = globalThis.setTimeout;
set("setTimeout", (f, ms) => realTimeout(f, ms >= 15_000 ? 20 : ms));
globalThis.fetch = async () => new Response("ok", { status: 200 });
assert.equal((await http({ url: "https://old.example/api" })).text, "ok");
// A silent server: newer browsers reject with the abort reason, Safari before 15.4 with a bare AbortError.
for (const reason of [(s) => s.reason, () => new DOMException("aborted", "AbortError")]) {
  globalThis.fetch = (u, { signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(reason(signal))));
  await assert.rejects(http({ url: "https://silent.example/api" }), (e) => e.code === "unreachable");
}
console.log("net: ok");

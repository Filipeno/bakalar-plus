// Regression tests for F1-F3 of the 1.9.5 emulator report: the real screens, rendered into a linkedom document.
// F1 school without a public timetable, F2 canteen address guess, F3 the offline line.
// Run: node web/test/report-fixes.test.mjs
import { register } from "node:module";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";

const hook = `
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const { transformWithOxc } = await import(${JSON.stringify(import.meta.resolve("vite"))});
export async function resolve(s, c, n) {
  try { return await n(s, c); }
  catch (e) {
    if (s.startsWith(".")) for (const x of [".ts", ".tsx"]) { try { return await n(s + x, c); } catch {} }
    throw e;
  }
}
export async function load(url, c, n) {
  if (!/\\.tsx?$/.test(url)) return n(url, c);
  const f = fileURLToPath(url);
  const r = await transformWithOxc(readFileSync(f, "utf8"), f, { jsx: { runtime: "automatic", importSource: "preact" }, define: {} });
  return { format: "module", source: "import.meta.env ??= {}; " + r.code, shortCircuit: true };
}`;
register("data:text/javascript," + encodeURIComponent(hook));

const { window, document, Event, DOMParser } = parseHTML("<!doctype html><html><head></head><body><div id=app></div></body></html>");
const store = new Map();
const localStorage = new Proxy({
  getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear(),
}, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
const bus = new EventTarget();
const net = { onLine: true, userAgent: "test", language: "en", languages: ["en"] };
const location = { hash: "", search: "", pathname: "/", href: "http://localhost/", origin: "http://localhost" };
const set = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
set("window", window); set("document", document); set("DOMParser", DOMParser); set("localStorage", localStorage);
set("navigator", net); set("location", location); set("history", { length: 1, back() {}, replaceState(_s, _t, h) { location.hash = h; } });
set("matchMedia", () => ({ matches: false, addEventListener() {} }));
set("addEventListener", bus.addEventListener.bind(bus)); set("removeEventListener", bus.removeEventListener.bind(bus));
set("requestAnimationFrame", (f) => setTimeout(f, 0)); set("cancelAnimationFrame", clearTimeout);
window.scrollTo = () => {};
// Preact lowercases "onClick" only when the element has an "onclick" property, which linkedom lacks.
for (const n of ["onclick", "oninput"]) Object.defineProperty(window.HTMLElement.prototype, n, { value: null, writable: true, configurable: true });
let reply = () => Promise.reject(new TypeError("no network"));
set("fetch", (...a) => reply(...a));

const { h, render } = await import("preact");
const { settings, patchSettings, useData, writeCache } = await import("../src/lib/store.ts");
const { langSetting } = await import("../src/lib/i18n.ts");
const { Today } = await import("../src/screens/Today.tsx");
const { Timetable } = await import("../src/screens/Timetable.tsx");
const { Canteen } = await import("../src/screens/Canteen.tsx");
const { Welcome } = await import("../src/screens/Setup.tsx");
const { Page } = await import("../src/ui/kit.tsx");
const { guessCanteenUrl } = await import("../src/lib/canteen.ts");
const { route } = await import("../src/ui/router.ts");

const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const app = document.getElementById("app");
const show = async (C) => { render(null, app); await wait(10); render(h(C, {}), app); await wait(); };
const text = () => app.textContent;
const buttons = () => [...app.querySelectorAll("button")].map((b) => b.textContent.trim());
const connect = async (on) => { net.onLine = on; bus.dispatchEvent(new globalThis.Event(on ? "online" : "offline")); await wait(400); };

const school = (url) => patchSettings({ school: { url, name: "Gymnázium" }, publicOk: false, myTarget: null, onboarded: true });
langSetting.value = "en";

// F1: no public timetable is said plainly, with sign-in on offer and no empty search sheet.
school("https://sgagy.bakalari.cz");
for (const lang of ["en", "cs"]) {
  langSetting.value = lang;
  const said = lang === "en" ? /doesn't publish its timetable/ : /nemá veřejný rozvrh/;
  const signIn = lang === "en" ? "Sign in" : "Přihlásit se";
  for (const Screen of [Today, Timetable]) {
    await show(Screen);
    assert.match(text(), said, `F1 ${Screen.name} ${lang}: says there is no public timetable`);
    assert.ok(buttons().includes(signIn), `F1 ${Screen.name} ${lang}: offers sign-in`);
    assert.equal(app.querySelector(".sheet"), null, `F1 ${Screen.name} ${lang}: no empty search sheet`);
  }
  route.value = { path: "/welcome", q: {} };
  await show(Welcome);
  assert.match(text(), said, `F1 Welcome ${lang}: says why the class step is skipped`);
}
langSetting.value = "en";
console.log("F1 ok: no public timetable");

// F2: no guessed address outside the school's own domain.
for (const u of ["https://sgagy.bakalari.cz", "https://bakalari.cz", "https://a.b.bakalari.cz/bakaweb", "https://zs1.kladno.cz", "https://192.168.1.5"])
  assert.equal(guessCanteenUrl(u), "", `F2 ${u}: no guess`);
assert.equal(guessCanteenUrl("https://bakalari.trebesin.cz"), "https://jidelna.trebesin.cz");
await show(Canteen);
assert.match(text(), /don't know your school's canteen address/, "F2: asks for the address");
[...app.querySelectorAll("button")].find((b) => b.textContent === "Enter canteen address").dispatchEvent(new Event("click", { bubbles: true }));
await wait();
const addr = app.querySelector(".sheet input"); // the first field is the address
assert.ok(addr, "F2: the sheet has an address field");
assert.equal(addr.value || "", "", "F2: the address field is empty");
assert.doesNotMatch(app.innerHTML, /jidelna\./, "F2: no canteen host anywhere on the screen");
console.log("F2 ok: canteen address");

// F3: "showing saved data" only with saved data, and nothing about being offline once back online.
const Empty = () => h(Page, { title: "x" }, "nothing");
const Saved = () => { const d = useData("t:saved", async () => "fresh"); return h(Page, { title: "x", saved: !!d.data }, d.data ?? ""); };
await connect(false);
await show(Empty);
assert.match(text(), /You're offline/);
assert.doesNotMatch(text(), /saved data/, "F3: nothing saved, nothing claimed");
writeCache("t:saved", "kept");
await show(Saved);
assert.match(text(), /showing saved data/, "F3: saved data is announced");
await connect(true);
assert.doesNotMatch(text(), /offline/i, "F3: banner gone once online");

// The first-start case: town search fails offline, then the connection returns.
patchSettings({ school: null, publicOk: true, onboarded: false });
route.value = { path: "/welcome", q: { step: "school" } };
await connect(false);
await show(Welcome);
const town = app.querySelector("input");
town.value = "Kla";
town.dispatchEvent(new Event("input", { bubbles: true }));
await wait(500);
assert.match(text(), /You're offline/, "F3: the search says why it failed");
assert.doesNotMatch(text(), /saved data/, "F3: first start has no saved data");
const press = async (sel) => { app.querySelector(sel).dispatchEvent(new Event("click", { bubbles: true })); await wait(400); };
await press("button.btn.ghost"); // the manual address form
assert.equal(!!app.querySelector(".err-text"), false, "F3: the search error does not follow into the manual form");
await press("button[type=button].ghost"); // its own Back
assert.ok(app.querySelector(".err-text"), "F3: the search says it again after going back");
reply = async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify([{ name: "Kladno", schoolCount: 3 }, { name: "Kladruby", schoolCount: 1 }]), json: async () => [{ name: "Kladno", schoolCount: 3 }, { name: "Kladruby", schoolCount: 1 }] });
await connect(true);
assert.match(text(), /Kladno/, "F3: the search runs again");
assert.doesNotMatch(text(), /offline/i, "F3: the offline line is gone");
console.log("F3 ok: offline line");
// ---- follow-up (C1, C2, C4, C6 of the branch check) ----
const { weekCacheKey } = await import("../src/lib/data.ts");
const { clearCache } = await import("../src/lib/store.ts");
const { WhereNow, FreeRooms, Teachers } = await import("../src/screens/Tools.tsx");
const { canteen } = await import("../src/lib/canteen.ts");
const { mondayOf, today, addDays } = await import("../src/lib/model.ts");

const click = async (sel, label) => {
  const el = [...app.querySelectorAll(sel)].find((b) => b.textContent.includes(label));
  assert.ok(el, `there is a ${sel} "${label}"`);
  el.dispatchEvent(new Event("click", { bubbles: true }));
  await wait(100);
};
const type = async (input, value) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); await wait(500); };
const json = (v) => new Response(JSON.stringify(v), { status: 200 });
const fail = () => Promise.reject(new TypeError("no network"));
const listOf = (name) => json({ schools: [{ id: "1", name, schoolUrl: "https://bakalari.example.cz" }] });
const towns = [{ name: "Kladno", schoolCount: 3 }, { name: "Kladruby", schoolCount: 1 }];

const pickTown = async () => {
  render(null, app);
  patchSettings({ school: null, publicOk: true, onboarded: false });
  route.value = { path: "/welcome", q: { step: "school" } };
  await show(Welcome);
  await type(app.querySelector("input"), "Klad");
};

// The town list was fetched above and is cached, so this block reloads nothing but the school lists.
await connect(true);

// C1: a failed school list keeps its message through an offline event; it goes when the list is really retried.
reply = async (u) => (/municipality\/Klad/.test(decodeURIComponent(u)) ? fail() : json(towns));
await pickTown();
await click("button.pick", "Kladno");
assert.ok(app.querySelector(".err-text"), "C1: the failed list says so");
await connect(false);
assert.ok(app.querySelector(".err-text"), "C1: the message survives the offline event");
assert.equal(app.querySelector(".spinner"), null, "C1: no endless spinner");
reply = async () => listOf("Gymnazium Kladno");
await connect(true);
assert.equal(app.querySelector(".err-text"), null, "C1: the retry clears the message");
assert.match(text(), /Gymnazium Kladno/, "C1: the list loaded");
console.log("C1 ok: setup error");

// C6: a late reply for one town must not replace another town's list, or fail it.
for (const late of ["answer", "error"]) {
  const pending = {};
  reply = (u) => new Promise((res, rej) => { pending[/Kladno/.test(u) ? "a" : "b"] = { res, rej }; });
  await pickTown();
  await click("button.pick", "Kladno");
  await click("button.link", "Kladno");
  await click("button.pick", "Kladruby");
  pending.b.res(listOf("School of Kladruby"));
  await wait(100);
  if (late === "answer") pending.a.res(listOf("School of Kladno")); else pending.a.rej(new TypeError("late"));
  await wait(100);
  assert.match(text(), /School of Kladruby/, `C6 late ${late}: the open town's list stays`);
  assert.doesNotMatch(text(), /School of Kladno/, `C6 late ${late}: the old town's list is ignored`);
  assert.equal(app.querySelector(".err-text"), null, `C6 late ${late}: the old town's error is ignored`);
}
console.log("C6 ok: late town reply");

// C2: "showing saved data" only when the shown screen displays some.
render(null, app);
clearCache();
reply = fail;
const S = "https://bakalari.trebesin.cz";
const cls = { kind: "class", id: "1A", name: "1.A" };
const room = { kind: "room", id: "R1", name: "101" };
patchSettings({ school: { url: S, name: "T" }, publicOk: true, onboarded: true, myTarget: cls, favourites: [cls] });
const week = { term: "actual", fetchedAt: Date.now(), hours: [{ caption: "1", begin: "08:00", end: "08:45" }],
  days: [{ date: mondayOf(today()), dow: 1, lessons: [] }] };
writeCache(`dir:${S}`, { classes: [cls], teachers: [{ kind: "teacher", id: "T1", name: "Teacher One" }], rooms: [room] });
writeCache(weekCacheKey(cls, "permanent"), { ...week, term: "permanent" });
await connect(false);
route.value = { path: "/timetable", q: {} };
for (const [Screen, why] of [[Timetable, "uncached week"], [Today, "uncached week"], [WhereNow, "uncached week"], [FreeRooms, "nothing downloaded"]]) {
  await show(Screen);
  assert.match(text(), /You're offline/, `C2 ${Screen.name}: says offline`);
  assert.doesNotMatch(text(), /saved data/, `C2 ${Screen.name}: ${why}, nothing saved is claimed`);
}
await show(Teachers);
assert.match(text(), /saved data/, "C2 Teachers: the saved list is shown");
writeCache(weekCacheKey(cls, "actual"), week);
writeCache(weekCacheKey(room, "actual"), week);
for (const Screen of [Timetable, Today, WhereNow, FreeRooms]) {
  await show(Screen);
  assert.match(text(), /saved data/, `C2 ${Screen.name}: a saved week is announced`);
}
console.log("C2 ok: offline line");

// C4: a public menu can be opened and the address kept without signing in.
render(null, app);
await connect(true);
clearCache();
const tomorrow = addDays(today(), 1);
const menuPage = `<title>iCanteen</title><div class="jidelnicekDen"><span id="day-${tomorrow}">x</span><div class="container"><span class="smallBoldTitle">Lunch 1</span><div class="column jidelnicekItem">Rice soup</div></div></div>`;
const calls = [];
let page = "";
reply = async (u, o) => { calls.push({ u: decodeURIComponent(u), method: o?.method ?? "GET" }); return new Response(page, { status: 200 }); };
patchSettings({ school: { url: "https://sgagy.bakalari.cz", name: "G" }, publicOk: false });
for (const [lang, open, btn, notCanteen, noMenu] of [
  ["en", "Enter canteen address", "Show menu without signing in", /no iCanteen at this address/, /shows no menu without signing in/],
  ["cs", "Zadat adresu jídelny", "Zobrazit jídelníček bez přihlášení", /není iCanteen/, /bez přihlášení neukazuje jídelníček/],
]) {
  langSetting.value = lang;
  await show(Canteen);
  await click("button", open);
  await type(app.querySelector(".sheet input"), "jidelna.example.cz");
  for (const [html, said] of [["<title>Router</title>", notCanteen], ["<title>iCanteen</title>", noMenu]]) {
    page = html;
    await click(".sheet button", btn);
    assert.match(text(), said, `C4 ${lang}: says why`);
    assert.equal(canteen.value, null, `C4 ${lang}: nothing saved`);
  }
}
langSetting.value = "en";
page = menuPage;
await show(Canteen);
await click("button", "Enter canteen address");
await type(app.querySelector(".sheet input"), "jidelna.example.cz");
await click(".sheet button", "Show menu without signing in");
await wait(400);
assert.equal(canteen.value?.url, "https://jidelna.example.cz", "C4: the address is saved");
assert.equal(canteen.value.loggedIn, false, "C4: not signed in");
assert.match(text(), /Rice soup/, "C4: the public menu is shown");
assert.ok(calls.every((c) => c.method === "GET" && /\/login$/.test(c.u)), "C4: only the public page is read");
console.log("C4 ok: public menu without sign-in");
render(null, app);
assert.ok(settings.value);
process.exit(0);

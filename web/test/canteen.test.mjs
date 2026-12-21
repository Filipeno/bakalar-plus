// The lib imports siblings without ".ts" (Vite style) and uses TS syntax node cannot strip
// (parameter properties, import.meta.env), so a loader hook resolves them and transpiles .ts with the repo's Vite.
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
  if (!url.endsWith(".ts")) return n(url, c);
  const f = fileURLToPath(url);
  const r = await transformWithOxc(readFileSync(f, "utf8"), f, { lang: "ts" });
  return { format: "module", source: "import.meta.env ??= {}; " + r.code, shortCircuit: true };
}`;
register("data:text/javascript," + encodeURIComponent(hook));

// canteen.ts reads localStorage when loaded; only its pure exports are tested here (the parsers need DOMParser)
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { CanteenAuthError, guessCanteenUrl, cleanUrl } = await import("../src/lib/canteen.ts");

// cleanUrl: trims, drops trailing slashes, forces https, adds a scheme
assert.equal(cleanUrl("  https://jidelna.skola.cz/// "), "https://jidelna.skola.cz");
assert.equal(cleanUrl("http://jidelna.skola.cz/"), "https://jidelna.skola.cz");
assert.equal(cleanUrl("HTTP://x.cz"), "https://x.cz");
assert.equal(cleanUrl("jidelna.skola.cz"), "https://jidelna.skola.cz");
assert.equal(cleanUrl("https://x.cz/app/"), "https://x.cz/app");

// guessCanteenUrl: replaces the first host label with "jidelna"
assert.equal(guessCanteenUrl("https://bakalar.trebesin.cz"), "https://jidelna.trebesin.cz");
assert.equal(guessCanteenUrl("https://bakalari.gym.skola.cz/bakaweb"), "https://jidelna.gym.skola.cz");
assert.equal(guessCanteenUrl("https://skola.cz"), "https://jidelna.skola.cz");
assert.equal(guessCanteenUrl("not a url"), "");
assert.equal(guessCanteenUrl(""), "");

// CanteenAuthError
const e = new CanteenAuthError();
assert.ok(e instanceof Error);
assert.equal(e.message, "canteen login needed");
console.log("canteen ok");

// ---- parsers (DOMParser from linkedom, a devDependency; fixtures are sanitized, no real account data) ----
const { DOMParser } = await import("linkedom");
globalThis.DOMParser = DOMParser;
const { parseMenu, parsePublicMenu, parseAccount, lazyMenuDates } = await import("../src/lib/canteen.ts");

// iCanteen 2.23 logged-in day page (main.jsp?day=…): .jidelnicekItem row, .order-checkbox state,
// .maxbutton[data-price], allergen tags plus allergens written into the meal text.
const newDay = `
<div class="jidelnicekItem" aria-labelledby="day-2027-01-04">
  <div class="jidelnicekItemWrapper"><div class="jidWrapLeft">
    <div class="order-checkbox" role="checkbox" aria-checked="true" aria-disabled="false"></div>
    <button class="maxbutton" data-price="45.00" onclick="ajaxOrder(this, 'db/dbProcessOrder.jsp?day=2027-01-04&amp;type=delete&amp;id=11')">
      <span class="smallBoldTitle">Oběd 1</span></button>
  </div>
  <div class="jidWrapCenter">Zeleninová polévka<span class="soup-sep">, </span>drůbeží rizoto, sýr
    <span class="alg textGrey" title="&lt;b&gt;Lepek&lt;/b&gt; - obiloviny"><span>1</span></span> (7, 9)</div></div>
</div>
<div class="jidelnicekItem" aria-labelledby="day-2027-01-04">
  <div class="jidelnicekItemWrapper"><div class="jidWrapLeft">
    <div class="order-checkbox" role="checkbox" aria-checked="false" aria-disabled="true"></div>
    <button class="maxbutton" data-price="45.00" onclick="ajaxOrder(this, 'db/dbProcessOrder.jsp?day=2027-01-04&amp;type=plusburza&amp;id=12&amp;amount=')">
      <span class="smallBoldTitle">Oběd 2</span></button>
  </div>
  <div class="jidWrapCenter">Uzené maso, nastavovaná kaše (1, 7)</div></div>
</div>`;
{
  const days = parseMenu(newDay);
  assert.equal(days.length, 1);
  assert.equal(days[0].date, "2027-01-04");
  assert.equal(days[0].meals.length, 2);
  const [a, b] = days[0].meals;
  assert.deepEqual([a.variant, a.ordered, a.canChange, a.price, a.orderType], ["Oběd 1", true, true, 45, "delete"]);
  assert.equal(a.orderUrl, "db/dbProcessOrder.jsp?day=2027-01-04&type=delete&id=11");
  assert.equal(a.name, "Zeleninová polévka, drůbeží rizoto, sýr");
  assert.deepEqual(a.allergens, ["1", "7", "9"]);
  assert.deepEqual([b.variant, b.ordered, b.canChange, b.orderUrl, b.onBurza], ["Oběd 2", false, false, undefined, false]);
  assert.match(b.burzaUrl, /type=plusburza/);
  assert.equal(b.name, "Uzené maso, nastavovaná kaše");
  assert.deepEqual(b.allergens, ["1", "7"]);
}

// Old iCanteen (2.18) mobile.jsp shape still parses: wrapper rows, "Máte objednáno", Cena text.
const oldDay = `
<div class="jidelnicekItemWrapper">
  <div class="jidWrapCenter">Hrachová polévka, masové kuličky <span class="textGrey">1 3 7</span></div>
  <span class="smallBoldTitle button-link-align">Oběd 1</span>
  <span title="Cena objednaného jídla">: 42,00</span> Máte objednáno
  <a onclick="ajaxOrder(this, 'db/dbProcessOrder.jsp?day=2026-12-22&amp;type=delete&amp;id=3')">zrušit</a>
</div>`;
{
  const days = parseMenu(oldDay);
  assert.equal(days.length, 1);
  assert.equal(days[0].date, "2026-12-22");
  const [m] = days[0].meals;
  assert.deepEqual([m.variant, m.ordered, m.canChange, m.price, m.orderType], ["Oběd 1", true, true, 42, "delete"]);
  assert.deepEqual(m.allergens, ["1", "3", "7"]);
}

// Lazy month/mobile page (2.22+): only day headers + skeletons, no meals — the announced days are
// what getMenu then asks for one by one. Past days are dropped, duplicates merged.
const lazy = `<div class="jidelnicekDen" id="day-2026-12-18"><div class="skeleton" aria-busy="true"></div></div>
<div class="jidelnicekDen" id="day-2026-12-21"><div class="skeleton"></div></div>
<div class="jidelnicekDen" data-date="2027-01-04"><div class="skeleton"></div></div>
<a href="main.jsp?day=2027-01-04">4. 1.</a>`;
assert.deepEqual(parseMenu(lazy), []);
assert.deepEqual(lazyMenuDates(lazy, "2026-12-21"), ["2026-12-21", "2027-01-04"]);

// Credit: 2.23 #creditMeta[data-credit] and the old #Kredit span.
assert.equal(parseAccount(`<meta id="creditMeta" data-credit="454.00">`).credit, 454);
assert.equal(parseAccount(`<span id="Kredit">454,00&nbsp;Kč</span><span id="PoslObj">4. 1. 2027</span>`).credit, 454);
assert.equal(parseAccount(`<span id="Kredit">454,00&nbsp;Kč</span><span id="PoslObj">4. 1. 2027</span>`).orderedUntil, "2027-01-04");

// Public menu on the login page: allergens in parentheses leave the name and join the allergen list.
const pub = `<div class="jidelnicekDen"><span id="day-2027-01-04">pondělí</span>
  <div class="container"><span class="smallBoldTitle">Oběd 1</span>
  <div class="column jidelnicekItem">Drůbeží rizoto, sýr, čaj ( 1 , 7 , 9 )</div></div></div>`;
{
  const days = parsePublicMenu(pub);
  assert.equal(days.length, 1);
  assert.equal(days[0].meals[0].name, "Drůbeží rizoto, sýr, čaj");
  assert.deepEqual(days[0].meals[0].allergens, ["1", "7", "9"]);
}
console.log("canteen parsers ok");

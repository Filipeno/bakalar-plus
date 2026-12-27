// School canteen (iCanteen by Z-WARE, e.g. jidelna.trebesin.cz): menu, credit, ordering and the meal exchange
// ("burza"). iCanteen has no API, so this reads its web pages. Page structure and flows follow Autojídelna's
// icanteenlib (MIT, github.com/Autojidelna/icanteenlib), written for iCanteen 2.18.03, and canteenlib's
// 2.23.10 support (github.com/tomapli/canteenlib) for the newer markup. Since iCanteen 2.22 the month/mobile
// menu pages lazy-load each day (the first answer is only day headers with skeleton placeholders), and 2.23
// moved the meal rows to .jidelnicekItem with an .order-checkbox and the credit to #creditMeta[data-credit];
// both the old and the new markup are read here.
//
// Separate login from Bakaláři. The password goes to the canteen (directly from Android, through the Worker's
// /canteen relay in a browser). If the user lets the app remember it, it is kept encrypted on this device only
// (secrets.ts) so the app can sign in again when iCanteen drops the session; it never reaches the Bakaláři+ server.
// The session cookies stay on the device too (localStorage "bp.canteen").

import { signal } from "@preact/signals";
import { native } from "./native";
import { CLOUD_TIMEOUT, CLOUD_URL, NetError, timedOut, timeLimit } from "./net";
import { secretDel, secretGet, secretPut } from "./secrets";

export interface CanteenState { url: string; cookies: Record<string, string>; loggedIn: boolean; user?: string }

const KEY = "bp.canteen";
export const canteen = signal<CanteenState | null>((() => { try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; } })());
const save = (s: CanteenState | null) => { canteen.value = s; if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); };

export class CanteenAuthError extends Error { constructor() { super("canteen login needed"); } }

/**
 * "https://bakalar.trebesin.cz" -> "https://jidelna.trebesin.cz" (a guess the user can change). "" when the guess
 * could land outside the school's own domain: the canteen password goes to this address.
 */
export const guessCanteenUrl = (school: string) => {
  try {
    const h = new URL(school).hostname.toLowerCase();
    // bakalari.cz hosts many schools, so nothing under it names a school's canteen; IP addresses have no domain.
    if (/(^|\.)bakalari\.cz$/.test(h) || /^[\d.]+$|[:[]/.test(h)) return "";
    const p = h.split(".");
    if (p.length === 2) return `https://jidelna.${h}`;
    // Drop the first label only when it names the service; otherwise it may be the school's own name on a shared domain.
    return p.length > 2 && /^(www|bakalar|bakalari|bakalare|bakaweb|bakalaweb|baka)$/.test(p[0]) ? `https://jidelna.${p.slice(1).join(".")}` : "";
  } catch { return ""; }
};
export const cleanUrl = (u: string) => { const s = u.trim().replace(/\/+$/, ""); return /^https?:\/\//i.test(s) ? s.replace(/^http:/i, "https:") : `https://${s}`; };

// ---------------- transport: no redirects followed, cookies handled here ----------------

interface Raw { status: number; text: string; setCookies: string[]; location: string }

async function raw(url: string, method: "GET" | "POST" = "GET", form?: Record<string, string>, cookies: Record<string, string> = {}): Promise<Raw> {
  // icUiClassic=1 asks iCanteen 2.22+ for the classic menu look (the choice its own status-bar switch
  // remembers in this cookie); the modern look's rows are not the ones parsed below. Older iCanteen
  // versions ignore the unknown cookie.
  const cookie = ["icUiClassic=1", ...Object.entries(cookies).filter(([k, v]) => v && k !== "icUiClassic").map(([k, v]) => `${k}=${v}`)].join("; ");
  const body = form ? new URLSearchParams(form).toString() : undefined;
  const headers: Record<string, string> = { Accept: "text/html" };
  if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (native) {
    if (cookie) headers.Cookie = cookie;
    try {
      const r = await native.call<{ status: number; text: string; setCookies?: string[]; location?: string }>("http", { url, method, headers, body, raw: true });
      return { status: r.status, text: r.text, setCookies: r.setCookies ?? [], location: r.location ?? "" };
    } catch (e) { throw new NetError((e as Error).message || "offline", 0, navigator.onLine ? "unreachable" : "offline"); }
  }
  if (cookie) headers["X-BP-Cookie"] = cookie;
  let r: Response;
  try { r = await fetch(`${CLOUD_URL}/canteen?u=${encodeURIComponent(url)}`, { method, headers, body, signal: timeLimit(CLOUD_TIMEOUT) }); }
  catch (e) { throw new NetError("offline", 0, timedOut(e) || navigator.onLine ? "unreachable" : "offline"); }
  if (r.status === 504 && r.headers.get("x-relay") === "timeout") throw new NetError("unreachable", 504, "unreachable");
  if (r.status === 403 && r.headers.get("x-relay") === "denied") throw new NetError(await r.text(), 403, "relay");
  let setCookies: string[] = [];
  try { setCookies = JSON.parse(r.headers.get("X-BP-Set-Cookie") || "[]"); } catch { /* none */ }
  return { status: r.status, text: await r.text(), setCookies, location: r.headers.get("X-BP-Location") ?? "" };
}

/** Apply Set-Cookie headers to the jar ("name=; ..." or Max-Age=0 deletes). */
function merge(jar: Record<string, string>, setCookies: string[]) {
  for (const sc of setCookies) {
    const [pair, ...attrs] = sc.split(";");
    const i = pair.indexOf("=");
    if (i < 1) continue;
    const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim();
    if (!value || attrs.some((a) => /^\s*max-age\s*=\s*0\s*$/i.test(a))) delete jar[name]; else jar[name] = value;
  }
}

const isLoginPage = (r: Raw) => (r.status >= 300 && /\/login/i.test(r.location)) || /přihlášení uživatele|name="j_password"/i.test(r.text);

/**
 * A page of the logged-in canteen; throws CanteenAuthError when the session (and "remember me") ran out.
 * `expect` must appear in the page: when iCanteen drops a session it doesn't always send the login page, it can
 * answer with some other page (or redirect to its home page) - that must not be read as "no menu".
 */
/**
 * One canteen request at a time, each with the newest cookies. iCanteen replaces the "remember me" cookie whenever
 * it is used; two requests sent together with the same old one look like a stolen cookie to it, and it signs the
 * user out everywhere (that is what happened when the menu, credit and exchange loaded in parallel).
 */
let queue: Promise<unknown> = Promise.resolve();
function page(path: string, expect: RegExp): Promise<string> {
  const run = queue.then(() => pageNow(path, expect));
  queue = run.catch(() => {});
  return run;
}

async function pageNow(path: string, expect: RegExp, retried = false): Promise<string> {
  const s = canteen.value;
  if (!s?.loggedIn) throw new CanteenAuthError();
  const jar = { ...s.cookies };
  const get = async (url: string) => { const r = await raw(url, "GET", undefined, jar); merge(jar, r.setCookies); return r; };
  let r = await get(s.url + path);
  // "Remember me" signs in again and redirects, sometimes to the home page: follow, then ask for the page again.
  for (let hops = 0; r.status >= 300 && r.status < 400 && r.location && !/\/login/i.test(r.location) && hops < 3; hops++) {
    r = await get(new URL(r.location, s.url).toString());
    if (r.status === 200 && !expect.test(r.text)) r = await get(s.url + path);
  }
  if (isLoginPage(r) || (r.status >= 300 && r.status < 400) || (r.status === 200 && !expect.test(r.text))) {
    save({ ...s, cookies: jar, loggedIn: false });
    // Signed out by the canteen: sign in again with the remembered password, once, then retry the page.
    if (!retried && s.user) {
      const pw = await secretGet(PW);
      if (pw) {
        const ok = await signIn(s.url, s.user, pw).catch(() => null);
        if (ok) return pageNow(path, expect, true);
        if (ok === false) await secretDel(PW);   // the password was changed
      }
    }
    throw new CanteenAuthError();
  }
  save({ ...s, cookies: jar });
  if (r.status !== 200) throw new NetError(`HTTP ${r.status}`, r.status, "http");
  return r.text;
}

// ---------------- login ----------------

const PW = "canteen-password";

/** Returns false for a wrong name or password. `remember`: keep the password (encrypted, on this device only). */
export async function canteenLogin(url: string, user: string, password: string, remember = true): Promise<boolean> {
  const ok = await signIn(url, user, password);
  if (ok && remember) await secretPut(PW, password).catch(() => {});
  if (ok && !remember) await secretDel(PW);
  return ok;
}

async function signIn(url: string, user: string, password: string): Promise<boolean> {
  const base = cleanUrl(url);
  const jar: Record<string, string> = {};
  const first = await raw(`${base}/login`, "GET", undefined, jar);
  if (first.status !== 200 || !/iCanteen/i.test(first.text)) throw new NetError("not iCanteen", first.status, "notcanteen");
  merge(jar, first.setCookies);
  const doc = new DOMParser().parseFromString(first.text, "text/html");
  const csrf = doc.querySelector<HTMLInputElement>('input[name="_csrf"]')?.value || jar["XSRF-TOKEN"] || "";
  const r = await raw(`${base}/j_spring_security_check`, "POST", {
    j_username: user, j_password: password, terminal: "false", _csrf: csrf,
    _spring_security_remember_me: "on", targetUrl: "/faces/secured/main.jsp?terminal=false&status=true&printer=false&keyboard=false",
  }, jar);
  const bad = r.setCookies.some((c) => /^remember-me=\s*;/i.test(c)) || /\/login/i.test(r.location) || isLoginPage(r);
  if (bad) return false;
  merge(jar, r.setCookies);
  save({ url: base, cookies: jar, loggedIn: true, user });
  return true;
}

export function canteenLogout() {
  const s = canteen.value;
  void secretDel(PW);
  if (s?.loggedIn) void raw(`${s.url}/logout`, "GET", undefined, s.cookies).catch(() => {});
  save(s ? { url: s.url, cookies: {}, loggedIn: false } : null);
}

export const setCanteenUrl = (url: string) => save({ url: cleanUrl(url), cookies: {}, loggedIn: false });

// ---------------- parsing ----------------

export interface Meal {
  date: string;               // ISO
  variant: string;            // "Oběd 1"
  name: string;
  allergens: string[];        // ["1", "3", "7"]
  price?: number;
  ordered: boolean;
  canChange: boolean;         // false = "nelze objednat / zrušit"
  orderUrl?: string;          // make | delete | reorder
  orderType?: "make" | "delete" | "reorder";
  burzaUrl?: string;          // plusburza (put in) | minusburza (take back) | multiburza
  onBurza: boolean;           // I put it into the exchange
}
export interface MenuDay { date: string; meals: Meal[] }

const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const tidy = (s: string) => s.replace(/\s*\*\s*/g, " ").replace(/\s+,/g, ",").replace(/\s{2,}/g, " ").replace(/^[\s,–-]+|[\s,–-]+$/g, "").trim();
const unamp = (s: string) => s.replace(/&amp;/g, "&");
const czDate = (s: string) => { const m = /(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/.exec(s); return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };
const num = (s: string) => { const n = parseFloat(s.replace(/[^\d,.-]/g, "").replace(",", ".")); return Number.isFinite(n) ? n : undefined; };

function allergensOf(el: Element): string[] {
  const out = new Set<string>();
  for (const g of el.querySelectorAll(".textGrey, .alg")) for (const m of (g.textContent ?? "").matchAll(/\d+/g)) out.add(m[0]);
  return [...out].sort((a, b) => +a - +b);
}

/** Meal name with the allergen tags removed; allergens written into the text ("(1, 3, 7)", "[7]") are
 *  taken out of the name and returned with the tagged ones. */
function mealName(center: Element | null | undefined): { name: string; allergens: string[] } {
  const allergens = new Set(center ? allergensOf(center) : []);
  const c = center?.cloneNode(true) as Element | undefined;
  c?.querySelectorAll(".textGrey, .alg, sub").forEach((x) => x.remove());
  const name = tidy(text(c ?? null)
    .replace(/\(\s*(\d{1,2}(?:\s*,\s*\d{1,2})+)\s*\)/g, (_, list: string) => { list.split(",").forEach((n) => allergens.add(n.trim())); return " "; })
    .replace(/\[\s*(\d{1,2})\s*\]/g, (_, n: string) => { allergens.add(n); return " "; }));
  return { name, allergens: [...allergens].sort((a, b) => +a - +b) };
}

/** The public menu on the login page (no login needed). */
export function parsePublicMenu(html: string): MenuDay[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const days: MenuDay[] = [];
  for (const day of doc.querySelectorAll(".jidelnicekDen")) {
    const date = /day-(\d{4}-\d{2}-\d{2})/.exec(day.innerHTML)?.[1];
    if (!date) continue;
    const meals: Meal[] = [];
    for (const row of day.querySelectorAll(".container")) {
      const variant = text(row.querySelector(".smallBoldTitle"));
      const item = row.querySelector(".column.jidelnicekItem") ?? row.querySelector(".jidelnicekItem:not(.smallBoldTitle)");
      if (!variant || !item) continue;
      const { name, allergens } = mealName(item);
      meals.push({ date, variant, name, allergens, ordered: false, canChange: false, onBurza: false });
    }
    if (meals.length) days.push({ date, meals });
  }
  return days;
}

/** The logged-in menu. Old iCanteen: mobile.jsp lists every day you can order, one
 *  .jidelnicekItemWrapper per meal. iCanteen 2.23: the meal row is .jidelnicekItem (aria-labelledby
 *  carries the day) around that wrapper, the order state is .order-checkbox[aria-checked/aria-disabled]
 *  and the price is .maxbutton[data-price]. Both shapes are read. */
export function parseMenu(html: string): MenuDay[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const byDate = new Map<string, Meal[]>();
  // The public menu also uses .jidelnicekItem for the meal-text column; only rows that wrap an order
  // control are logged-in meal rows.
  const items = [...doc.querySelectorAll(".jidelnicekItem")].filter((el) => el.querySelector(".jidelnicekItemWrapper, .order-checkbox, .maxbutton"));
  const rows = items.length ? items : [...doc.querySelectorAll(".jidelnicekItemWrapper")];
  for (const el of rows) {
    const h = el.innerHTML;
    const date = /day-(\d{4}-\d{2}-\d{2})/.exec(`${el.getAttribute("aria-labelledby") ?? ""} ${h}`)?.[1] ?? /day=(\d{4}-\d{2}-\d{2})/.exec(h)?.[1];
    if (!date) continue;
    const { name, allergens } = mealName(el.querySelector(".jidWrapCenter"));
    const orderUrl = /ajaxOrder\(this,\s*['"]([^'"]+)['"]/.exec(h)?.[1];
    const burzaUrl = /(db\/dbProcessOrder\.jsp[^'"]*type=(?:plusburza|minusburza|multiburza)[^'"]*)/.exec(h)?.[1];
    const checkbox = el.querySelector(".order-checkbox");
    const canChange = checkbox?.getAttribute("aria-disabled") != null
      ? checkbox.getAttribute("aria-disabled") === "false"
      : !/nelze zrušit|nelze objednat|nelze změnit/i.test(text(el));
    const meal: Meal = {
      date,
      variant: text(el.querySelector(".maxbutton .smallBoldTitle") ?? el.querySelector(".smallBoldTitle.button-link-align") ?? el.querySelector(".smallBoldTitle")),
      name,
      allergens,
      price: num(el.querySelector(".maxbutton")?.getAttribute("data-price") ?? "")
        ?? num(/Cena (?:objednaného jídla|při objednání jídla)"?\s*>?\s*(?::|&nbsp;)?\s*([\d\s,.]+)/i.exec(h)?.[1] ?? ""),
      ordered: checkbox?.getAttribute("aria-checked") === "true" || /Máte objednáno/i.test(h),
      canChange,
      orderUrl: canChange && orderUrl ? unamp(orderUrl) : undefined,
      orderType: (/type=(make|delete|reorder)/.exec(orderUrl ?? "")?.[1] as Meal["orderType"]) ?? undefined,
      burzaUrl: burzaUrl ? unamp(burzaUrl) : undefined,
      onBurza: !!burzaUrl && /minusburza/.test(burzaUrl),
    };
    byDate.set(date, [...(byDate.get(date) ?? []), meal]);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, meals]) => ({ date, meals }));
}

/** Days a lazy menu page (iCanteen 2.22+ month/mobile) announces in its headers before the meals
 *  themselves are loaded by Ajax: ISO dates from today on, in order, at most 20. */
export function lazyMenuDates(html: string, todayIso: string): string[] {
  const found = new Set<string>();
  for (const m of html.matchAll(/(?:day-|data-date=["'])(\d{4}-\d{2}-\d{2})/g)) if (m[1] >= todayIso) found.add(m[1]);
  return [...found].sort().slice(0, 20);
}

export interface Account { credit?: number; orderedUntil?: string }

export function parseAccount(html: string): Account {
  const doc = new DOMParser().parseFromString(html, "text/html");
  // iCanteen 2.23: #creditMeta[data-credit]; older: the #Kredit span's text.
  const credit = num(doc.getElementById("creditMeta")?.getAttribute("data-credit") ?? "") ?? num(text(doc.getElementById("Kredit")));
  return { credit, orderedUntil: czDate(text(doc.getElementById("PoslObj"))) || undefined };
}

export interface BurzaItem { date: string; variant: string; name: string; place: string; count: number; url: string }

export function parseBurza(html: string): BurzaItem[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out: BurzaItem[] = [];
  for (const tr of doc.querySelectorAll("tr.mouseOutRow")) {
    const td = [...tr.querySelectorAll("td")].map((x) => text(x));
    const url = /'(db\/[^']+)'/.exec(tr.innerHTML)?.[1];
    if (!url || td.length < 5) continue;
    out.push({ variant: td[0], date: czDate(td[1]), name: tidy(td[2]), place: td[3], count: parseInt(td[4]) || 1, url: unamp(url) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------- reading and actions ----------------

export async function getPublicMenu(url: string): Promise<MenuDay[]> {
  const r = await raw(`${cleanUrl(url)}/login`);
  if (r.status !== 200) throw new NetError(`HTTP ${r.status}`, r.status, "http");
  return parsePublicMenu(r.text);
}
/** The public menu at an address someone typed, before it is saved: says whether it is a canteen at all. */
export async function findPublicMenu(url: string): Promise<MenuDay[]> {
  const r = await raw(`${cleanUrl(url)}/login`);
  if (r.status !== 200 || !/iCanteen/i.test(r.text)) throw new NetError("not iCanteen", r.status, "notcanteen");
  return parsePublicMenu(r.text);
}
// What each page must contain to count as "signed in" (see page()).
const MENU_PAGE = /jidelnicek|orderContent|Litujeme/i;

/**
 * The orderable menu. Old iCanteen answers mobile.jsp with every meal at once. iCanteen 2.22+ answers
 * it with day headers and skeleton placeholders and loads each day by Ajax, which read as "no menu";
 * then each announced day is asked for on its own (main.jsp?day=…, the daily page, which is not lazy).
 * A page that says there is no menu ("Litujeme…") stays an honest empty menu; a menu page that cannot
 * be read at all is an error, not "no menu".
 */
export async function getMenu(): Promise<MenuDay[]> {
  const html = await page("/faces/secured/mobile.jsp?terminal=false&keyboard=&printer=", MENU_PAGE);
  const days = parseMenu(html);
  if (days.length) return days;
  if (/Litujeme|žádný jídelníček|jídelníček (?:není|zatím není)/i.test(html)) return days;
  const now = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  let dates = lazyMenuDates(html, iso(now));
  if (!dates.length) {
    // No announced days either: ask for the next three weeks of weekdays (covers the Christmas gap,
    // when the next menu day can be a fortnight away). Days without a menu answer with no meals.
    dates = Array.from({ length: 21 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + i))
      .filter((d) => d.getDay() >= 1 && d.getDay() <= 5).map(iso);
  }
  const byDate = new Map<string, Meal[]>();
  let failed: unknown = null;
  for (const date of dates) {
    try {
      for (const day of parseMenu(await page(`/faces/secured/main.jsp?day=${date}&terminal=false&printer=false&keyboard=false`, MENU_PAGE)))
        if (!byDate.has(day.date)) byDate.set(day.date, day.meals);
    } catch (e) {
      if (e instanceof CanteenAuthError) throw e;
      failed ??= e;
    }
  }
  const out = [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, meals]) => ({ date, meals }));
  if (out.length) return out;
  if (failed) throw failed;
  if (/skeleton|aria-busy/i.test(html)) throw new NetError("canteen menu unreadable", 0, "canteen");
  return out;
}
export const getAccount = async () => parseAccount(await page("/web/setting", /id="Kredit"|creditMeta|Kredit/));
export const getBurza = async () => parseBurza(await page("/faces/secured/burza.jsp", /tableDataShow|burz/i));

/**
 * Order, cancel, re-order, put into / take from the exchange: iCanteen does all of it with a GET to the link the
 * page gave (it carries its own token). Spends or returns real credit, so the UI asks first.
 */
export async function canteenAction(link: string) {
  const path = link.endsWith("amount=") ? `${link}1` : link;
  const res = await page(`/faces/secured/${path.replace(/^\/+/, "")}`, /[\s\S]/);
  if (/(^|\W)(fail|Chyba)(\W|$)/i.test(res.slice(0, 400))) throw new NetError(res.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) || "error", 0, "canteen");
}

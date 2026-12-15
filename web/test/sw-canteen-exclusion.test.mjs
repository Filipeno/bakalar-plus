// Static regression test for bakalar-plus H1 (deep audit 2026-12-08):
// the service worker must NOT cache canteen responses.
// It only reads web/public/sw.js as text; it does not run the
// service worker and does not need a browser or a live school.
// Run on the PC: node web/test/sw-canteen-exclusion.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const swPath = path.join(here, "..", "public", "sw.js");
const src = readFileSync(swPath, "utf8");

// Strip comments so a "/canteen" mentioned in a comment does not pass.
const code = src
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|\s)\/\/.*$/gm, "$1");

const DYNAMIC = ["/relay", "/cal", "/push", "/me", "/canteen"];

test("sw.js excludes /canteen from caching", () => {
  assert.ok(
    code.includes("/canteen"),
    "sw.js must mention /canteen in its fetch-handler exclusion"
  );
  assert.ok(
    /startsWith\(\s*["']\/canteen["']\s*\)/.test(code) ||
      /["']\/canteen["']/.test(code),
    "sw.js must check the /canteen path (e.g. url.pathname.startsWith(\"/canteen\"))"
  );
});

test("sw.js keeps the other dynamic exclusions", () => {
  for (const p of DYNAMIC.slice(0, 4)) {
    assert.ok(code.includes(p), `sw.js must still exclude ${p}`);
  }
});

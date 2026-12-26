/**
 * One process for all these tests: they share the recorded answers, and
 * recording them again goes through the parts in this order. An address paid in
 * one part is used in a later one.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import "./client/accepted.ts";
import "./client/refused.ts";
import "./client/unchecked.ts";
import "./client/received.ts";
import "./client/life.ts";
import "./client/signing.ts";
import "./client/reading.ts";

test("every part is imported above: a forgotten one would never run", () => {
  const imported = readFileSync(new URL(import.meta.url), "utf8").matchAll(/^import "\.\/client\/(.+)";$/gm);
  // The helpers, which hold no test.
  const files = [...Array.from(imported, ([, file]) => file), "requests.ts"];
  assert.deepEqual(readdirSync(new URL("./client/", import.meta.url)).sort(), files.sort());
});

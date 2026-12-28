import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createEngines } = require("../desktop/engine.cjs");
const { createMailMarker, drawMarkers, trayLabel } = require("../desktop/tray-status.cjs");

const file = path.join(mkdtempSync(path.join(tmpdir(), "hajjaj-engine-")), "engine");
writeFileSync(file, `#!${process.execPath}
let served = 0;
require("node:readline").createInterface({ input: process.stdin }).on("line", async (line) => {
  const { command, value } = JSON.parse(line);
  served++;
  if (command === "crash") process.exit(1);
  if (command === "hang") return;
  if (command === "slow") await new Promise((done) => setTimeout(done, 150));
  const answer = command === "refuse"
    ? { ok: false, error: "no", code: "sign-in-rejected" }
    : { ok: true, data: { pid: process.pid, served, value } };
  const text = JSON.stringify(answer) + "\\n";
  process.stdout.write(text.slice(0, 9));
  setTimeout(() => process.stdout.write(text.slice(9)), 5);
});
`);
chmodSync(file, 0o755);

const options = { skip: process.platform === "win32" };
function setup(t) {
  const engines = createEngines({ executable: () => file, database: () => "db" });
  t.after(() => engines.stop());
  return {
    engines,
    run: (command, { id = "a", value, timeout } = {}) =>
      engines.run({ command, value, account: { id } }, timeout),
  };
}

test("requests share one engine per account and stay in order", options, async (t) => {
  const { run } = setup(t);
  const [first, second, other] = await Promise.all([
    run("slow", { value: "ü".repeat(200_000) }), run("ok", { value: 2 }), run("ok", { id: "b" }),
  ]);
  assert.equal(first.value.length, 200_000);
  assert.deepEqual([first.served, second.served, second.value], [1, 2, 2]);
  assert.equal(first.pid, second.pid);
  assert.notEqual(first.pid, other.pid);
});
test("a refused request keeps the engine and its error code", options, async (t) => {
  const { run } = setup(t);
  const before = await run("ok");
  await assert.rejects(run("refuse"), { message: "no", code: "sign-in-rejected" });
  assert.equal((await run("ok")).pid, before.pid);
});
test("a crash fails only the request that was running", options, async (t) => {
  const { run } = setup(t);
  const other = await run("ok", { id: "b" });
  const crashed = assert.rejects(run("crash"), /closed before completing/);
  const next = run("ok", { value: 7 });
  await crashed;
  assert.deepEqual([(await next).value, (await next).served], [7, 1]);
  assert.equal((await run("ok", { id: "b" })).pid, other.pid);
});
test("a stalled request times out and the next one gets a new engine", options, async (t) => {
  const { run } = setup(t);
  await assert.rejects(run("hang", { timeout: 100 }), /took too long/);
  assert.equal((await run("ok")).served, 1);
});
test("waking from sleep replaces engines without losing requests", options, async (t) => {
  const { engines, run } = setup(t);
  const before = await run("ok");
  const running = run("slow");
  const waiting = run("ok");
  engines.refresh();
  assert.equal((await running).pid, before.pid);
  assert.notEqual((await waiting).pid, before.pid);
  const idle = (await waiting).pid;
  engines.refresh();
  assert.notEqual((await run("ok")).pid, idle);
});
test("a missing engine rejects every request", options, async () => {
  const engines = createEngines({ executable: () => "/nowhere/engine", database: () => "db" });
  const input = { command: "ok", account: { id: "a" } };
  const results = await Promise.allSettled([engines.run(input), engines.run(input)]);
  assert.deepEqual(results.map((result) => result.reason?.code), ["ENOENT", "ENOENT"]);
});

test("the tray marks mail that arrives while the window is not in use", () => {
  const marker = createMailMarker();
  const fresh = () => marker.status().fresh;
  marker.count(3, true);
  assert.equal(fresh(), false);
  marker.count(4, false);
  assert.equal(fresh(), true);
  marker.count(3, false);
  assert.equal(fresh(), true);
  marker.seen();
  marker.count(3, false);
  assert.equal(fresh(), false);
  marker.count(5, false);
  marker.count(0, false);
  assert.equal(fresh(), false);
});
test("tray markers are drawn separately and leave the source image alone", () => {
  const blank = Buffer.alloc(32 * 32 * 4);
  const pixel = (image, x, y) => [...image.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
  const both = drawMarkers(blank, 32, 32, { mail: true, update: "1.2.3" });
  assert.deepEqual(pixel(both, 24, 8), [0x35, 0x39, 0xe5, 255]);
  assert.deepEqual(pixel(both, 24, 24), [0x43, 0xa0, 0x2e, 255]);
  assert.deepEqual(pixel(both, 4, 4), [0, 0, 0, 0]);
  assert(drawMarkers(blank, 32, 32, {}).equals(blank));
  assert(blank.every((byte) => byte === 0));
  assert.equal(trayLabel({ unread: 2, update: "1.2.3", ready: true }), "Hajjaj Mail — 2 unread — Version 1.2.3 is ready to install");
  assert.equal(trayLabel({ unread: 0, update: "1.2.3", ready: false }), "Hajjaj Mail — Version 1.2.3 is available");
  assert.equal(trayLabel({ unread: 0, update: null }), "Hajjaj Mail");
});

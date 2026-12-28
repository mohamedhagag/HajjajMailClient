import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createUpdater, selectUpdate } = require("../desktop/updates.cjs");

const base = "https://github.com/mohamedhagag/HajjajMailClient/releases/download";
const names = (version) => [
  `Hajjaj-Mail-${version}-x64-Setup.exe`,
  `Hajjaj-Mail-${version}-x86_64.AppImage`,
  `Hajjaj-Mail-${version}-macOS-arm64.dmg`,
  `Hajjaj-Mail-${version}-macOS-x64.dmg`,
];
const release = (version) => ({
  tag_name: `v${version}`,
  assets: names(version).map((name) => ({
    name, browser_download_url: `${base}/v${version}/${name}`, size: name.length,
    digest: "sha256:" + createHash("sha256").update(name).digest("hex"),
  })),
});

/** Runs the updater as another platform against a simulated GitHub. */
function setup(t, { platform, appImage = false, packaged = true, bundle = null, replace = async () => {} }) {
  const folder = mkdtempSync(path.join(tmpdir(), "hajjaj-updates-"));
  const saved = {
    platform: Object.getOwnPropertyDescriptor(process, "platform"),
    arch: Object.getOwnPropertyDescriptor(process, "arch"),
    fetch: globalThis.fetch, appImage: process.env.APPIMAGE,
  };
  Object.defineProperty(process, "platform", { ...saved.platform, value: platform });
  Object.defineProperty(process, "arch", { ...saved.arch, value: "x64" });
  delete process.env.APPIMAGE;
  const target = path.join(folder, "Hajjaj.AppImage");
  if (appImage) {
    writeFileSync(target, "old");
    process.env.APPIMAGE = target;
  }
  const github = { releases: [], checks: 0, downloads: 0, offline: false, hold: null };
  globalThis.fetch = async (url) => {
    if (github.offline) throw new Error("offline");
    if (String(url).startsWith("https://api.github.com/")) {
      github.checks++;
      return Response.json(github.releases);
    }
    github.downloads++;
    await github.hold;
    return new Response(path.basename(new URL(url).pathname));
  };
  t.after(() => {
    Object.defineProperty(process, "platform", saved.platform);
    Object.defineProperty(process, "arch", saved.arch);
    globalThis.fetch = saved.fetch;
    if (saved.appImage === undefined) delete process.env.APPIMAGE;
    else process.env.APPIMAGE = saved.appImage;
  });
  const calls = { notified: [], restarted: [], opened: [], replaced: [] };
  const updates = createUpdater({
    app: { isPackaged: packaged, getVersion: () => "1.0.0", getPath: () => folder },
    notify: (...args) => calls.notified.push(args),
    restart: (...args) => calls.restarted.push(args),
    open: (url) => calls.opened.push(url),
    mac: {
      replaceableBundle: async () => bundle,
      replaceBundle: async (...args) => {
        calls.replaced.push([path.basename(args[0]), args[1]]);
        await replace();
      },
    },
  });
  const leftovers = () => readdirSync(folder).filter((name) => name.startsWith(".hajjaj-update-"));
  return { calls, folder, github, leftovers, target, updates };
}

test("each platform finds its own package", () => {
  const releases = [release("1.0.1"), release("1.2.0")];
  const pick = (platform, arch) => selectUpdate(releases, "1.0.0", platform, arch)?.filename;
  assert.deepEqual(
    [pick("win32", "x64"), pick("linux", "x64"), pick("darwin", "arm64"), pick("darwin", "x64")],
    names("1.2.0"),
  );
  assert.equal(selectUpdate(releases, "1.2.0", "darwin", "x64"), null);
});
test("a copy that cannot be replaced opens the download", async (t) => {
  const { calls, github, updates } = setup(t, { platform: "darwin" });
  assert.equal((await updates.check()).phase, "current");
  github.releases = [release("1.1.0")];
  assert.deepEqual(await updates.check(), { phase: "available", version: "1.1.0" });
  await updates.check();
  assert.deepEqual(calls.notified, [["1.1.0", "available"]]);
  await updates.install();
  assert.deepEqual(calls.opened, [`${base}/v1.1.0/Hajjaj-Mail-1.1.0-macOS-x64.dmg`]);
  assert.deepEqual([github.downloads, calls.restarted.length], [0, 0]);
});
test("macOS replaces the app and restarts", async (t) => {
  const bundle = "/Applications/Hajjaj Mail.app";
  const { calls, github, leftovers, updates } = setup(t, { platform: "darwin", bundle });
  github.releases = [release("1.1.0")];
  assert.equal((await updates.check()).phase, "ready");
  await updates.install();
  assert.deepEqual(calls.replaced, [["Hajjaj-Mail-1.1.0-macOS-x64.dmg", bundle]]);
  assert.deepEqual(calls.restarted, [[process.execPath, []]]);
  assert.deepEqual(leftovers(), []);
});
test("macOS offers the download when the app cannot be replaced", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { calls, github, leftovers, updates } = setup(t, {
    platform: "darwin", bundle: "/Applications/Hajjaj Mail.app",
    replace: async () => { throw new Error("Operation not permitted"); },
  });
  github.releases = [release("1.1.0")];
  await updates.check();
  await assert.rejects(updates.install(), /Download update/);
  assert.deepEqual(updates.status(), { phase: "available", version: "1.1.0" });
  assert.deepEqual([calls.restarted, leftovers()], [[], []]);
  await updates.install();
  assert.equal(calls.opened.length, 1);
});
test("Windows installs quietly and removes old installers", async (t) => {
  const { calls, folder, github, leftovers, updates } = setup(t, { platform: "win32" });
  writeFileSync(path.join(folder, ".hajjaj-update-old"), "");
  github.releases = [release("1.1.0")];
  assert.equal((await updates.check()).phase, "ready");
  assert.equal(leftovers().length, 1);
  await updates.install();
  const [[file, args]] = calls.restarted;
  assert.equal(path.basename(file), "Hajjaj-Mail-1.1.0-x64-Setup.exe");
  assert.deepEqual(args, ["--updated", "/S", "--force-run"]);
  updates.discard();
  assert(existsSync(file));
});
test("a newer release replaces a waiting update", async (t) => {
  const { calls, github, leftovers, target, updates } = setup(t, { platform: "linux", appImage: true });
  github.releases = [release("1.1.0")];
  await updates.check();
  github.releases.push(release("1.2.0"));
  let resume;
  github.hold = new Promise((done) => { resume = done; });
  const checking = updates.check();
  assert.deepEqual(updates.status(), { phase: "ready", version: "1.1.0" });
  resume();
  assert.deepEqual(await checking, { phase: "ready", version: "1.2.0" });
  assert.equal(leftovers().length, 1);
  await updates.install();
  assert.equal(readFileSync(target, "utf8"), "Hajjaj-Mail-1.2.0-x86_64.AppImage");
  assert.deepEqual(calls.restarted, [[target, []]]);
  assert.deepEqual(leftovers(), []);
});
test("a failed check keeps the waiting update, and quitting removes it", async (t) => {
  const { github, leftovers, updates } = setup(t, { platform: "win32" });
  github.offline = true;
  assert.equal((await updates.check()).phase, "error");
  github.offline = false;
  github.releases = [release("1.1.0")];
  await updates.check();
  github.offline = true;
  assert.deepEqual(await updates.check(), { phase: "ready", version: "1.1.0" });
  updates.discard();
  assert.deepEqual(leftovers(), []);
});
test("installing wins over a check that is still downloading", async (t) => {
  const { calls, github, leftovers, updates } = setup(t, { platform: "win32" });
  github.releases = [release("1.1.0")];
  await updates.check();
  github.releases.push(release("1.2.0"));
  let resume;
  github.hold = new Promise((done) => { resume = done; });
  const checking = updates.check();
  while (github.downloads < 2) await new Promise((done) => setTimeout(done, 5));
  await updates.install();
  resume();
  assert.equal((await checking).phase, "installing");
  assert.match(calls.restarted[0][0], /1\.1\.0/);
  assert.equal(leftovers().length, 1);
});
test("checks run ten seconds after start and then every hour", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { github, updates } = setup(t, { platform: "darwin" });
  const after = async (milliseconds) => {
    t.mock.timers.tick(milliseconds);
    await new Promise((done) => setImmediate(done));
    return github.checks;
  };
  updates.start();
  assert.equal(await after(9_999), 0);
  assert.equal(await after(1), 1);
  assert.equal(await after(60 * 60_000 - 10_001), 1);
  assert.equal(await after(1), 2);
  assert.equal(await after(60 * 60_000), 3);
});
test("waking from sleep checks only when an hour has passed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  const { github, updates } = setup(t, { platform: "darwin" });
  await updates.check();
  t.mock.timers.setTime(1e12 + 59 * 60_000);
  await updates.checkIfDue();
  assert.equal(github.checks, 1);
  t.mock.timers.setTime(1e12 + 60 * 60_000);
  await updates.checkIfDue();
  assert.equal(github.checks, 2);
});
test("a development build does not check", async (t) => {
  const { github, updates } = setup(t, { platform: "linux", packaged: false });
  assert.equal((await updates.check()).phase, "unavailable");
  assert.equal(github.checks, 0);
});

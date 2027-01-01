import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createMailWatchers } = require("../desktop/mail-watchers.cjs");

const file = path.join(mkdtempSync(path.join(tmpdir(), "hajjaj-watch-")), "engine");
writeFileSync(file, `#!${process.execPath}
const say = (line) => process.stdout.write(line + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { account, folder } = JSON.parse(line);
  const inbox = folder === "INBOX";
  if (account.id === "refusing" && !inbox) { say("sign-in-rejected"); process.exit(1); }
  if (account.id === "everywhere") say("all-folders");
  say("listening");
  // Renewing IDLE repeats "listening", which is not news.
  if (account.id === "busy") { say("listening"); say("changed"); }
  if (account.id === "everywhere") say('changed "Caf&AOk- a"');
  if (account.id === "dropped") process.exit(1);
}).on("close", () => process.exit(0));
`);
chmodSync(file, 0o755);

const options = { skip: process.platform === "win32" };
function watch(t, id) {
  const changes = [];
  const watchers = createMailWatchers({
    executable: () => file,
    authenticate: async (account) => ({ account, password: "p" }),
    onChange: (account, folder) => changes.push(folder),
    onRejected: () => assert.fail("nothing was rejected"),
    retryDelay: 100,
  });
  t.after(() => watchers.stop());
  watchers.reconcile([{ id }]);
  return { changes, watchers };
}
const settled = (ms = 900) => new Promise((done) => setTimeout(done, ms));

test("mail is checked on connecting and on each announcement", options, async (t) => {
  const [quiet, busy] = [watch(t, "quiet"), watch(t, "busy")];
  await settled();
  assert.deepEqual([quiet.changes, busy.changes], [["INBOX"], ["INBOX", "INBOX"]]);
});
test("a dropped connection is replaced and mail is checked again", options, async (t) => {
  const { changes } = watch(t, "dropped");
  await settled();
  assert.ok(changes.length >= 2);
});
test("chosen folders get their own connections, up to three", options, async (t) => {
  const { changes, watchers } = watch(t, "quiet");
  watchers.setFolders("quiet", ["inbox", "A", "B", "C", "D"]);
  await settled();
  assert.deepEqual(changes.toSorted(), ["A", "B", "C", "INBOX"]);
  changes.length = 0;
  watchers.setFolders("quiet", ["B", "D", "A"]);
  await settled();
  assert.deepEqual(changes, ["D"]);
  changes.length = 0;
  watchers.refresh();
  await settled();
  assert.deepEqual(changes.toSorted(), ["A", "B", "D", "INBOX"]);
  assert.throws(() => watchers.setFolders("quiet", [1]), /Invalid folder list/);
});
test("one connection is enough when the server reports every folder", options, async (t) => {
  const { changes, watchers } = watch(t, "everywhere");
  watchers.setFolders("everywhere", ["A", "B"]);
  await settled();
  assert.deepEqual(changes, ["INBOX", "Caf&AOk- a"]);
});
test("a server that refuses more connections keeps the inbox", options, async (t) => {
  const { changes, watchers } = watch(t, "refusing");
  watchers.setFolders("refusing", ["A"]);
  await settled();
  assert.deepEqual(changes, ["INBOX"]);
});

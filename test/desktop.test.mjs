import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { draftChanges, mergeDrafts } from "../src/draft-store.ts";

const require = createRequire(import.meta.url);
const { createLoginGuard } = require("../desktop/login-guard.cjs");
const { menuTemplate } = require("../desktop/menu.cjs");
const minute = 60_000;

test("rejected sign-ins pause for longer each time", () => {
  let time = 0;
  const guard = createLoginGuard(() => time);
  const account = { id: "a", email: "a@example.org", secret: "one" };
  const paused = () => assert.throws(() => guard.check(account), { code: "sign-in-paused" });
  guard.check(account);
  guard.rejected(account);
  time = 4 * minute;
  paused();
  time = 5 * minute;
  guard.check(account);
  guard.rejected(account);
  time = 34 * minute;
  paused();
  guard.allowOnce("a");
  guard.check(account);
  guard.rejected(account);
  time += 119 * minute;
  paused();
  guard.accepted("a");
  guard.check(account);
});
test("a new password is tried at once, and other accounts are unaffected", () => {
  const guard = createLoginGuard(() => 0);
  const account = { id: "a", email: "a@example.org", secret: "one" };
  guard.rejected(account);
  guard.check({ ...account, id: "b" });
  guard.check({ ...account, secret: "two" });
});
test("only macOS gets an application menu, with editing shortcuts", () => {
  const action = (label) => ({ label });
  assert.equal(menuTemplate("linux", action), null);
  assert.equal(menuTemplate("win32", action), null);
  const roles = menuTemplate("darwin", action).map((item) => item.role);
  assert(roles.includes("appMenu") && roles.includes("editMenu"));
});
test("drafts merge without losing the newest copy", () => {
  const draft = (id, date) => ({ id, date, data: {} });
  const newest = draft("a", "2026-02");
  const merged = mergeDrafts([draft("a", "2026-01"), draft("b", "2026-03")], [newest]);
  assert.deepEqual(merged.map((item) => item.id), ["a", "b"]);
  assert.equal(merged[0], newest);
  const { changed, removed } = draftChanges(new Map([["a", newest], ["c", draft("c", "1")]]), merged);
  assert.deepEqual([changed.map((item) => item.id), removed], [["b"], ["c"]]);
});

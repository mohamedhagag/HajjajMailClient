import assert from "node:assert/strict";
import { test } from "node:test";
import {
  findFolder,
  highlightsNewMail,
  newMailCount,
  receivesMail,
  seeMail,
  specialFolder,
  trackMail,
} from "../src/folders.ts";

const folder = (name, attributes = [], extra = {}) => ({ name, attributes, delimiter: "/", ...extra });

test("a role from the server beats a folder's name", () => {
  const folders = [folder("Trash"), folder("Papierkorb", ["\\Trash"])];
  assert.equal(findFolder(folders, "Trash").name, "Papierkorb");
  assert.equal(specialFolder(folder("Spam", ["\\Archive"])), "Archive");
});
test("common names are recognised, including nested ones", () => {
  assert.equal(findFolder([folder("INBOX.Trash", [], { delimiter: "." })], "Trash").name, "INBOX.Trash");
  assert.equal(findFolder([folder("Junk E-mail")], "Spam").name, "Junk E-mail");
  assert.equal(specialFolder(folder("Trash talk")), null);
});
test("Gmail archives to All Mail", () => {
  const folders = [folder("[Gmail]", ["\\NoSelect"]), folder("[Gmail]/All Mail", ["\\All"])];
  assert.equal(findFolder(folders, "Archive").name, "[Gmail]/All Mail");
  assert.equal(receivesMail(folders[1]), false);
});
test("containers are never chosen, and a missing folder stays missing", () => {
  assert.equal(findFolder([folder("Trash", ["\\NoSelect"])], "Trash"), undefined);
  assert.equal(findFolder([], "Spam"), undefined);
  assert.equal(findFolder([folder("INBOX")], "inbox").name, "INBOX");
});
test("folders use their readable label for recognition", () => {
  assert.equal(specialFolder(folder("&x-", ["\\Junk"], { label: "مزعج" })), "Spam");
  assert.equal(receivesMail(folder("&x-", [], { label: "الرسائل" })), true);
});

const message = (uid, extra = {}) => ({
  id: `Work:1:${uid}`, uid, read: false, messageId: `m${uid}`, ...extra,
});
const nothingMoved = () => false;

test("mail that was there before the first sync is not new", () => {
  const messages = [message(5), message(4)];
  const seen = trackMail(messages, undefined, nothingMoved);
  assert.deepEqual(seen, { uid: 5, generation: "Work:1" });
  assert.equal(newMailCount(messages, seen), 0);
  assert.equal(newMailCount(messages), 0);
});
test("unread mail is new until the folder is opened", () => {
  const seen = trackMail([message(5)], undefined, nothingMoved);
  const messages = [message(7), message(6, { read: true }), message(5)];
  assert.equal(trackMail(messages, seen, nothingMoved), seen);
  assert.equal(newMailCount(messages, seen), 1);
  const opened = seeMail(messages, seen);
  assert.equal(newMailCount(messages, opened), 0);
  assert.equal(seeMail(messages, opened), opened);
  assert.equal(seeMail([], opened), opened);
});
test("the first message in an empty folder is new", () => {
  const seen = trackMail([], undefined, nothingMoved);
  assert.equal(trackMail([message(1)], seen, nothingMoved), seen);
  assert.equal(newMailCount([message(1)], seen), 1);
});
test("mail the person moved is not new, but later arrivals are", () => {
  const seen = { uid: 5, generation: "Work:1" };
  const messages = [message(7), message(6), message(5)];
  const next = trackMail(messages, seen, (id) => id === "m6");
  assert.deepEqual(next, { uid: 6, generation: "Work:1" });
  assert.equal(newMailCount(messages, next), 1);
});
test("a renumbered folder starts over", () => {
  const messages = [{ ...message(2), id: "Work:2:2" }];
  const seen = trackMail(messages, { uid: 90, generation: "Work:1" }, nothingMoved);
  assert.deepEqual(seen, { uid: 2, generation: "Work:2" });
});
test("sent mail, trash and copies are not highlighted", () => {
  const highlighted = ["Work", "Spam", "Archive", "Sent", "Drafts", "Trash"]
    .filter((name) => highlightsNewMail(folder(name)));
  assert.deepEqual(highlighted, ["Work", "Spam", "Archive"]);
  assert.equal(highlightsNewMail(folder("All Mail", ["\\All"])), false);
});

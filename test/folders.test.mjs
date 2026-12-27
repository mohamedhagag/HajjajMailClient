import assert from "node:assert/strict";
import { test } from "node:test";
import { findFolder, receivesMail, specialFolder } from "../src/folders.ts";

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

import assert from "node:assert/strict";
import { test } from "node:test";
import { replyRecipients } from "../src/reply.ts";

const own = ["Me@example.org"];
const mail = {
  address: "sender@example.org",
  to: ["me@example.org", "Bob@example.org"],
  cc: ["carol@example.org"],
};

test("Reply-To takes the sender's place", () => {
  const item = { ...mail, replyTo: ["support@example.org"] };
  assert.deepEqual(replyRecipients(item, "reply", own), { to: "support@example.org", cc: "" });
  assert.deepEqual(replyRecipients(item, "all", own), {
    to: "support@example.org",
    cc: "Bob@example.org, carol@example.org",
  });
});
test("every Reply-To address is used once and not repeated in Cc", () => {
  const item = { ...mail, replyTo: ["a@example.org", "A@example.org", "bob@example.org"] };
  assert.deepEqual(replyRecipients(item, "all", own), {
    to: "A@example.org, bob@example.org",
    cc: "carol@example.org",
  });
});
test("an address without angle brackets is recovered", () => {
  const item = { ...mail, replyTo: ["Support help@example.org"] };
  assert.equal(replyRecipients(item, "reply", own).to, "help@example.org");
});
test("the sender is used without Reply-To", () => {
  for (const replyTo of [undefined, [], [""]])
    assert.equal(replyRecipients({ ...mail, replyTo }, "reply", own).to, "sender@example.org");
});
test("replying to a sent message goes to its recipients", () => {
  const item = { address: "me@example.org", to: ["bob@example.org"], cc: ["me@example.org"] };
  assert.deepEqual(replyRecipients(item, "all", own), { to: "bob@example.org", cc: "" });
  const note = { address: "me@example.org", to: ["me@example.org"] };
  assert.equal(replyRecipients(note, "reply", own).to, "me@example.org");
});

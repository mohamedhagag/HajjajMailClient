import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { createServer as createVite } from "vite";

const require = createRequire(import.meta.url);
const { addresses, calendarFile, createCalendarLinks } = require("../desktop/calendar-link.cjs");

process.env.TZ = "Europe/Berlin";
globalThis.window = {};
const vite = await createVite({
  configFile: false,
  logLevel: "error",
  server: { middlewareMode: true, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { copyEvents, isCalendarLink, readFeed } = await vite.ssrLoadModule("/src/calendar-feed.ts");
const { calendarOccurrences } = await vite.ssrLoadModule("/src/organizer.ts");

const calendar = (...lines) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-CALNAME:Team", ...lines, "END:VCALENDAR", ""].join("\r\n");
const event = (...lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const zone = [
  "BEGIN:VTIMEZONE", "TZID:New York", "BEGIN:STANDARD", "DTSTART:20001101T020000",
  "TZOFFSETFROM:-0400", "TZOFFSETTO:-0500", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "END:STANDARD",
  "BEGIN:DAYLIGHT", "DTSTART:20000301T020000", "TZOFFSETFROM:-0500", "TZOFFSETTO:-0400",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "END:DAYLIGHT", "END:VTIMEZONE",
].join("\r\n");
const shared = { name: "Team", url: "webcal://x.example/a#b", kind: "calendar", components: null, accountId: "" };

test("calendar links are recognized", () => {
  for (const link of ["webcal://x.example/a", "WEBCALS://x.example/a", "https://x.example/a.ICS?key=1"])
    assert.ok(isCalendarLink(link), link);
  for (const link of ["https://x.example/", "https://x.example/?file=a.ics", "mailto:a@x.example", "file:///a.ics"])
    assert.ok(!isCalendarLink(link), link);
  assert.deepEqual(addresses("webcal://x.example/a?b=1"), ["https://x.example/a?b=1", "http://x.example/a?b=1"]);
  assert.deepEqual(addresses("webcals://x.example/a"), ["https://x.example/a"]);
  for (const link of ["file:///etc/passwd", "webcal:x", "x.example", "https://u:p@x.example/a.ics"])
    assert.throws(() => addresses(link), undefined, link);
});

test("calendars are downloaded, kept for offline use and removed", async (t) => {
  let answer = [200, calendar()];
  const server = createServer((_, response) => response.writeHead(answer[0]).end(answer[1]));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const directory = path.join(mkdtempSync(path.join(tmpdir(), "hajjaj-links-")), "calendars");
  const links = createCalendarLinks({ directory: () => directory, fetch });
  const address = `webcal://127.0.0.1:${server.address().port}/a`;
  assert.equal(await links.saved("one"), "");
  assert.equal(await links.refresh("one", address), calendar());
  for (const [status, body, problem] of [
    [404, "", /no longer exists/], [403, "", /private/], [500, "", /error 500/],
    [200, "<html>", /does not lead to a calendar/],
    [200, "BEGIN:VCALENDAR" + "x".repeat(10 * 1024 * 1024), /larger than 10 MB/],
  ]) {
    answer = [status, body];
    await assert.rejects(links.refresh("one", address), problem);
  }
  assert.equal(await links.saved("one"), calendar());
  await links.remove("one");
  assert.equal(await links.saved("one"), "");
  await assert.rejects(async () => links.saved("../accounts"), /Unknown calendar/);
});

test("only calendar files opened with the app are read", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "hajjaj-files-"));
  const file = path.join(directory, "Team plan é#1.ics");
  const address = pathToFileURL(file).href;
  writeFileSync(file, calendar());
  for (const given of [file, path.basename(file), address])
    assert.equal(calendarFile(given, directory), address, given);
  for (const given of ["--a.ics", "https://x.example/a.ics", "webcal://x.example/a.ics", "notes.txt", ".", undefined])
    assert.equal(calendarFile(given, directory), undefined, given);
  const links = createCalendarLinks({ directory: () => path.join(directory, "saved"), fetch });
  await assert.rejects(links.open(address), /could not be opened/);
  await assert.rejects(links.refresh("one", address), /could not be opened/);
  links.allowFile(address);
  assert.equal(await links.open(address), calendar());
  await links.refresh("one", address);
  assert.equal(await links.saved("one"), calendar());
  writeFileSync(file, "hello");
  await assert.rejects(links.open(address), /not a calendar/);
  writeFileSync(file, "BEGIN:VCALENDAR" + "x".repeat(10 * 1024 * 1024));
  await assert.rejects(links.open(address), /larger than 10 MB/);
  rmSync(file);
  await assert.rejects(links.open(address), /could not be opened/);
});

test("events keep their time zone, changes and name", () => {
  const { name, items } = readFeed(calendar(
    zone,
    event("UID:w", "RECURRENCE-ID;TZID=New York:20270112T090000", "DTSTART;TZID=New York:20270112T110000",
      "DTEND;TZID=New York:20270112T120000", "SUMMARY:Moved"),
    event("UID:w", "DTSTART;TZID=New York:20270105T090000", "DTEND;TZID=New York:20270105T100000",
      "RRULE:FREQ=WEEKLY;COUNT=3", "SUMMARY:Weekly"),
    event("UID:late", "DTSTART;TZID=New York:20270131T233000", "DTEND;TZID=New York:20270131T235900", "SUMMARY:Late"),
    event("UID:day", "DTSTART;VALUE=DATE:20270120", "SUMMARY:Holiday"),
    event("UID:off", "DTSTART:20270120T090000Z", "STATUS:CANCELLED", "SUMMARY:Off"),
  ), shared);
  assert.equal(name, "Team");
  assert.deepEqual(items.map((item) => item.title), ["Weekly", "Late", "Holiday"]);
  const january = calendarOccurrences(items, "2027-01-01", "2027-01-31");
  assert.deepEqual(january.map((item) => [item.title, item.date]), [
    ["Weekly", "2027-01-05T15:00"], ["Moved", "2027-01-12T17:00"],
    ["Weekly", "2027-01-19T15:00"], ["Holiday", "2027-01-20"],
  ]);
  assert.deepEqual(
    calendarOccurrences(items, "2027-02-01", "2027-02-28").map((item) => item.date), ["2027-02-01T05:30"],
  );
});

test("only events that stay complete can be copied", () => {
  const read = (...events) => copyEvents(readFeed(calendar(zone, ...events), shared).items);
  const plain = event("UID:one#1", "DTSTART;TZID=New York:20270105T090000", "SUMMARY:One");
  const [copy] = read(plain);
  assert.deepEqual([copy.id, copy.date], ["copy:one#1", "2027-01-05T15:00"]);
  assert.ok(!("resource" in copy) && !("readOnly" in copy) && !("collection" in copy));
  assert.equal(read(event("UID:b", "DTSTART:20270105T090000Z", "RRULE:FREQ=WEEKLY")).length, 1);
  assert.equal(read(event("UID:c", "DTSTART:20270105T090000Z", "RRULE:FREQ=WEEKLY;BYDAY=MO")).length, 0);
  assert.equal(read(plain, event("UID:d", "DTSTART:20270105T090000Z", "RRULE:FREQ=DAILY", "EXDATE:20270106T090000Z")).length, 0);
});

test("unreadable calendars are reported, and large ones stay quick", () => {
  assert.throws(() => readFeed("BEGIN:VCALENDAR\r\nnonsense", shared), /could not be read/);
  const many = Array.from({ length: 5000 }, (_, index) =>
    event(`UID:${index}`, `DTSTART:20${10 + (index % 15)}0105T090000Z`, `SUMMARY:${index}`));
  const { items } = readFeed(calendar(...many), shared);
  const started = performance.now();
  assert.equal(calendarOccurrences(items, "2027-01-01", "2027-01-31").length, 0);
  assert.ok(performance.now() - started < 500);
  assert.equal(items.length, 5000);
});

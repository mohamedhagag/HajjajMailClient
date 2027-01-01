import ICAL from "ical.js";
import type { Collection, Item } from "./data";
import { localDate } from "./organizer";

/** Links that open in the calendar instead of the browser. */
export function isCalendarLink(address: string) {
  if (/^webcals?:/i.test(address)) return true;
  if (!/^https?:/i.test(address)) return false;
  try {
    return /\.ics$/i.test(new URL(address).pathname);
  } catch {
    return false;
  }
}

/** Files opened with the app. Links in messages never lead to them. */
export const isCalendarFile = (address: string) => /^file:/i.test(address);

/** Reads a whole calendar file. Changed occurrences stay together with their series. */
export function readFeed(data: string, collection: Collection) {
  let parsed;
  try {
    parsed = ICAL.parse(data.trim());
  } catch {
    throw new Error("This calendar could not be read.");
  }
  // A file can hold several calendars, which are then parsed into a list.
  const calendars: ICAL.Component[] = (typeof parsed[0] === "string" ? [parsed] : parsed).map(
    (value: ConstructorParameters<typeof ICAL.Component>[0]) => new ICAL.Component(value),
  );
  const text = (name: string) =>
    calendars
      .map((calendar) => String(calendar.getFirstPropertyValue(name) ?? "").trim())
      .find(Boolean);
  const items: Item[] = [];
  for (const [index, calendar] of calendars.entries()) {
    const zones = new Map(
      calendar
        .getAllSubcomponents("vtimezone")
        .map((zone) => [String(zone.getFirstPropertyValue("tzid")), zone.toString()]),
    );
    const series = new Map<string, ICAL.Component[]>();
    for (const [position, event] of calendar.getAllSubcomponents("vevent").entries()) {
      const uid = String(event.getFirstPropertyValue("uid") || `${index}-${position}`);
      const group = series.get(uid) ?? [];
      if (event.hasProperty("recurrence-id")) group.push(event);
      else group.unshift(event);
      series.set(uid, group);
    }
    for (const [uid, events] of series) {
      try {
        const [main] = events;
        const event = new ICAL.Event(main);
        if (
          !main.hasProperty("dtstart") ||
          main.getFirstPropertyValue("status") === "CANCELLED"
        )
          continue;
        // A change without its series is an event of its own.
        if (main.hasProperty("recurrence-id")) main.removeAllProperties("recurrence-id");
        const source = events.map(String);
        const used = [...zones].filter(([name]) => source.some((value) => value.includes(name)));
        const id = `${collection.url}#${uid}`;
        items.push({
          id,
          kind: "calendar",
          title: event.summary || "Untitled",
          date: localDate(event.startDate),
          end: localDate(event.endDate),
          detail: event.description || "",
          location: event.location || "",
          repeat: main.getFirstPropertyValue("rrule")?.toString() || "",
          done: false,
          email: "",
          readOnly: true,
          collection,
          resource: {
            url: id,
            etag: "",
            data: [
              "BEGIN:VCALENDAR",
              "VERSION:2.0",
              ...used.map(([, zone]) => zone),
              ...source,
              "END:VCALENDAR",
              "",
            ].join("\r\n"),
          },
        });
      } catch {
        // One malformed event does not hide the others.
      }
    }
  }
  return { name: text("x-wr-calname") || text("name") || "", items };
}

const simpleSeries = /^(?:FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY))?$/;

/** Copies for this device, or nothing when a plain copy would lose part of a series. */
export function copyEvents(items: Item[]): Item[] {
  if (!items.length || items.length > 20) return [];
  const exact = items.every(
    (item) =>
      simpleSeries.test(item.repeat ?? "") &&
      !/^(?:EXDATE|EXRULE|RECURRENCE-ID)[;:]/im.test(item.resource?.data ?? "") &&
      !/^BEGIN:VEVENT[^]*^RDATE[;:]/im.test(item.resource?.data ?? ""),
  );
  if (!exact) return [];
  return items.map(({ resource, collection, readOnly, ...item }) => ({
    ...item,
    id: `copy:${item.id.slice((collection?.url.length ?? 0) + 1)}`,
  }));
}

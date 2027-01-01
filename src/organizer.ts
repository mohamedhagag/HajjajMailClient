import ICAL from "ical.js";
import { dayKey, type Collection, type Item, type RemoteItem } from "./data";

const unfold = (text: string) =>
  text
    .replace(/\r?\n[ \t]/g, "")
    .split(/\r?\n/)
    .filter(Boolean);
const decode = (text: string) =>
  text.replace(/\\([nN,;\\])/g, (_, char) =>
    char.toLowerCase() === "n" ? "\n" : char,
  );
const encode = (text: string) =>
  text
    .replaceAll("\\", "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,");
const component = {
  contacts: "VCARD",
  calendar: "VEVENT",
  tasks: "VTODO",
} as const;

function fromDate(value: string) {
  const match = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(value);
  if (!match) return "";
  const [, year, month, day, hours, minutes, seconds, utc] = match;
  if (!hours) return `${year}-${month}-${day}`;
  if (!utc) return `${year}-${month}-${day}T${hours}:${minutes}`;
  const date = new Date(
    Date.UTC(+year, +month - 1, +day, +hours, +minutes, +seconds),
  );
  return `${dayKey(date)}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function readItem(
  resource: RemoteItem,
  collection: Collection,
): Item | null {
  const lines = unfold(resource.data);
  const kind =
    collection.kind === "contacts"
      ? "contacts"
      : lines.includes("BEGIN:VEVENT")
        ? "calendar"
        : lines.includes("BEGIN:VTODO")
          ? "tasks"
          : null;
  if (!kind) return null;
  const start = lines.indexOf(`BEGIN:${component[kind]}`);
  const end = lines.indexOf(`END:${component[kind]}`, start + 1);
  const fields = new Map<string, string>();
  let depth = 0;
  for (const line of lines.slice(start + 1, end)) {
    if (line.startsWith("BEGIN:")) depth++;
    if (line.startsWith("END:")) depth--;
    if (depth !== 0) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key =
      line.slice(0, colon).split(";")[0].split(".").at(-1)?.toUpperCase() ?? "";
    if (!fields.has(key)) fields.set(key, decode(line.slice(colon + 1)));
  }
  return {
    id: resource.url,
    kind,
    resource,
    collection,
    title: fields.get(kind === "contacts" ? "FN" : "SUMMARY") || "Untitled",
    email: fields.get("EMAIL") || "",
    detail: fields.get(kind === "contacts" ? "NOTE" : "DESCRIPTION") || "",
    date: fromDate(fields.get(kind === "tasks" ? "DUE" : "DTSTART") || ""),
    end: fromDate(fields.get("DTEND") || ""),
    repeat: fields.get("RRULE") || "",
    done: fields.get("STATUS") === "COMPLETED",
    location: fields.get("LOCATION") || "",
  };
}

function dateField(key: string, value: string) {
  if (!value) return "";
  const compact = value.replace(/[-:]/g, "");
  if (!value.includes("T")) return `${key};VALUE=DATE:${compact}`;
  return `${key}:${new Date(value).toISOString().replace(/[-:]/g, "").split(".")[0]}Z`;
}

export function writeItem(item: Item) {
  const type = component[item.kind];
  const contact = item.kind === "contacts";
  const current =
    item.resource && item.collection
      ? readItem(item.resource, item.collection)
      : null;
  const changes = new Map<string, string>();
  const field = (
    key: string,
    value: string,
    previous?: string,
    output = value ? `${key}:${encode(value)}` : "",
  ) => {
    if (value !== previous) changes.set(key, output);
  };
  field(contact ? "FN" : "SUMMARY", item.title, current?.title);
  field(contact ? "NOTE" : "DESCRIPTION", item.detail, current?.detail);
  if (contact) {
    field("EMAIL", item.email, current?.email);
    if (!current) changes.set("N", `N:${encode(item.title)};;;;`);
  } else {
    const startKey = item.kind === "tasks" ? "DUE" : "DTSTART";
    field(startKey, item.date, current?.date, dateField(startKey, item.date));
    field("DTEND", item.end, current?.end, dateField("DTEND", item.end));
    field("LOCATION", item.location, current?.location);
    if (item.kind === "tasks" && item.done !== (current?.done ?? false))
      changes.set(
        "STATUS",
        `STATUS:${item.done ? "COMPLETED" : "NEEDS-ACTION"}`,
      );
    field(
      "RRULE",
      item.repeat || "",
      current?.repeat,
      item.repeat ? `RRULE:${item.repeat}` : "",
    );
    changes.set(
      "DTSTAMP",
      dateField("DTSTAMP", new Date().toISOString().slice(0, 19) + "Z"),
    );
  }
  const lines = item.resource
    ? unfold(item.resource.data)
    : contact
      ? ["BEGIN:VCARD", "VERSION:3.0", `UID:${item.id}`, "END:VCARD"]
      : [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//Hajjaj Mail//Organizer//EN",
          `BEGIN:${type}`,
          `UID:${item.id}`,
          `END:${type}`,
          "END:VCALENDAR",
        ];
  const start = lines.indexOf(`BEGIN:${type}`);
  const end = lines.indexOf(`END:${type}`, start + 1);
  let depth = 0;
  const retained = lines.slice(start + 1, end).filter((line) => {
    if (line.startsWith("BEGIN:")) depth++;
    else if (line.startsWith("END:")) {
      depth--;
      return true;
    }
    if (depth > 0) return true;
    return !changes.has(
      line.split(/[:;]/)[0].split(".").at(-1)?.toUpperCase() ?? "",
    );
  });
  return [
    ...lines.slice(0, start + 1),
    ...retained,
    ...Array.from(changes.values()).filter(Boolean),
    ...lines.slice(end),
    "",
  ].join("\r\n");
}

export function localDate(time: ICAL.Time) {
  if (time.isDate || time.zone === ICAL.Timezone.localTimezone)
    return time.toString().slice(0, time.isDate ? 10 : 16);
  const date = time.toJSDate();
  return `${dayKey(date)}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function calendarOccurrences(
  items: Item[],
  start: string,
  end: string,
): Item[] {
  const result: Item[] = [];
  // Two days cover any difference between the stored and the local time zone.
  const near = (day: string, offset: number) => {
    const date = new Date(`${day}T12:00`);
    date.setDate(date.getDate() + offset);
    return dayKey(date);
  };
  const [earliest, latest] = [near(start, -2), near(end, 2)];
  for (const item of items) {
    if (item.kind !== "calendar" || !item.date) continue;
    // Parsing is slow for large calendars, so skip single events far outside the range.
    if (
      !item.repeat &&
      (item.date.slice(0, 10) < earliest || item.date.slice(0, 10) > latest) &&
      !/^(?:RECURRENCE-ID|RDATE)[;:]/im.test(item.resource?.data ?? item.meeting?.original ?? "")
    )
      continue;
    if (item.resource || item.meeting?.original || item.repeat) {
      try {
        const calendar = new ICAL.Component(
          ICAL.parse(
            item.resource?.data ?? item.meeting?.original ?? writeItem(item),
          ),
        );
        const component = calendar
          .getAllSubcomponents("vevent")
          .find((event) => !event.hasProperty("recurrence-id"));
        if (!component) continue;
        const event = new ICAL.Event(component);
        if (event.isRecurring()) {
          const iterator = event.iterator();
          for (let count = 0; count < 20_000; count++) {
            const occurrence = iterator.next();
            if (!occurrence) break;
            const detail = event.getOccurrenceDetails(occurrence);
            const date = localDate(detail.startDate);
            if (
              localDate(occurrence).slice(0, 10) > end &&
              date.slice(0, 10) > end
            )
              break;
            if (
              date.slice(0, 10) >= start &&
              date.slice(0, 10) <= end &&
              detail.item.component.getFirstPropertyValue("status") !==
                "CANCELLED"
            ) {
              result.push({
                ...item,
                title: detail.item.summary || item.title,
                date,
                end: localDate(detail.endDate),
              });
            }
          }
          continue;
        }
        const date = localDate(event.startDate);
        if (date.slice(0, 10) >= start && date.slice(0, 10) <= end)
          result.push({ ...item, date, end: localDate(event.endDate) });
        continue;
      } catch {
        // A malformed calendar resource can still show its parsed start date.
      }
    }
    if (item.date.slice(0, 10) >= start && item.date.slice(0, 10) <= end)
      result.push(item);
  }
  return result.sort((a, b) => a.date.localeCompare(b.date));
}

import ICAL from "ical.js";
import type { Draft, Item } from "./data";
import { localDate, writeItem } from "./organizer";

export type ResponseStatus = "ACCEPTED" | "TENTATIVE" | "DECLINED";
export type Meeting = {
  uid: string;
  organizer: string;
  attendees: string[];
  sequence: number;
  stamp: number;
  accountId: string;
  response?: ResponseStatus;
  responseVersion?: number;
  hidden?: boolean;
  responses?: Record<string, ResponseStatus>;
  cancelled?: boolean;
  original?: string;
};

const addressPattern = /^[^\s@,;<>:]+@[^\s@,;<>:]+\.[^\s@,;<>:]+$/;
const responseStatuses = ["ACCEPTED", "TENTATIVE", "DECLINED"] as const;
const address = (value: unknown) => {
  const raw =
    typeof value === "string" && /^mailto:/i.test(value)
      ? value.slice(7).trim().toLowerCase()
      : "";
  return addressPattern.test(raw) ? raw : "";
};
export function guestAddresses(text: string): string[] {
  const addresses = text
    .split(/[,;\n]/)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (addresses.some((value) => !addressPattern.test(value)))
    throw new Error("Enter comma-separated guest email addresses.");
  return [...new Set(addresses)];
}

export function parseInvitation(data?: string) {
  if (!data) return null;
  try {
    const calendar = new ICAL.Component(ICAL.parse(data));
    const method = String(
      calendar.getFirstPropertyValue("method") || "",
    ).toUpperCase();
    if (method !== "REQUEST" && method !== "REPLY" && method !== "CANCEL")
      return null;
    const event = calendar
      .getAllSubcomponents("vevent")
      .find((item) => !item.hasProperty("recurrence-id"));
    if (!event) return null;
    const model = new ICAL.Event(event);
    const organizer = address(event.getFirstPropertyValue("organizer"));
    if (!model.uid || !organizer) return null;
    const attendees = event
      .getAllProperties("attendee")
      .map((property) => ({
        email: address(property.getFirstValue()),
        status: String(property.getParameter("partstat") || "").toUpperCase(),
      }))
      .filter((item) => item.email);
    const stamp = event.getFirstPropertyValue("dtstamp");
    const instant = stamp instanceof ICAL.Time ? stamp.toJSDate().getTime() : 0;
    return {
      calendar,
      event,
      method,
      organizer,
      attendees,
      uid: model.uid,
      sequence: Number(model.sequence) || 0,
      stamp: instant || 0,
      title: model.summary || "Calendar invitation",
      date: event.hasProperty("dtstart") ? localDate(model.startDate) : "",
      end: event.hasProperty("dtstart") ? localDate(model.endDate) : "",
      detail: model.description || "",
      location: model.location || "",
      repeat: event.getFirstPropertyValue("rrule")?.toString() || "",
      raw: data,
    };
  } catch {
    return null;
  }
}
export type Invitation = NonNullable<ReturnType<typeof parseInvitation>>;

export function invitationDraft(
  item: Item,
  meeting: Meeting,
  method: "REQUEST" | "CANCEL",
  recipients: string[],
): Draft {
  const calendar = new ICAL.Component(ICAL.parse(writeItem(item)));
  const event = calendar.getFirstSubcomponent("vevent")!;
  calendar.updatePropertyWithValue("method", method);
  event.updatePropertyWithValue("uid", meeting.uid);
  event.updatePropertyWithValue("organizer", `mailto:${meeting.organizer}`);
  event.updatePropertyWithValue("sequence", meeting.sequence);
  if (method === "CANCEL") event.updatePropertyWithValue("status", "CANCELLED");
  for (const email of recipients) {
    const property = event.addPropertyWithValue("attendee", `mailto:${email}`);
    if (method === "REQUEST") {
      property.setParameter("partstat", "NEEDS-ACTION");
      property.setParameter("rsvp", "TRUE");
    }
  }
  const label =
    method === "CANCEL"
      ? "Canceled"
      : meeting.sequence
        ? "Updated invitation"
        : "Invitation";
  return {
    to: recipients.join(", "),
    cc: "",
    bcc: "",
    files: [],
    subject: `${label}: ${item.title}`,
    body: `${label}: ${item.title}\n${item.date.replace("T", " ")}${item.location ? "\n" + item.location : ""}${item.detail ? "\n\n" + item.detail : ""}`,
    calendar: { method, data: calendar.toString() + "\r\n" },
  };
}

export function responseDraft(
  invite: Invitation,
  attendee: string,
  status: ResponseStatus,
): Draft {
  const calendar = new ICAL.Component("vcalendar");
  calendar.addPropertyWithValue("version", "2.0");
  calendar.addPropertyWithValue("prodid", "-//Hajjaj Mail//Calendar//EN");
  calendar.addPropertyWithValue("method", "REPLY");
  const event = new ICAL.Component("vevent");
  calendar.addSubcomponent(event);
  for (const zone of invite.calendar.getAllSubcomponents("vtimezone")) {
    calendar.addSubcomponent(
      new ICAL.Component(structuredClone(zone.toJSON())),
    );
  }
  for (const name of ["uid", "organizer", "summary", "dtstart"]) {
    const property = invite.event.getFirstProperty(name);
    if (property)
      event.addProperty(new ICAL.Property(structuredClone(property.toJSON())));
  }
  event.addPropertyWithValue("sequence", invite.sequence);
  event.addPropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
  const invited = event.addPropertyWithValue("attendee", `mailto:${attendee}`);
  invited.setParameter("partstat", status);
  const label = {
    ACCEPTED: "Accepted",
    TENTATIVE: "Tentative",
    DECLINED: "Declined",
  }[status];
  return {
    to: invite.organizer,
    cc: "",
    bcc: "",
    files: [],
    subject: `${label}: ${invite.title}`,
    body: `${attendee}: ${label}.`,
    calendar: { method: "REPLY", data: calendar.toString() + "\r\n" },
  };
}

export function attendeeResponse(
  invite: Invitation,
  sender: string,
): ResponseStatus | undefined {
  const status = invite.attendees.find(
    (attendee) => attendee.email === sender,
  )?.status;
  return responseStatuses.find((value) => value === status);
}

export async function invitationQueueId(...fields: (string | number)[]) {
  const input = new TextEncoder().encode(JSON.stringify(fields));
  const hash = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(hash), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

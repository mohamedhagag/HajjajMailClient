import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  dayKey,
  describeError,
  desktop,
  persist,
  stored,
  type Account,
  type Collection,
  type GoogleService,
  type HiddenResources,
  type Item,
} from "./data";

type CalendarDate = { date?: string; dateTime?: string };
type CalendarEvent = {
  id: string;
  etag?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: CalendarDate;
  end?: CalendarDate;
  recurrence?: string[];
  recurringEventId?: string;
  locked?: boolean;
  organizer?: { self?: boolean };
  attendees?: { self?: boolean; responseStatus?: string }[];
};
type Task = {
  id: string;
  etag?: string;
  title?: string;
  notes?: string;
  due?: string;
  status?: string;
};
type Contact = {
  resourceName: string;
  names?: { displayName?: string }[];
  emailAddresses?: { value?: string; metadata?: { primary?: boolean } }[];
  addresses?: { formattedValue?: string; streetAddress?: string }[];
};
type Snapshot = { collections: Collection[]; items: Item[] };
const services = ["calendar", "contacts", "tasks"] as const;
const serviceNames = {
  calendar: "Google Calendar",
  contacts: "Google Contacts",
  tasks: "Google Tasks",
};
export const collectionKey = (collection: Collection) =>
  JSON.stringify([collection.accountId, collection.url]);
const snapshotKey = (account: string, service: GoogleService) =>
  JSON.stringify([account, service]);
const itemKey = (collection: Collection, id: string) =>
  JSON.stringify([collection.accountId, collection.url, id]);

function collectionFor(
  account: string,
  kind: GoogleService,
  id: string,
  name: string,
  readOnly = false,
): Collection {
  return {
    accountId: account,
    kind,
    googleId: id,
    name,
    readOnly,
    components: null,
    url: `google:${kind}:${encodeURIComponent(id)}`,
  };
}

function wallTime(value?: CalendarDate) {
  if (value?.date) return value.date;
  if (!value?.dateTime) return "";
  const date = new Date(value.dateTime);
  if (Number.isNaN(date.getTime())) return "";
  const two = (number: number) => String(number).padStart(2, "0");
  return `${dayKey(date)}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

function eventItem(collection: Collection, event: CalendarEvent): Item {
  const declined = event.attendees?.some(
    (attendee) => attendee.self && attendee.responseStatus === "declined",
  );
  return {
    id: itemKey(collection, event.id),
    kind: "calendar",
    collection,
    googleItem: {
      id: event.id,
      etag: event.etag,
      recurring: !!event.recurringEventId,
    },
    readOnly:
      collection.readOnly || !!event.locked || event.organizer?.self === false,
    date: wallTime(event.start),
    end: wallTime(event.end),
    title: event.summary || "(Untitled event)",
    detail: event.description || "",
    location: event.location || "",
    repeat: event.recurrence
      ?.find((line) => line.startsWith("RRULE:"))
      ?.slice(6),
    done: false,
    email: "",
    hidden: declined,
  };
}

function taskItem(collection: Collection, task: Task): Item {
  return {
    id: itemKey(collection, task.id),
    kind: "tasks",
    collection,
    googleItem: { id: task.id, etag: task.etag },
    title: task.title || "(Untitled task)",
    detail: task.notes || "",
    date: task.due?.slice(0, 10) || "",
    done: task.status === "completed",
    end: "",
    location: "",
    email: "",
  };
}

function contactItem(collection: Collection, contact: Contact): Item {
  const email =
    contact.emailAddresses?.find((address) => address.metadata?.primary)
      ?.value ||
    contact.emailAddresses?.[0]?.value ||
    "";
  const detail =
    contact.addresses
      ?.map((address) => address.formattedValue || address.streetAddress)
      .filter(Boolean)
      .join("\n") || "";
  return {
    id: itemKey(collection, contact.resourceName),
    kind: "contacts",
    collection,
    googleItem: { id: contact.resourceName },
    readOnly: true,
    title: contact.names?.[0]?.displayName || email || "(Unnamed contact)",
    detail,
    email,
    date: "",
    end: "",
    done: false,
    location: "",
  };
}

export function googleCalendarRange(month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  first.setDate(1 - first.getDay());
  const end = new Date(first);
  end.setDate(end.getDate() + 42);
  return { start: first.toISOString(), end: end.toISOString() };
}

function eventDate(value: string) {
  if (!value.includes("T")) return { date: value };
  return {
    dateTime: new Date(value).toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

function eventData(item: Item, original?: Item) {
  const data: Record<string, unknown> = {};
  if (!original || original.title !== item.title)
    data.summary = item.title.trim();
  if (!original || original.detail !== item.detail)
    data.description = item.detail;
  if (!original || original.location !== item.location)
    data.location = item.location;
  if (!original || original.date !== item.date || original.end !== item.end) {
    if (!item.date) throw new Error("Enter a start date for this event.");
    const start = new Date(item.date);
    let endValue = item.end;
    if (!endValue) {
      if (item.date.includes("T")) {
        endValue = new Date(start.getTime() + 3600000).toISOString();
      } else {
        endValue = new Date(Date.parse(item.date) + 86400000)
          .toISOString()
          .slice(0, 10);
      }
    }
    if (
      item.date.includes("T") !== endValue.includes("T") ||
      new Date(endValue) <= start
    ) {
      throw new Error(
        "The event must end after it starts and use matching date types.",
      );
    }
    data.start = eventDate(item.date);
    data.end = eventDate(endValue);
  }
  if (
    !item.googleItem?.recurring &&
    (item.repeat !== original?.repeat || (!original && item.repeat))
  ) {
    data.recurrence = item.repeat ? [`RRULE:${item.repeat}`] : [];
  }
  return data;
}

function taskData(item: Item, original?: Item) {
  return {
    ...(item.title !== original?.title ? { title: item.title.trim() } : {}),
    ...(item.detail !== original?.detail ? { notes: item.detail } : {}),
    ...(item.date !== original?.date
      ? { due: item.date ? `${item.date.slice(0, 10)}T00:00:00.000Z` : null }
      : {}),
    ...(item.done !== original?.done
      ? { status: item.done ? "completed" : "needsAction" }
      : {}),
  };
}

async function discover(
  account: Account,
  service: GoogleService,
  ignored: string[],
  range: { start: string; end: string },
): Promise<Snapshot> {
  const bridge = desktop;
  if (!bridge) return { collections: [], items: [] };
  if (service === "contacts") {
    const collection = collectionFor(
      account.id,
      service,
      "my-contacts",
      "Google Contacts",
      true,
    );
    if (ignored.includes(collectionKey(collection))) {
      return { collections: [collection], items: [] };
    }
    const people = await bridge.googleOrganizer<Contact[]>(
      service,
      "list",
      account.id,
    );
    return {
      collections: [collection],
      items: people.map((person) => contactItem(collection, person)),
    };
  }
  const sources = await bridge.googleOrganizer<
    { id: string; name?: string; title?: string; writable?: boolean }[]
  >(service, "list", account.id);
  const collections = sources.map((source) =>
    collectionFor(
      account.id,
      service,
      source.id,
      source.name || source.title || source.id,
      source.writable === false,
    ),
  );
  const enabled = collections.filter(
    (collection) => !ignored.includes(collectionKey(collection)),
  );
  const items: Item[] = [];
  for (let start = 0; start < enabled.length; start += 5) {
    const fetched = await Promise.all(
      enabled.slice(start, start + 5).map(async (collection) => {
        const data = {
          collectionId: collection.googleId,
          ...(service === "calendar" ? range : {}),
        };
        return service === "calendar"
          ? (
              await bridge.googleOrganizer<CalendarEvent[]>(
                service,
                "items",
                account.id,
                data,
              )
            ).map((event) => eventItem(collection, event))
          : (
              await bridge.googleOrganizer<Task[]>(
                service,
                "items",
                account.id,
                data,
              )
            ).map((task) => taskItem(collection, task));
      }),
    );
    items.push(...fetched.flat());
  }
  return { collections, items };
}

export function useGoogleOrganizer(
  accounts: Account[],
  month: Date,
  hidden: HiddenResources,
) {
  const [snapshots, setSnapshots] = useState(() =>
    stored<Record<string, Snapshot>>("googleOrganizer", {}),
  );
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(0);
  const revisions = useRef(new Map<string, number>());
  const enabled = useMemo(
    () =>
      accounts.flatMap((account) =>
        services
          .filter((service) => account.googleServices?.[service])
          .map((service) => ({
            account,
            service,
            key: snapshotKey(account.id, service),
          })),
      ),
    [accounts],
  );
  const range = useMemo(() => googleCalendarRange(month), [month]);
  const refresh = useCallback(
    async (
      only: GoogleService | undefined,
      range: { start: string; end: string },
      hidden: HiddenResources,
    ) => {
      const jobs = enabled.filter((job) => !only || job.service === only);
      if (!jobs.length) return;
      setLoading((count) => count + jobs.length);
      await Promise.all(
        jobs.map(async ({ account, service, key }) => {
          const revision = (revisions.current.get(key) || 0) + 1;
          revisions.current.set(key, revision);
          try {
            const result = await discover(
              account,
              service,
              hidden[service],
              range,
            );
            if (revisions.current.get(key) !== revision) return;
            setSnapshots((current) => ({ ...current, [key]: result }));
            setIssues((current) => {
              if (!(key in current)) return current;
              const next = { ...current };
              delete next[key];
              return next;
            });
          } catch (reason) {
            if (revisions.current.get(key) === revision) {
              setIssues((current) => ({
                ...current,
                [key]: `${serviceNames[service]}: ${describeError(reason)}`,
              }));
            }
          } finally {
            setLoading((count) => count - 1);
          }
        }),
      );
    },
    [enabled],
  );
  const sync = useCallback(
    (service?: GoogleService) => refresh(service, range, hidden),
    [refresh, range, hidden],
  );

  const { calendar, contacts, tasks } = hidden;
  useEffect(() => {
    void refresh("calendar", range, { calendar, contacts: [], tasks: [] });
  }, [refresh, range, calendar]);
  useEffect(() => {
    void refresh(
      "contacts",
      { start: "", end: "" },
      { calendar: [], contacts, tasks: [] },
    );
  }, [refresh, contacts]);
  useEffect(() => {
    void refresh(
      "tasks",
      { start: "", end: "" },
      { calendar: [], contacts: [], tasks },
    );
  }, [refresh, tasks]);
  useEffect(() => {
    const timer = window.setInterval(() => void sync(), 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [sync]);
  useEffect(() => {
    try {
      persist("googleOrganizer", snapshots);
    } catch {
      /* The current session can still display synced items. */
    }
  }, [snapshots]);

  async function save(item: Item) {
    const collection = item.collection;
    if (
      !desktop ||
      !collection?.googleId ||
      collection.readOnly ||
      item.readOnly ||
      item.kind === "contacts"
    ) {
      throw new Error("This Google item is read-only.");
    }
    const key = snapshotKey(collection.accountId, item.kind);
    const original = snapshots[key]?.items.find(
      (existing) => existing.id === item.id,
    );
    const data =
      item.kind === "calendar"
        ? eventData(item, original)
        : taskData(item, original);
    if (!Object.keys(data).length) return;
    revisions.current.set(key, (revisions.current.get(key) || 0) + 1);
    const result = await desktop.googleOrganizer<CalendarEvent | Task>(
      item.kind,
      "write",
      collection.accountId,
      {
        collectionId: collection.googleId,
        ...item.googleItem,
        data,
      },
    );
    revisions.current.set(key, (revisions.current.get(key) || 0) + 1);
    const changed =
      item.kind === "calendar"
        ? eventItem(collection, result as CalendarEvent)
        : taskItem(collection, result as Task);
    setSnapshots((current) => ({
      ...current,
      [key]: {
        collections: current[key]?.collections ?? [collection],
        items: [
          ...(current[key]?.items || []).filter(
            (existing) => existing.id !== item.id && existing.id !== changed.id,
          ),
          changed,
        ],
      },
    }));
    if (item.kind === "calendar" && (item.repeat || original?.repeat))
      void sync("calendar");
  }

  async function remove(item: Item) {
    const collection = item.collection;
    if (
      !desktop ||
      !collection?.googleId ||
      !item.googleItem ||
      collection.readOnly ||
      item.readOnly ||
      item.kind === "contacts"
    ) {
      throw new Error("This Google item is read-only.");
    }
    const key = snapshotKey(collection.accountId, item.kind);
    revisions.current.set(key, (revisions.current.get(key) || 0) + 1);
    await desktop.googleOrganizer(item.kind, "delete", collection.accountId, {
      collectionId: collection.googleId,
      ...item.googleItem,
    });
    revisions.current.set(key, (revisions.current.get(key) || 0) + 1);
    setSnapshots((current) =>
      current[key]
        ? {
            ...current,
            [key]: {
              ...current[key],
              items: current[key].items.filter(
                (existing) => existing.id !== item.id,
              ),
            },
          }
        : current,
    );
  }

  const items = useMemo(
    () => enabled.flatMap(({ key }) => snapshots[key]?.items || []),
    [enabled, snapshots],
  );
  const collections = useMemo(
    () => enabled.flatMap(({ key }) => snapshots[key]?.collections || []),
    [enabled, snapshots],
  );
  return {
    syncing: loading > 0,
    sync,
    save,
    remove,
    items,
    collections,
    issue: (service: GoogleService) =>
      enabled
        .filter((job) => job.service === service)
        .map((job) => issues[job.key])
        .find(Boolean),
  };
}

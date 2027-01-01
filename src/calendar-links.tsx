import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { CalendarPlus, ExternalLink } from "lucide-react";
import { copyEvents, isCalendarFile, readFeed } from "./calendar-feed";
import { Modal } from "./components";
import { describeError, desktop, persist, stored, type Collection, type Item } from "./data";

type CalendarLink = { id: string; name: string; url: string };
const refreshInterval = 60 * 60_000;

const collectionFor = (link: CalendarLink): Collection => ({
  name: link.name,
  url: link.url,
  kind: "calendar",
  components: ["VEVENT"],
  readOnly: true,
  accountId: "",
  linkId: link.id,
});

const fileName = (address: string) => {
  const name = new URL(address).pathname.split("/").pop() ?? "";
  try {
    return decodeURIComponent(name).replace(/\.[^.]+$/, "");
  } catch {
    return name;
  }
};

/** Read-only calendars that follow a link, or hold a copy of a file. Their files are kept by the desktop app. */
export function useCalendarLinks() {
  const [links, setLinks] = useState(() => stored<CalendarLink[]>("calendarLinks", []));
  const [items, setItems] = useState<Record<string, Item[]>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(0);
  const current = useRef(links);
  const update = (next: CalendarLink[]) => {
    current.current = next;
    setLinks(next);
    persist("calendarLinks", next);
  };
  const show = (link: CalendarLink, data: string) => {
    if (!current.current.some((item) => item.id === link.id)) return;
    const { items } = readFeed(data, collectionFor(link));
    setItems((all) => ({ ...all, [link.id]: items }));
  };
  // A calendar added from a file keeps the copy that was made then.
  async function refresh(targets = current.current.filter((link) => !isCalendarFile(link.url))) {
    const bridge = desktop;
    if (!bridge || !targets.length) return;
    setLoading((count) => count + 1);
    await Promise.all(
      targets.map(async (link) => {
        let problem = "";
        try {
          show(link, await bridge.refreshCalendarLink(link.id, link.url));
        } catch (reason) {
          problem = describeError(reason);
        }
        setFailed((all) => ({ ...all, [link.id]: problem }));
      }),
    );
    setLoading((count) => count - 1);
  }
  const start = useEffectEvent(async () => {
    const bridge = desktop;
    if (!bridge) return;
    await Promise.all(
      current.current.map(async (link) => {
        const data = await bridge.savedCalendarLink(link.id);
        if (data) show(link, data);
      }),
    ).catch(() => {});
    await refresh();
  });
  const refreshAll = useEffectEvent(() => void refresh());
  useEffect(() => {
    void start();
    const timer = setInterval(refreshAll, refreshInterval);
    return () => clearInterval(timer);
  }, []);
  const collections = useMemo(() => links.map(collectionFor), [links]);
  const allItems = useMemo(
    () => links.flatMap((link) => items[link.id] ?? []),
    [links, items],
  );
  const broken = links.find((link) => failed[link.id]);
  return {
    collections,
    items: allItems,
    syncing: loading > 0,
    issue: broken ? `${broken.name}: ${failed[broken.id]}` : "",
    refresh: () => refresh(),
    has: (url: string) => links.some((link) => link.url === url),
    async subscribe(name: string, url: string) {
      const id = crypto.randomUUID();
      if (isCalendarFile(url)) {
        if (!desktop) return;
        const data = await desktop.refreshCalendarLink(id, url);
        // Another file can take the same name later, so the calendar gets its own address.
        const link = { id, name, url: `file:${id}` };
        update([...current.current, link]);
        show(link, data);
        return;
      }
      const link = { id, name, url };
      update([...current.current, link]);
      await refresh([link]);
    },
    async remove(id: string) {
      update(current.current.filter((link) => link.id !== id));
      await desktop?.removeCalendarLink(id);
    },
  };
}

const preview: Collection = {
  name: "", url: "", kind: "calendar", components: ["VEVENT"], readOnly: true, accountId: "",
};
const when = (item: Item) =>
  new Date(item.date.includes("T") ? item.date : `${item.date}T12:00`).toLocaleString(undefined, {
    dateStyle: "medium",
    ...(item.date.includes("T") && { timeStyle: "short" }),
  });

export function CalendarLinkDialog({ address, close, has, subscribe, copy }: {
  address: string;
  close: () => void;
  has: (url: string) => boolean;
  subscribe: (name: string, url: string) => Promise<void>;
  copy: (items: Item[]) => void;
}) {
  const [url, setUrl] = useState(address);
  const [name, setName] = useState("");
  const [items, setItems] = useState<Item[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const copies = useMemo(() => copyEvents(items ?? []), [items]);
  const link = url.trim();
  const file = isCalendarFile(address);
  const subscribed = has(link);
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  }
  const open = async () => {
    if (!desktop) throw new Error("Open the desktop app to use calendar links.");
    const feed = readFeed(await desktop.openCalendarLink(link), preview);
    setName(feed.name || (file ? fileName(link) : new URL(link).host));
    setItems(feed.items);
  };
  const openFile = useEffectEvent(() => {
    if (file) void perform(open);
  });
  useEffect(() => openFile(), []);
  const add = async () => {
    await subscribe(name.trim() || (file ? fileName(link) : new URL(link).host), link);
    close();
  };
  const copyAll = () => {
    copy(copies);
    close();
  };
  const copyFirst = file && copies.length > 0;
  return (
    <Modal title={items || file ? "Calendar" : "Open calendar link"} onClose={close}>
      <form
        className="fields calendar-link"
        onSubmit={(event) => {
          event.preventDefault();
          if (items && copyFirst) copyAll();
          else void perform(items ? add : open);
        }}
      >
        {items ? (
          <>
            <label>
              Name
              <input autoFocus required value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <div className="calendar-link-events">
              <p className="subtle">
                {items.length === 1 ? "1 event" : `${items.length} events`}
              </p>
              <ul>
                {items.slice(0, 5).map((item) => (
                  <li key={item.id} dir="auto">
                    <strong>{item.title}</strong>
                    <small>{when(item)}</small>
                  </li>
                ))}
              </ul>
              {items.length > 5 && <p className="subtle">and {items.length - 5} more</p>}
            </div>
            <p className="settings-description">
              {file
                ? copies.length > 0
                  ? "Add to this device to edit, or keep the file as a separate read-only calendar."
                  : items.length > 0
                    ? "The file is added as a separate read-only calendar."
                    : "This file has no events to add."
                : subscribed
                ? "You already subscribe to this calendar."
                : "A subscription is read-only and updates every hour."}
              {!file && copies.length > 0 &&
                " A copy stays on this device. You can edit it, and it does not update."}
            </p>
          </>
        ) : file ? (
          !error && <p className="subtle">Opening {fileName(link)}…</p>
        ) : (
          <>
            <label>
              Calendar address
              <input
                autoFocus
                required
                dir="ltr"
                placeholder="webcal:// or https://"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </label>
            <p className="settings-description">
              Hajjaj Mail contacts this address when you choose Open.
            </p>
          </>
        )}
        {error && <p role="alert" className="error">{error}</p>}
        <div className="confirm-actions">
          {!items && /^https?:/i.test(address) && link === address && (
            <button
              type="button"
              className="quiet push"
              onClick={() => void perform(async () => {
                await desktop?.openMailLink(link);
                close();
              })}
            >
              <ExternalLink size={15} aria-hidden="true" />
              Open in browser
            </button>
          )}
          <button type="button" className="quiet" onClick={close}>Cancel</button>
          {copies.length > 0 && (
            <button
              type="button"
              className="quiet"
              disabled={busy}
              onClick={() => file ? void perform(add) : copyAll()}
            >
              {file ? "Add as calendar" : copies.length === 1 ? "Copy event" : "Copy events"}
            </button>
          )}
          {(items || !file) && (
            <button
              className="primary"
              disabled={busy || (!!items && (subscribed || (file && !items.length)))}
            >
              {items ? <CalendarPlus size={16} aria-hidden="true" /> : null}
              {busy
                ? "Opening…"
                : !items
                  ? "Open"
                  : !file
                    ? "Subscribe"
                    : !copyFirst
                      ? "Add calendar"
                      : copies.length === 1 ? "Add event" : "Add events"}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

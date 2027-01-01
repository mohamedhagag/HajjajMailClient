import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { collectionKey } from "./google-organizer";
import {
  EntityColorPicker,
  entityStyle,
  localCalendarKey,
  type EntityColors,
} from "./entity-colors";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  CirclePlus,
  ClipboardCheck,
  ContactRound,
  File,
  Inbox,
  Keyboard,
  Link,
  Mail,
  Paperclip,
  PencilLine,
  Plus,
  RefreshCw,
  Send,
  Settings,
  Star,
  OctagonAlert,
  Trash2,
  X,
} from "lucide-react";
import {
  dayKey,
  describeError,
  desktop,
  type Account,
  type Collection,
  type Draft,
  type Item,
} from "./data";
import { composerFontSize } from "./composer-font-size";
import { draftSignature, SignaturePreview } from "./signature";
import { calendarOccurrences } from "./organizer";
const RichComposer = lazy(() =>
  import("./rich-composer").then((module) => ({
    default: module.RichComposer,
  })),
);
import mark from "../assets/mark.svg";

export { mark };
export const primary = [
  { id: "mail", label: "Mail", icon: Mail },
  { id: "calendar", label: "Calendar", icon: CalendarDays },
  { id: "contacts", label: "Contacts", icon: ContactRound },
  { id: "tasks", label: "Tasks", icon: ClipboardCheck },
] as const;
export type View = (typeof primary)[number]["id"];
export type Theme = "light" | "dark" | "system";
export type Look = "hajjaj" | "thunderbird";
export const folderIcons = {
  INBOX: Inbox,
  Starred: Star,
  Sent: Send,
  Drafts: PencilLine,
  Outbox: Send,
  Archive,
  Spam: OctagonAlert,
  Trash: Trash2,
};
export const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
export const shortcuts = [
  [`${mod} K`, "Search"],
  [`${mod} N`, "New message or item"],
  [`${mod} Enter`, "Send message"],
  [`${mod} 1–4`, "Switch workspace"],
  [`${mod} ,`, "Settings"],
  [`${mod} Shift R`, "Sync"],
  ["↑ / ↓ or J / K", "Previous or next message"],
  ["Enter", "Open selected message"],
  ["R / A / F", "Reply / reply all / forward"],
  ["S", "Toggle star"],
  ["U", "Toggle unread"],
  ["E", "Archive message"],
  ["Delete", "Move to trash, or delete permanently in Trash and Spam"],
  ["!", "Mark as spam or not spam"],
  ["V", "Move to a folder"],
  ["X", "Select message"],
  [`${mod} A`, "Select all messages"],
  [`${mod} click / Shift click`, "Select several messages"],
  ["Esc", "Close dialog or return to inbox"],
  [`${mod} W`, "Close window to tray"],
  [`${mod} Q`, "Quit app"],
  ["?", "Keyboard shortcuts"],
];

export function Tool({
  label,
  onClick,
  children,
  disabled = false,
  active = false,
  shortcut,
  text,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  active?: boolean;
  shortcut?: string;
  text?: string;
}) {
  return (
    <button
      className={`tool ${active ? "on" : ""}`}
      type="button"
      title={label}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
      {text && <span className="tool-text">{text}</span>}
    </button>
  );
}

export function Modal({
  title,
  onClose,
  children,
  wide = false,
  className,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={["modal", wide && "wide", className].filter(Boolean).join(" ")}
      aria-label={title}
      onKeyDownCapture={(event) => {
        if (
          event.key !== "Escape" ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <Tool label="Close" onClick={onClose}>
          <X size={19} />
        </Tool>
      </header>
      {children}
    </dialog>
  );
}

export function Avatar({ name, size = 38 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="avatar"
      style={{ width: size, height: size }}
    >
      {name
        .trim()
        .split(/[\s@.]+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase())
        .join("") || "?"}
    </span>
  );
}

export function Empty({
  title,
  detail,
  children,
}: {
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Inbox size={25} />
      </span>
      <h3>{title}</h3>
      <p>{detail}</p>
      {children}
    </div>
  );
}
export function Help({ close }: { close: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={close}>
      <div className="shortcut-list">
        {shortcuts.map(([key, label]) => (
          <div key={key}>
            <span>{label}</span>
            <kbd>{key}</kbd>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export function Composer({
  draft,
  setDraft,
  close,
  send,
  sendError,
  busy,
  accounts,
  contacts,
  discard,
  save,
  detached = false,
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  close: () => void;
  send: () => void;
  sendError: string;
  busy: boolean;
  accounts: Account[];
  contacts: Item[];
  discard: () => void;
  save: () => void;
  detached?: boolean;
}) {
  const files = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(Boolean(draft.cc || draft.bcc));
  const signature = useMemo(
    () => draftSignature(draft, accounts),
    [draft.accountId, draft.omitSignature, accounts],
  );
  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    let size = draft.files.reduce(
      (sum, file) => sum + file.data.length * 0.75,
      0,
    );
    const next = [...draft.files];
    setError("");
    for (const file of Array.from(list)) {
      size += file.size;
      if (size > 15 * 1024 * 1024) {
        setError("Attachments must total 15 MiB or less.");
        break;
      }
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      next.push({ name: file.name, type: file.type, data });
    }
    setDraft({ ...draft, files: next });
    if (files.current) files.current.value = "";
  }
  const attach = (list: FileList | null) =>
    void addFiles(list).catch(() => setError("Could not read the attachment."));
  const form = (
    <form
      className="composer"
      onDragOverCapture={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDropCapture={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        attach(event.dataTransfer.files);
      }}
      onPasteCapture={(event) => {
        // Copied rich text can include a picture of itself, so only take pure files.
        const { files: pasted, types } = event.clipboardData;
        if (!pasted.length || types.includes("text/html") || types.includes("text/plain")) return;
        event.preventDefault();
        event.stopPropagation();
        attach(pasted);
      }}
      onKeyDownCapture={(event) => {
        if (
          event.key !== "Enter" ||
          !(event.ctrlKey || event.metaKey) ||
          event.altKey ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          event.defaultPrevented
        )
          return;
        // Handle the send shortcut before the rich editor can insert a hard break.
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !busy) send();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div className="compose-fields">
        {accounts.length > 0 && (
          <label>
            From
            <select
              value={draft.accountId || accounts[0].id}
              onChange={(e) =>
                setDraft({ ...draft, accountId: e.target.value })
              }
            >
              {accounts.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.email}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          To
          <input
            aria-label="To"
            autoFocus
            required
            value={draft.to}
            list="recipient-list"
            onChange={(e) => setDraft({ ...draft, to: e.target.value })}
          />
          <button
            type="button"
            className="quiet"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Hide Cc/Bcc" : "Cc/Bcc"}
          </button>
        </label>
        <datalist id="recipient-list">
          {contacts
            .filter((c) => c.email)
            .map((c) => (
              <option key={c.id} value={c.email}>
                {c.title}
              </option>
            ))}
        </datalist>
        {expanded && (
          <>
            <label>
              Cc
              <input
                value={draft.cc}
                onChange={(e) => setDraft({ ...draft, cc: e.target.value })}
              />
            </label>
            <label>
              Bcc
              <input
                value={draft.bcc}
                onChange={(e) => setDraft({ ...draft, bcc: e.target.value })}
              />
            </label>
          </>
        )}
        <label>
          Subject
          <input
            value={draft.subject}
            onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
          />
        </label>
      </div>
      <Suspense fallback={<p className="subtle">Opening composer…</p>}>
        <RichComposer
          draft={draft}
          onChange={(body, html) => setDraft({ ...draft, body, html })}
          onFontSizeChange={(fontSize) => setDraft({ ...draft, fontSize })}
        />
      </Suspense>
      {(signature.html || signature.text) && (
        <div
          className="composer-signature"
          role="group"
          aria-label="Account signature"
          dir="auto"
          style={{ fontSize: composerFontSize(draft.fontSize) }}
        >
          <SignaturePreview signature={signature} />
        </div>
      )}
      {draft.files.length > 0 && (
        <div className="file-list">
          {draft.files.map((file, index) => (
            <div key={index}>
              <File size={15} />
              {file.name}
              <Tool
                label={`Remove ${file.name}`}
                onClick={() =>
                  setDraft({
                    ...draft,
                    files: draft.files.filter((_, i) => i !== index),
                  })
                }
              >
                <X size={15} />
              </Tool>
            </div>
          ))}
        </div>
      )}
      {(error || sendError) && (
        <p className="error" role="alert">
          {error || sendError}
        </p>
      )}
      <footer>
        <button
          className="primary"
          type="submit"
          title={`Send (${mod}+Enter)`}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          disabled={busy}
        >
          <Send size={17} />
          {busy ? "Queueing…" : "Send"}
        </button>
        <Tool label="Attach files" onClick={() => files.current?.click()}>
          <Paperclip size={18} />
        </Tool>
        <input
          type="file"
          ref={files}
          multiple
          hidden
          onChange={(e) => {
            attach(e.target.files);
          }}
        />
        <button className="quiet" type="button" onClick={save}>
          Save draft
        </button>
        <Tool label="Discard draft" onClick={discard}>
          <Trash2 size={17} />
        </Tool>
      </footer>
    </form>
  );
  return detached ? (
    form
  ) : (
    <Modal title="New message" onClose={close} wide>
      {form}
    </Modal>
  );
}

export function ItemEditor({
  item,
  close,
  save,
  remove,
  collections,
  accounts,
}: {
  item: Item;
  close: () => void;
  save: (item: Item) => Promise<void>;
  remove: (item: Item) => Promise<void>;
  collections: Collection[];
  accounts: Account[];
}) {
  const [value, setValue] = useState(item);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const choices = collections.filter((collection) => {
    if (collection.readOnly) return false;
    if (collection.googleId || value.kind === "contacts")
      return collection.kind === value.kind;
    return (
      collection.kind === "calendar" &&
      (!collection.components ||
        collection.components.includes(
          value.kind === "calendar" ? "VEVENT" : "VTODO",
        ))
    );
  });
  const accountName = (id: string) => {
    const account = accounts.find((entry) => entry.id === id);
    return account ? account.name || account.email : "";
  };
  const source = item.collection;
  const field = (
    key: keyof Pick<
      Item,
      "title" | "date" | "end" | "detail" | "location" | "email"
    >,
  ) => ({
    value: value[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setValue({ ...value, [key]: e.target.value }),
  });
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
      close();
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        item.title
          ? item.readOnly
            ? "View item"
            : "Edit item"
          : item.kind === "contacts"
            ? "New contact"
            : item.kind === "calendar"
              ? "New event"
              : "New task"
      }
      onClose={close}
    >
      <form
        className="item-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void perform(() => save(value));
        }}
      >
        <fieldset className="fields item-fields" disabled={item.readOnly}>
          {source && (item.resource || item.googleItem) && (
            <p className="item-source">
              {item.kind === "contacts"
                ? "Address book"
                : item.kind === "tasks"
                  ? "Task list"
                  : "Calendar"}
              <strong>
                {[accountName(source.accountId), source.name].filter(Boolean).join(" › ")}
              </strong>
            </p>
          )}
          <label>
            {value.kind === "contacts" ? "Name" : "Title"}
            <input autoFocus required {...field("title")} />
          </label>
          {value.kind === "contacts" && (
            <label>
              Email address
              <input type="email" {...field("email")} />
            </label>
          )}
          {value.kind === "calendar" && (
            <>
              <div className="fields two">
                <label>
                  Starts
                  <input
                    type={
                      value.date.includes("T") || !value.date
                        ? "datetime-local"
                        : "date"
                    }
                    required
                    {...field("date")}
                  />
                </label>
                <label>
                  Ends
                  <input
                    min={value.date}
                    type={
                      value.date && !value.date.includes("T")
                        ? "date"
                        : "datetime-local"
                    }
                    {...field("end")}
                  />
                </label>
              </div>
              <label>
                Location
                <input {...field("location")} />
              </label>
              {!value.collection &&
                accounts.length > 0 &&
                !value.meeting?.original && (
                  <>
                    <label>
                      Invite guests
                      <input
                        value={value.guests || ""}
                        placeholder="guest@example.com, another@example.com"
                        onChange={(event) =>
                          setValue({ ...value, guests: event.target.value })
                        }
                      />
                    </label>
                    {(value.guests || value.meeting) && (
                      <label>
                        Send invitations from
                        <select
                          disabled={!!value.meeting}
                          value={
                            value.meeting?.accountId ||
                            value.meetingAccount ||
                            accounts[0].id
                          }
                          onChange={(event) =>
                            setValue({
                              ...value,
                              meetingAccount: event.target.value,
                            })
                          }
                        >
                          {accounts.map((account) => (
                            <option key={account.id} value={account.id}>
                              {account.email}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {value.meeting &&
                      Object.entries(value.meeting.responses || {}).map(
                        ([email, response]) => (
                          <small key={email}>
                            {email}: {response.toLowerCase()}
                          </small>
                        ),
                      )}
                  </>
                )}
              {value.meeting?.original && (
                <p className="subtle">
                  Invited by {value.meeting.organizer}. Respond from the
                  original email.
                </p>
              )}
              {!value.googleItem?.recurring && (
                <label>
                  Repeat
                  <select
                    value={value.repeat || ""}
                    onChange={(e) =>
                      setValue({ ...value, repeat: e.target.value })
                    }
                  >
                    <option value="">Does not repeat</option>
                    <option value="FREQ=DAILY">Daily</option>
                    <option value="FREQ=WEEKLY">Weekly</option>
                    <option value="FREQ=MONTHLY">Monthly</option>
                    <option value="FREQ=YEARLY">Yearly</option>
                    {value.repeat &&
                      ![
                        "FREQ=DAILY",
                        "FREQ=WEEKLY",
                        "FREQ=MONTHLY",
                        "FREQ=YEARLY",
                      ].includes(value.repeat) && (
                        <option value={value.repeat}>Custom series</option>
                      )}
                  </select>
                </label>
              )}
            </>
          )}
          {value.kind === "tasks" && (
            <>
              <label>
                Due date
                <input
                  type="date"
                  value={value.date.slice(0, 10)}
                  onChange={(e) => setValue({ ...value, date: e.target.value })}
                />
              </label>
              <label className="toggle-row">
                <span>Completed</span>
                <input
                  type="checkbox"
                  checked={value.done}
                  onChange={(e) =>
                    setValue({ ...value, done: e.target.checked })
                  }
                />
              </label>
            </>
          )}
          <label>
            Notes
            <textarea rows={3} {...field("detail")} />
          </label>
          {!item.resource &&
            !item.googleItem &&
            !value.meeting &&
            !value.guests?.trim() &&
            choices.length > 0 && (
              <label>
                Save to
                <select
                  value={
                    value.collection ? collectionKey(value.collection) : ""
                  }
                  onChange={(e) =>
                    setValue({
                      ...value,
                      collection: choices.find(
                        (c) => collectionKey(c) === e.target.value,
                      ),
                    })
                  }
                >
                  <option value="">On this device</option>
                  {choices.map((c) => (
                    <option key={collectionKey(c)} value={collectionKey(c)}>
                      {[accountName(c.accountId), c.name].filter(Boolean).join(" › ")}
                    </option>
                  ))}
                </select>
              </label>
            )}
        </fieldset>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="form-footer">
          {item.title && !item.readOnly && (
            <button
              type="button"
              className="quiet danger push"
              disabled={busy}
              onClick={() => {
                if (!confirm) {
                  setConfirm(true);
                  return;
                }
                void perform(() => remove(item));
              }}
            >
              {confirm
                ? item.meeting?.attendees.length && !item.meeting.original
                  ? "Confirm delete and notify"
                  : "Confirm delete"
                : "Delete"}
            </button>
          )}
          <button type="button" className="quiet" onClick={close}>
            {item.readOnly ? "Close" : "Cancel"}
          </button>
          {!item.readOnly && (
            <button
              className="primary"
              disabled={busy || !!value.meeting?.original}
            >
              {value.guests?.trim()
                ? "Save and invite"
                : value.meeting?.attendees.length
                  ? "Save and notify"
                  : "Save"}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

export function Organizer({
  kind,
  items,
  edit,
  toggle,
  add,
  sync,
  syncing,
  query,
  contactMail,
  calendarMonth: current,
  setCalendarMonth: setCurrent,
  resources,
  resourceAccounts,
  addCalendarLink,
  removeCalendarLink,
  calendarColors,
  hiddenResources,
  setResourceVisible,
  syncIssue,
}: {
  kind: Exclude<View, "mail">;
  items: Item[];
  edit: (item: Item) => void;
  toggle: (item: Item) => void;
  add: (date?: string) => void;
  sync: () => void;
  syncing: boolean;
  query: string;
  contactMail: (email: string) => void;
  calendarMonth: Date;
  setCalendarMonth: (month: Date) => void;
  resources: Collection[];
  resourceAccounts: Account[];
  addCalendarLink: () => void;
  removeCalendarLink: (collection: Collection) => void;
  calendarColors: EntityColors;
  hiddenResources: string[];
  setResourceVisible: (collection: Collection, visible: boolean) => void;
  syncIssue?: string;
}) {
  const [day, setDay] = useState(() => dayKey());
  const [taskFilter, setTaskFilter] = useState("All");
  const filtered = items.filter(
    (item) =>
      item.kind === kind &&
      `${item.title} ${item.email} ${item.detail}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const title = kind[0].toUpperCase() + kind.slice(1);
  const itemName =
    kind === "calendar" ? "event" : kind === "contacts" ? "contact" : "task";
  const resourcesTitle =
    kind === "calendar"
      ? "Calendars"
      : kind === "contacts"
        ? "Address books"
        : "Task lists";
  const resourceName = (resource: Collection) =>
    resource.googleId && kind !== "contacts"
      ? `${resource.name} · Google`
      : resource.name;
  const displayedNames = resources.map(resourceName);
  const resourcePanel = (
    <aside className="resource-sidebar" aria-label={resourcesTitle}>
      <h2>{resourcesTitle}</h2>
      <div className="resource-options">
        {kind === "calendar" && (
          <div className="calendar-preference">
            <span className="local-calendar-name">On this device</span>
            <EntityColorPicker
              name="On this device"
              id={localCalendarKey}
              colors={calendarColors}
            />
          </div>
        )}
        {resources.length === 0 && (
          <p className="subtle resource-empty">
            No synced {resourcesTitle.toLowerCase()}
          </p>
        )}
        {resources.map((resource) => {
          const id = collectionKey(resource);
          const name = resourceName(resource);
          const account = resourceAccounts.find(
            (item) => item.id === resource.accountId,
          );
          const duplicate =
            displayedNames.indexOf(name) !== displayedNames.lastIndexOf(name);
          return (
            <div className="calendar-preference" key={id}>
              <label title={account ? `${name} · ${account.email}` : name}>
                <input
                  type="checkbox"
                  checked={!hiddenResources.includes(id)}
                  onChange={(event) =>
                    setResourceVisible(resource, event.target.checked)
                  }
                />
                <span>
                  {name}
                  {duplicate && account && (
                    <small className="resource-account">{account.email}</small>
                  )}
                </span>
              </label>
              {kind === "calendar" && (
                <EntityColorPicker
                  name={
                    duplicate && account ? `${name} (${account.email})` : name
                  }
                  id={id}
                  colors={calendarColors}
                />
              )}
              {resource.linkId && (
                <button
                  className="tool"
                  type="button"
                  aria-label={`Remove ${name}`}
                  title={`Remove ${name}`}
                  onClick={() => removeCalendarLink(resource)}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {kind === "calendar" && (
        <button type="button" className="quiet calendar-link-add" onClick={addCalendarLink}>
          <Link size={14} aria-hidden="true" />
          Add calendar link
        </button>
      )}
    </aside>
  );
  const blank = (
    <Empty
      title={`No ${itemName}s`}
      detail={
        query ? "Try a different search." : `Add a ${itemName} to get started.`
      }
    />
  );
  const monthStart = new Date(current.getFullYear(), current.getMonth(), 1);
  const dates = Array.from(
    { length: 42 },
    (_, i) =>
      new Date(
        current.getFullYear(),
        current.getMonth(),
        i - monthStart.getDay() + 1,
      ),
  );
  const bounds = [dayKey(dates[0]), dayKey(dates[41])];
  const occurrences = useMemo(
    () =>
      kind === "calendar"
        ? calendarOccurrences(items, bounds[0], bounds[1]).filter((item) =>
            item.title.toLowerCase().includes(query.trim().toLowerCase()),
          )
        : [],
    [items, kind, bounds[0], bounds[1], query],
  );
  const selected = occurrences.filter((item) => item.date.slice(0, 10) === day);
  const eventStyle = (item: Item) =>
    entityStyle(
      calendarColors.color(
        item.collection ? collectionKey(item.collection) : localCalendarKey,
      ),
    );
  const editSeries = (occurrence: Item) =>
    edit(items.find((item) => item.id === occurrence.id) ?? occurrence);
  return (
    <section className="organizer">
      <div className="organizer-header">
        <div>
          <h1>{title}</h1>
          <p>
            {kind === "calendar"
              ? "Events and your daily agenda"
              : kind === "contacts"
                ? "People and address books"
                : "Lists, due dates, and reminders"}
          </p>
        </div>
        <Tool label="Sync collections" onClick={sync}>
          <RefreshCw size={18} className={syncing ? "spin" : ""} />
        </Tool>
        <button
          className="primary organizer-add"
          type="button"
          aria-label={`New ${itemName}`}
          title={`New ${itemName}`}
          onClick={() => add(kind === "calendar" ? day : undefined)}
        >
          <Plus size={18} aria-hidden="true" />
        </button>
      </div>
      {syncIssue && (
        <p className="subtle organizer-sync-status" role="status">
          {syncIssue}
        </p>
      )}
      {kind === "calendar" ? (
        <div className="calendar-layout">
          <div className="calendar-board">
            <div className="calendar-heading">
              <h2>
                {current.toLocaleDateString(undefined, {
                  month: "long",
                  year: "numeric",
                })}
              </h2>
              <button
                className="quiet"
                onClick={() => {
                  setCurrent(new Date());
                  setDay(dayKey());
                }}
              >
                Today
              </button>
              <Tool
                label="Previous month"
                onClick={() =>
                  setCurrent(
                    new Date(current.getFullYear(), current.getMonth() - 1, 1),
                  )
                }
              >
                <ChevronLeft size={18} />
              </Tool>
              <Tool
                label="Next month"
                onClick={() =>
                  setCurrent(
                    new Date(current.getFullYear(), current.getMonth() + 1, 1),
                  )
                }
              >
                <ChevronRight size={18} />
              </Tool>
            </div>
            <div className="calendar-grid">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((name) => (
                <span className="day-name" key={name}>
                  {name}
                </span>
              ))}
              {dates.map((date) => {
                const key = dayKey(date);
                const events = occurrences.filter(
                  (item) => item.date.slice(0, 10) === key,
                );
                return (
                  <div
                    key={key}
                    className={`day ${date.getMonth() !== current.getMonth() ? "outside" : ""} ${day === key ? "selected" : ""}`}
                  >
                    <button
                      type="button"
                      className="day-target"
                      aria-haspopup="dialog"
                      aria-current={key === dayKey() ? "date" : undefined}
                      aria-label={`New event on ${date.toDateString()}`}
                      onClick={() => {
                        setDay(key);
                        add(key);
                      }}
                    >
                      <span className={key === dayKey() ? "today" : ""}>
                        {date.getDate()}
                      </span>
                    </button>
                    {events.slice(0, 2).map((item) => (
                      <button
                        key={item.id + item.date}
                        type="button"
                        className="calendar-event-chip"
                        style={eventStyle(item)}
                        title={item.title}
                        aria-haspopup="dialog"
                        onClick={() => {
                          setDay(key);
                          editSeries(item);
                        }}
                      >
                        {item.title}
                      </button>
                    ))}
                    {events.length > 2 && (
                      <button
                        type="button"
                        className="calendar-more-events"
                        onClick={() => setDay(key)}
                      >
                        +{events.length - 2} more
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="organizer-side">
            {resourcePanel}
            <aside className="agenda">
              <h3>
                {new Date(day + "T12:00").toLocaleDateString(undefined, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
              </h3>
              {selected.length === 0 ? (
                <p className="subtle">No events on this day.</p>
              ) : (
                selected.map((item) => (
                  <button
                    className="agenda-event"
                    style={eventStyle(item)}
                    key={item.id + item.date}
                    onClick={() => editSeries(item)}
                  >
                    <strong>{item.title}</strong>
                    <small>
                      {item.date.includes("T")
                        ? new Date(item.date).toLocaleTimeString(undefined, {
                            hour: "numeric",
                            minute: "2-digit",
                          })
                        : "All day"}
                    </small>
                  </button>
                ))
              )}
            </aside>
          </div>
        </div>
      ) : (
        <div className="organizer-layout">
          <div className="organizer-main">
            {kind === "contacts" ? (
              <div className="organizer-list">
                {filtered.length === 0
                  ? blank
                  : filtered
                      .sort((a, b) => a.title.localeCompare(b.title))
                      .map((item) => (
                        <div className="organizer-row" key={item.id}>
                          <Avatar name={item.title} />
                          <button
                            className="row-main"
                            onClick={() => edit(item)}
                          >
                            <strong>{item.title}</strong>
                            <small>{item.email || item.detail}</small>
                          </button>
                          {item.email && (
                            <Tool
                              label={`Email ${item.title}`}
                              onClick={() => contactMail(item.email)}
                            >
                              <Mail size={18} />
                            </Tool>
                          )}
                          <Tool
                            label={`Edit ${item.title}`}
                            onClick={() => edit(item)}
                          >
                            <PencilLine size={17} />
                          </Tool>
                        </div>
                      ))}
              </div>
            ) : (
              <>
                <div className="tabs organizer-tabs">
                  {["All", "Open", "Completed"].map((value) => (
                    <button
                      key={value}
                      className={taskFilter === value ? "current" : ""}
                      onClick={() => setTaskFilter(value)}
                    >
                      {value}
                    </button>
                  ))}
                </div>
                <div className="organizer-list">
                  {filtered.length === 0
                    ? blank
                    : filtered
                        .filter(
                          (item) =>
                            taskFilter === "All" ||
                            item.done === (taskFilter === "Completed"),
                        )
                        .map((item) => (
                          <div className="organizer-row" key={item.id}>
                            <button
                              className={`task-check ${item.done ? "done" : ""}`}
                              aria-label={
                                item.done ? "Mark incomplete" : "Mark complete"
                              }
                              aria-pressed={item.done}
                              onClick={() => toggle(item)}
                            >
                              {item.done && <Check size={15} />}
                            </button>
                            <button
                              className="row-main"
                              onClick={() => edit(item)}
                            >
                              <strong className={item.done ? "completed" : ""}>
                                {item.title}
                              </strong>
                              <small>
                                {item.date
                                  ? `Due ${item.date.slice(0, 10)}`
                                  : item.detail}
                              </small>
                            </button>
                            <Tool
                              label={`Edit ${item.title}`}
                              onClick={() => edit(item)}
                            >
                              <PencilLine size={17} />
                            </Tool>
                          </div>
                        ))}
                </div>
              </>
            )}
          </div>
          {resourcePanel}
        </div>
      )}
    </section>
  );
}

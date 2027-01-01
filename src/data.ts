import type { FolderEntry } from "./folders";
import type { Meeting } from "./invitations";
export type GoogleService = "calendar" | "contacts" | "tasks";
export type Account = {
  id: string;
  provider?: "gmail" | "outlook";
  business?: boolean;
  googleServices?: Record<GoogleService, boolean>;
  name: string;
  email: string;
  signature?: string;
  signatureHtml?: string;
  username: string;
  imapHost: string;
  imapPort: number;
  imapMode?: "tls" | "starttls";
  smtpHost: string;
  smtpPort: number;
  smtpMode: "tls" | "starttls";
  davUrl: string;
  calDavUrl?: string;
  cardDavUrl?: string;
  sentFolder: string;
};
export const davKinds = ["calendar", "contacts"] as const;
export type DavKind = (typeof davKinds)[number];
export const davKind = (kind: string): DavKind =>
  kind === "contacts" ? "contacts" : "calendar";
export function davEndpoint(account: Account, kind: DavKind) {
  if (account.provider) return "";
  return (
    (kind === "calendar" ? account.calDavUrl : account.cardDavUrl) ??
    account.davUrl ??
    ""
  );
}
export const hasDav = (account: Account) =>
  davKinds.some((kind) => davEndpoint(account, kind));
export type UnsubscribeOptions = { links: string[]; oneClick: string | null };
export type Mail = {
  id: string;
  uid?: number;
  accountId?: string;
  folder: string;
  from: string;
  address: string;
  subject: string;
  date: string;
  body: string;
  html?: string | null;
  inlineImages?: Record<string, string> | null;
  inlineImagesCached?: boolean;
  preview: string;
  read: boolean;
  starred: boolean;
  files: string[];
  truncated?: boolean;
  calendar?: string;
  to?: string[];
  cc?: string[];
  replyTo?: string[];
  messageId?: string;
  references?: string[];
  unsubscribe?: UnsubscribeOptions | null;
};
export type FileData = { name: string; type: string; data: string };
export type Draft = {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  files: FileData[];
  accountId?: string;
  fontSize?: number;
  omitSignature?: boolean;
  html?: string;
  inlineImages?: { cid: string; type: string; data: string }[];
  calendar?: { method: "REQUEST" | "REPLY" | "CANCEL"; data: string };
  inReplyTo?: string;
  references?: string[];
};
export type Folder = FolderEntry & {
  syncState?: [messages: number, uidNext: number, uidValidity: number, unseen: number] | null;
};
export type MailNotificationTarget = {
  accountId: string;
  folder: string;
  id: string;
};
export type TitleBarStatus = {
  hidden: boolean;
  mode: "native" | "custom";
  maximized: boolean;
};
export type TitleBarAction = "close" | "minimize" | "toggle-maximize";
export type DesktopAction =
  | "compose"
  | "sync"
  | "links-pending"
  | { type: "mail-changed"; accountId: string; folder: string }
  | { type: "update"; status: UpdateStatus }
  | { type: "open-message"; target: MailNotificationTarget };
export type Collection = {
  name: string;
  url: string;
  kind: "calendar" | "contacts" | "tasks";
  googleId?: string;
  readOnly?: boolean;
  components: string[] | null;
  accountId: string;
  /** Set for a calendar that follows a link instead of an account. */
  linkId?: string;
};
export type HiddenResources = Record<GoogleService, string[]>;
export function collectionSupports(
  collection: Collection,
  kind: GoogleService,
): boolean {
  if (collection.googleId || collection.kind !== "calendar")
    return collection.kind === kind;
  if (kind === "contacts") return false;
  return (
    !collection.components ||
    collection.components.includes(kind === "calendar" ? "VEVENT" : "VTODO")
  );
}
export type RemoteItem = { url: string; etag: string; data: string };
export type Item = {
  id: string;
  kind: "calendar" | "contacts" | "tasks";
  title: string;
  date: string;
  end: string;
  detail: string;
  repeat?: string;
  guests?: string;
  meetingAccount?: string;
  meeting?: Meeting;
  done: boolean;
  email: string;
  location: string;
  resource?: RemoteItem;
  googleItem?: { id: string; etag?: string; recurring?: boolean };
  readOnly?: boolean;
  hidden?: boolean;
  collection?: Collection;
};
export type OAuthDetails = {
  provider: "gmail" | "outlook";
  email: string;
  name?: string;
  signature?: string;
  signatureHtml?: string;
  business: boolean;
  id?: string;
};
export type OutboxEntry = {
  id: string;
  accountId: string;
  date: string;
  to: string;
  subject: string;
  attempts: number;
  status: "pending" | "sending" | "failed" | "uncertain";
  error: string;
};
export type StartupStatus = { available: boolean; enabled: boolean };
export type UpdateStatus = {
  phase: "idle" | "unavailable" | "checking" | "current" | "downloading" | "ready" | "available" | "installing" | "error";
  version?: string;
  error?: string;
};
export type Desktop = {
  appInfo(): Promise<{ version: string; platform: string; arch: string }>;
  updateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  installUpdate(): Promise<void>;
  startupStatus(): Promise<StartupStatus>;
  setStartup(enabled: boolean): Promise<StartupStatus>;
  titleBarStatus(): Promise<TitleBarStatus>;
  setTitleBarHidden(hidden: boolean): Promise<TitleBarStatus>;
  titleBarAction(action: TitleBarAction): Promise<void>;
  onWindowMaximized(callback: (maximized: boolean) => void): () => void;
  openMailLink(url: string): Promise<void>;
  takeLinks(): Promise<string[]>;
  watchFolders(accountId: string, folders: string[]): Promise<void>;
  openCalendarLink(address: string): Promise<string>;
  refreshCalendarLink(id: string, address: string): Promise<string>;
  savedCalendarLink(id: string): Promise<string>;
  removeCalendarLink(id: string): Promise<void>;
  copyMessageText(text: string): Promise<void>;
  accounts(): Promise<Account[]>;
  googleOrganizer<T>(
    service: GoogleService,
    operation: "list" | "items" | "write" | "delete",
    account: string,
    data?: object,
  ): Promise<T>;
  oauthAvailability(): Promise<Record<OAuthDetails["provider"], boolean>>;
  oauthAccount(details: OAuthDetails): Promise<Account[]>;
  saveOAuthAccountSettings(id: string, name: string, signature: string, signatureHtml: string): Promise<Account[]>;
  outbox(): Promise<OutboxEntry[]>;
  queue(id: string, accountId: string, draft: Draft): Promise<void>;
  queueBatch(
    accountId: string,
    drafts: { id: string; draft: Draft }[],
  ): Promise<void>;
  outboxAction(
    action: "retry" | "cancel",
    id: string,
    confirmed: boolean,
  ): Promise<void>;
  onOutbox(callback: (sentCopySaved?: boolean) => void): () => void;
  saveAccount(
    account: Account,
    password: string,
    findDav?: boolean,
  ): Promise<Account[]>;
  removeAccount(id: string): Promise<Account[]>;
  core<T>(command: string, id: string, data?: object): Promise<T>;
  notify(
    title: string,
    body: string,
    target?: MailNotificationTarget,
  ): Promise<boolean>;
  theme(theme: "light" | "dark" | "system"): Promise<void>;
  unread(count: number): Promise<void>;
  onAction(callback: (action: DesktopAction) => void): () => void;
};
declare global {
  interface Window {
    desktop?: Desktop;
  }
}

export const desktop = window.desktop;
export const draftBlank: Draft = {
  to: "",
  cc: "",
  bcc: "",
  subject: "",
  body: "",
  files: [],
};
export const dayKey = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const dateAt = (offset: number, hours: number, minutes = 0) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  date.setHours(hours, minutes, 0, 0);
  return date;
};
const sample = (
  id: number,
  from: string,
  address: string,
  subject: string,
  body: string,
  days: number,
  hours: number,
  minutes: number,
  read: boolean,
  starred = false,
  files: string[] = [],
): Mail => ({
  id: `sample-${id}`,
  folder: "INBOX",
  from,
  address,
  to: ["sam@fieldwork.example"],
  subject,
  body,
  preview: body.replaceAll("\n", " "),
  date: dateAt(-days, hours, minutes).toISOString(),
  read,
  starred,
  files,
});
export const sampleMail: Mail[] = [
  sample(
    1,
    "Maya Chen",
    "maya@fieldwork.example",
    "A first look at the spring collection",
    "Hi Sam,\n\nThe spring collection is ready for a first look. We’ve pulled together the direction, the color studies, and a few early layouts from the studio. I’d love your thoughts before we share it with the wider team.\n\nCould you take a look by Thursday? If it’s easier, we can also walk through the work together on a quick call.\n\nThanks,\nMaya",
    0,
    10,
    42,
    false,
    true,
  ),
  sample(
    2,
    "Noah Williams",
    "noah@fieldwork.example",
    "Friday studio notes",
    "Here’s a short recap of what moved forward this week, plus a few open questions for Monday.\n\nWe have time reserved in the studio for the next review.",
    0,
    9,
    18,
    false,
  ),
  sample(
    3,
    "Amira Patel",
    "amira@fieldwork.example",
    "Calendar invite: Design review",
    "I’ve held time for a design review next week. We’ll walk through the latest work and agree on what’s ready for feedback.",
    0,
    8,
    54,
    true,
  ),
  sample(
    4,
    "The Commons",
    "hello@commons.example",
    "What we’re reading this week",
    "Five things worth saving for a slow morning, from a note on book design to a map of the city’s best libraries.",
    1,
    16,
    27,
    true,
  ),
  sample(
    5,
    "Leo Martins",
    "leo@fieldwork.example",
    "Re: Website handoff",
    "That works for me. I’ve updated the handoff notes with the latest layout decisions and open questions.",
    1,
    14,
    11,
    false,
  ),
  sample(
    6,
    "Sofia Rivera",
    "sofia@fieldwork.example",
    "Coffee next week?",
    "I’ll be near the studio next Tuesday and thought I’d see if you’re around. Let me know what time suits you.",
    1,
    10,
    4,
    true,
  ),
  sample(
    7,
    "Studio Ops",
    "ops@fieldwork.example",
    "March invoices are ready",
    "This month’s invoices are ready for review. Please check the project codes before approving.",
    2,
    13,
    23,
    true,
    true,
  ),
  sample(
    8,
    "Jules Carter",
    "jules@fieldwork.example",
    "A few references for the moodboard",
    "I came across a couple of editorial layouts that might be useful for the next round.",
    2,
    10,
    6,
    true,
  ),
  sample(
    9,
    "Pia Nolan",
    "pia@fieldwork.example",
    "Notes from the workshop",
    "Thanks again for joining the workshop. Here’s a short recap of what we decided as a group.",
    3,
    13,
    16,
    true,
  ),
];
export const sampleItems: Item[] = [
  {
    id: "event-1",
    kind: "calendar",
    title: "Studio design review",
    date: `${dayKey()}T14:00`,
    end: `${dayKey()}T15:00`,
    detail: "Review the spring collection with Maya and Amira.",
    location: "Fieldwork studio",
    done: false,
    email: "",
  },
  {
    id: "contact-1",
    kind: "contacts",
    title: "Maya Chen",
    date: "",
    end: "",
    detail: "Design lead at Fieldwork",
    location: "",
    done: false,
    email: "maya@fieldwork.example",
  },
  {
    id: "contact-2",
    kind: "contacts",
    title: "Amira Patel",
    date: "",
    end: "",
    detail: "Studio coordinator",
    location: "",
    done: false,
    email: "amira@fieldwork.example",
  },
  {
    id: "task-1",
    kind: "tasks",
    title: "Review spring collection",
    date: dayKey(),
    end: "",
    detail: "Send feedback to Maya by Thursday.",
    location: "",
    done: false,
    email: "",
  },
  {
    id: "task-2",
    kind: "tasks",
    title: "Approve March invoices",
    date: "",
    end: "",
    detail: "Check project codes with Studio Ops.",
    location: "",
    done: true,
    email: "",
  },
];
export function stored<T>(key: string, fallback: T): T {
  try {
    return (
      JSON.parse(localStorage.getItem(`hajjaj.${key}`) ?? "null") ?? fallback
    );
  } catch {
    return fallback;
  }
}
export function persist<T>(key: string, value: T) {
  localStorage.setItem(`hajjaj.${key}`, JSON.stringify(value));
}
export function messageTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  if (dayKey(date) === dayKey())
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  return new Intl.DateTimeFormat(undefined, {
    ...(date.getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}
export function describeError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );
}

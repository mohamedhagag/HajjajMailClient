import {
  Fragment,
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Archive,
  ArrowLeft,
  Bell,
  Check,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  ClipboardPlus,
  CodeXml,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  Forward,
  Inbox,
  Mail,
  MailMinus,
  MailOpen,
  Layers,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  PencilLine,
  Plus,
  RefreshCw,
  Reply,
  ReplyAll,
  RotateCw,
  Search,
  Settings,
  Square,
  Star,
  Eye,
  EyeOff,
  Folder as FolderIcon,
  FolderInput,
  ListChecks,
  OctagonAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import "@fontsource-variable/inter";
import "@fontsource-variable/manrope";
import {
  Account,
  Collection,
  collectionSupports,
  type HiddenResources,
  type GoogleService,
  dayKey,
  davEndpoint,
  davKind,
  davKinds,
  hasDav,
  type DavKind,
  describeError,
  desktop,
  type DesktopAction,
  Draft,
  draftBlank,
  Folder,
  Item,
  Mail as Message,
  type MailNotificationTarget,
  type TitleBarAction,
  type TitleBarStatus,
  type UpdateStatus,
  messageTime,
  persist,
  RemoteItem,
  sampleItems,
  sampleMail,
  stored,
} from "./data";
import {
  Avatar,
  Composer,
  Empty,
  folderIcons,
  Help,
  ItemEditor,
  mark,
  Modal,
  mod,
  Organizer,
  primary,
  Look,
  Theme,
  Tool,
  View,
} from "./components";
import {
  attendeeResponse,
  guestAddresses,
  invitationDraft,
  invitationQueueId,
  parseInvitation,
  responseDraft,
  type Invitation,
  type Meeting,
  type ResponseStatus,
} from "./invitations";
import { SettingsDialog, type MailLayout } from "./settings";
import { schemeFor } from "./surface-color";
import { ComposerWindow } from "./composer-window";
import {
  composedHtml,
  composerFontSize,
  defaultInterfaceFontSize,
  interfaceFontSize,
} from "./composer-font-size";
import { draftSignature, embedSignatureImages } from "./signature";
import { Outbox } from "./outbox";
import { UnsubscribeDialog } from "./unsubscribe-dialog";
import { isCalendarFile, isCalendarLink } from "./calendar-feed";
import { CalendarLinkDialog, useCalendarLinks } from "./calendar-links";
import { draftFromMailto, MailBody, type MessageContentMenu } from "./mail-body";
import { MessageListDivider } from "./message-list-divider";
import {
  entityStyle,
  localCalendarKey,
  useEntityColors,
} from "./entity-colors";
import { ContextMenu, type MenuAction, type MenuRequest } from "./context-menu";
import { collectionKey, useGoogleOrganizer } from "./google-organizer";
import type { OutboxEntry } from "./data";
import { calendarOccurrences, readItem, writeItem } from "./organizer";
import {
  findFolder,
  folderLabel,
  receivesMail,
  highlightsNewMail,
  newMailCount,
  seeMail,
  selectableFolder,
  specialFolder,
  trackMail,
  type FolderEntry,
  type SeenMail,
} from "./folders";
import {
  legacyDrafts,
  loadDrafts,
  mergeDrafts,
  saveDrafts,
  type SavedDraft,
} from "./draft-store";
import { ConfirmDialog, MoveDialog, type Confirmation } from "./mail-dialogs";
import { quotedHtml } from "./quote";
import { replyRecipients } from "./reply";
import "./style.css";
import "./thunderbird.css";

const canonical = [
  "INBOX",
  "Starred",
  "Sent",
  "Drafts",
  "Outbox",
  "Archive",
  "Spam",
  "Trash",
] as const;
const labels: Record<string, string> = {
  INBOX: "Inbox",
  Starred: "Starred",
  Sent: "Sent",
  Drafts: "Drafts",
  Outbox: "Outbox",
  Archive: "Archive",
  Spam: "Spam",
  Trash: "Trash",
};
const stylesFor = (name: string) =>
  folderIcons[name as keyof typeof folderIcons] || FolderIcon;
const folderSyncInterval = 60_000;
const folderFullRefreshInterval = 10 * folderSyncInterval;
const messageSortOptions = {
  newest: "Newest",
  oldest: "Oldest",
  senderAsc: "Sender A–Z",
  senderDesc: "Sender Z–A",
  subjectAsc: "Subject A–Z",
  subjectDesc: "Subject Z–A",
} as const;
type MessageSort = keyof typeof messageSortOptions;
/** Messages the mail server found, including older ones that are not in the synced list. */
type ServerSearch = {
  text: string;
  found: Record<string, Message[]>;
  status: "searching" | "done" | "failed";
  limited: boolean;
};
const messageCollator = new Intl.Collator(undefined, {
  sensitivity: "base",
  numeric: true,
});

function compareMessageDates(a: Message, b: Message, direction = -1) {
  const left = Date.parse(a.date);
  const right = Date.parse(b.date);
  if (Number.isNaN(left)) return Number.isNaN(right) ? 0 : 1;
  return Number.isNaN(right) ? -1 : direction * (left - right);
}

function compareMessages(a: Message, b: Message, order: MessageSort) {
  if (order === "oldest" || order === "newest")
    return compareMessageDates(a, b, order === "oldest" ? 1 : -1);
  const sender = order === "senderAsc" || order === "senderDesc";
  const direction = order.endsWith("Desc") ? -1 : 1;
  return (
    direction *
      messageCollator.compare(
        sender ? a.from || a.address : a.subject,
        sender ? b.from || b.address : b.subject,
      ) || compareMessageDates(a, b)
  );
}

const hasContent = (draft: Draft) =>
  Boolean(
    draft.to || draft.cc || draft.bcc || draft.subject ||
      draft.body || draft.html || draft.files.length,
  );

function App() {
  useLayoutEffect(() => {
    document.getElementById("app-startup")?.remove();
  }, []);
  const [theme, setTheme] = useState<Theme>(() => stored("theme", "system"));
  const [look, setLook] = useState<Look>(() =>
    stored<string>("look", "") === "thunderbird" ? "thunderbird" : "hajjaj",
  );
  const thunderbird = look === "thunderbird";
  useLayoutEffect(() => {
    document.documentElement.dataset.look = look;
    persist("look", look);
  }, [look]);
  const [titleBar, setTitleBar] = useState<TitleBarStatus | null>(null);
  useEffect(() => {
    void desktop?.titleBarStatus?.().then(setTitleBar).catch(() => {});
    return desktop?.onWindowMaximized?.((maximized) => {
      setTitleBar((current) => current && { ...current, maximized });
    });
  }, []);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    void desktop?.updateStatus?.().then(setUpdate).catch(() => {});
    return desktop?.onAction((action) => {
      if (typeof action === "object" && action.type === "update") setUpdate(action.status);
    });
  }, []);
  async function installUpdate() {
    if (!desktop || !update) return;
    if (update.phase === "ready") setUpdate({ ...update, phase: "installing" });
    try {
      await desktop.installUpdate();
    } catch (reason) {
      feedback(describeError(reason));
      setUpdate(await desktop.updateStatus().catch(() => null));
    }
  }
  const [uiFontSize, setUiFontSize] = useState(() =>
    interfaceFontSize(stored("interfaceFontSize", null)),
  );
  useLayoutEffect(() => {
    document.documentElement.style.setProperty(
      "--font-scale",
      String(uiFontSize / defaultInterfaceFontSize),
    );
    persist("interfaceFontSize", uiFontSize);
  }, [uiFontSize]);
  const [defaultFontSize, setDefaultFontSize] = useState(() =>
    composerFontSize(stored("composerFontSize", null)),
  );
  const [workspaceIconsOnly, setWorkspaceIconsOnly] = useState(() =>
    stored("workspaceIconsOnly", false),
  );
  const [mailLayout, setMailLayout] = useState<MailLayout>(() => {
    const layout = stored<string>("mailLayout", "");
    return layout === "wide" || layout === "desk" ? layout : "split";
  });
  useEffect(() => persist("mailLayout", mailLayout), [mailLayout]);
  const [sidebarPreference, setSidebarPreference] = useState(() =>
    stored<boolean | null>("sidebarCollapsed", null),
  );
  const [narrowSidebar, setNarrowSidebar] = useState(
    () => window.matchMedia("(max-width: 940px)").matches,
  );
  const sidebarCollapsed = sidebarPreference ?? narrowSidebar;
  const sidebarToggleLabel = sidebarCollapsed
    ? "Expand sidebar"
    : "Collapse sidebar";
  const [contextMenu, setContextMenu] = useState<MenuRequest | null>(null);
  const [messageSource, setMessageSource] = useState<Message | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 940px)");
    const change = () => setNarrowSidebar(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    persist("workspaceIconsOnly", workspaceIconsOnly);
  }, [workspaceIconsOnly]);
  useEffect(() => {
    persist("sidebarCollapsed", sidebarPreference);
  }, [sidebarPreference]);
  const [accentColor, setAccentColor] = useState(() => {
    const saved = stored("accentColor", "");
    return /^#[0-9a-f]{6}$/i.test(saved) ? saved : "";
  });
  const [backgroundColor, setBackgroundColor] = useState(() => {
    const saved = stored("backgroundColor", "");
    return /^#[0-9a-f]{6}$/i.test(saved) ? saved : "";
  });
  const [titleBarColor, setTitleBarColor] = useState(() => {
    const saved = stored("titleBarColor", "");
    return /^#[0-9a-f]{6}$/i.test(saved) ? saved : "";
  });
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const darkReader = theme === "dark" || (theme === "system" && systemDark);
  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(scheme.matches);
    update();
    scheme.addEventListener("change", update);
    return () => scheme.removeEventListener("change", update);
  }, []);
  const [notifications, setNotifications] = useState(() =>
    stored("notifications", true),
  );
  const [loadRemoteImages, setLoadRemoteImages] = useState(
    () => stored<boolean>("loadRemoteImages", false) === true,
  );
  const [trustedImageSenders, setTrustedImageSenders] = useState(() =>
    stored<string[]>("trustedImageSenders", []),
  );
  function updateTrustedImageSenders(next: string[]) {
    persist("trustedImageSenders", next);
    setTrustedImageSenders(next);
  }
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [mail, setMail] = useState<Record<string, Message[]>>({});
  const [demo, setDemo] = useState(() => stored("demo", sampleMail));
  const [demoEnabled, setDemoEnabled] = useState(() =>
    stored("demoEnabled", true),
  );
  const [folders, setFolders] = useState<Record<string, Folder[]>>({});
  const [hiddenFolders, setHiddenFolders] = useState(() => stored<string[]>("hiddenFolders", []));
  const [revealHidden, setRevealHidden] = useState(false);
  const [seenMail, setSeenMail] = useState(() => stored<Record<string, SeenMail>>("seenMail", {}));
  useEffect(() => persist("hiddenFolders", hiddenFolders), [hiddenFolders]);
  useEffect(() => persist("seenMail", seenMail), [seenMail]);
  const [view, setView] = useState<View>("mail");
  const [folder, setFolder] = useState("INBOX");
  const [accountId, setAccountId] = useState("");
  const [filter, setFilter] = useState("Unread");
  const [messageSort, setMessageSort] = useState<MessageSort>(() => {
    const saved = stored<string>("messageSort", "newest");
    return Object.hasOwn(messageSortOptions, saved)
      ? (saved as MessageSort)
      : "newest";
  });
  const groupMessagesByDay = messageSort === "newest" || messageSort === "oldest";
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [serverSearch, setServerSearch] = useState<ServerSearch | null>(null);
  const searchQueue = useRef(new Map<string, Promise<void>>());
  const [selected, setSelected] = useState<string | null>(null);
  const [narrowReader, setNarrowReader] = useState(false);
  const [drafts, setDrafts] = useState<SavedDraft[]>(legacyDrafts);
  const [draftsLoaded, setDraftsLoaded] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const pickAnchor = useRef<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [moving, setMoving] = useState<Message[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pendingLinks, setPendingLinks] = useState<string[]>([]);
  const [sendError, setSendError] = useState("");
  const [outbox, setOutbox] = useState<OutboxEntry[]>([]);
  useEffect(() => {
    if (!desktop) return;
    const update = (saved?: boolean) => {
      if (saved !== undefined)
        feedback(
          saved
            ? "Message sent"
            : "Message sent. The server did not save a Sent copy.",
        );
      void desktop!
        .outbox()
        .then(setOutbox)
        .catch((reason) => feedback(describeError(reason)));
    };
    update();
    const stop = desktop.onOutbox(update);
    const timer = window.setInterval(update, 5000);
    return () => {
      stop();
      window.clearInterval(timer);
    };
  }, []);
  const [draftId, setDraftId] = useState("");
  const composerWindow = useRef<Window | null>(null);
  const [dialog, setDialog] = useState<
    "settings" | "add-account" | "help" | null
  >(null);
  const [responding, setResponding] = useState(false);
  const [unsubscribeMessage, setUnsubscribeMessage] = useState<Message | null>(null);
  const [editItem, setEditItem] = useState<Item | null>(null);
  const [localItems, setLocalItems] = useState(() =>
    stored<Item[]>("items", sampleItems),
  );
  const [remoteItems, setRemoteItems] = useState(() =>
    stored<Item[]>("remoteItems", []),
  );
  const [collections, setCollections] = useState(() =>
    stored<Collection[]>("collections", []),
  );
  const [calendarMonth, setCalendarMonth] = useState(() => new Date());
  const [hiddenResources, setHiddenResources] = useState<HiddenResources>(() =>
    stored("hiddenResources", {
      calendar: stored<string[]>("ignoredCalendars", []),
      contacts: [],
      tasks: [],
    }),
  );
  const google = useGoogleOrganizer(accounts, calendarMonth, hiddenResources);
  const calendarLinks = useCalendarLinks();
  const [openedCalendarLink, setOpenedCalendarLink] = useState<string | null>(null);
  const allCollections = [
    ...[...collections, ...google.collections].filter((collection) =>
      accounts.some((account) => account.id === collection.accountId),
    ),
    ...calendarLinks.collections,
  ];
  const accountColors = useEntityColors(
    "accountColors",
    accounts.map((account) => account.id),
  );
  const calendars = allCollections.filter(
    (collection) => collection.kind === "calendar",
  );
  const calendarColors = useEntityColors("calendarColors", [
    localCalendarKey,
    ...calendars.map(collectionKey),
  ]);
  const setResourceVisible = (
    collection: Collection,
    kind: GoogleService,
    visible: boolean,
  ) => {
    const key = collectionKey(collection);
    const next = {
      ...hiddenResources,
      [kind]: visible
        ? hiddenResources[kind].filter((value) => value !== key)
        : [...new Set([...hiddenResources[kind], key])],
    };
    setHiddenResources(next);
    persist("hiddenResources", next);
    if (visible && !collection.googleId && !collection.linkId) {
      void syncDav(
        next,
        accounts.filter((account) => account.id === collection.accountId),
        false,
      );
    }
  };
  const [syncing, setSyncing] = useState(false);
  const [davSyncing, setDavSyncing] = useState(false);
  const davSyncQueue = useRef(Promise.resolve());
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [status, setStatus] = useState("");
  const [more, setMore] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const readerBack = useRef<HTMLButtonElement>(null);
  const mailSyncLock = useRef(false);
  const pushedFolders = useRef(new Map<string, boolean>());
  const folderCheckpoints = useRef(new Map<string, { state: string; refreshedAt: number }>());
  const newestFolderMail = useRef(new Map<string, { generation?: string; uid: number }>());
  const recentNotifications = useRef(new Set<string>());
  const movedMessages = useRef(new Set<string>());
  const folderRefreshes = useRef(new Map<string, Promise<void>>());
  const downloadLimits = useRef(new Map<string, number>());
  const pendingMessages = useRef(new Set<string>());
  const pendingBodies = useRef(new Set<string>());
  const [bodyStatus, setBodyStatus] = useState<Record<string, string>>({});
  const allItems = useMemo(
    () => [
      ...localItems.filter(
        (item) =>
          !item.meeting?.cancelled &&
          !item.meeting?.hidden &&
          item.meeting?.response !== "DECLINED" &&
          (demoEnabled ||
            !["event-1", "task-1", "task-2", "contact-1", "contact-2"].includes(
              item.id,
            )),
      ),
      ...[...remoteItems, ...google.items].filter(
        (item) =>
          !item.hidden &&
          !!item.collection &&
          accounts.some(
            (account) => account.id === item.collection?.accountId,
          ) &&
          !hiddenResources[item.kind].includes(collectionKey(item.collection)),
      ),
      ...calendarLinks.items.filter(
        (item) => !hiddenResources.calendar.includes(collectionKey(item.collection!)),
      ),
    ],
    [
      localItems,
      remoteItems,
      google.items,
      calendarLinks.items,
      accounts,
      demoEnabled,
      hiddenResources,
    ],
  );
  const showDemo = demoEnabled && accounts.length === 0;
  const activeAccounts = useMemo(
    () => accounts.filter((a) => !accountId || a.id === accountId),
    [accounts, accountId],
  );
  const key = (id: string, name: string) => `${id}\n${name}`;
  const actualFolder = (account: Account, name: string) => {
    if (name === "INBOX" || name === "Starred") return "INBOX";
    const known = folders[account.id];
    if (name === "Sent" && account.sentFolder)
      return (
        known?.find((entry) => [entry.name, entry.label].includes(account.sentFolder))?.name ??
        account.sentFolder
      );
    if (known) return findFolder(known, name)?.name ?? "";
    return canonical.includes(name as (typeof canonical)[number]) ? "" : name;
  };
  const folderTitle = (name: string) => {
    if (labels[name]) return labels[name];
    for (const account of activeAccounts) {
      const entry = folders[account.id]?.find((item) => item.name === name);
      if (entry) return folderLabel(entry);
    }
    return name;
  };
  function unreadInFolder(name: string) {
    if (name === "Drafts" || name === "Outbox" || name === "Starred") return 0;
    if (showDemo) return demo.filter((message) => message.folder === name && !message.read).length;
    return activeAccounts.reduce(
      (sum, account) =>
        sum + (mail[key(account.id, actualFolder(account, name))] || [])
          .filter((message) => !message.read).length,
      0,
    );
  }
  /** The server folders behind a sidebar entry. Starred, Drafts and Outbox have none. */
  const serverFolders = (name: string) =>
    ["Starred", "Drafts", "Outbox"].includes(name)
      ? []
      : activeAccounts.flatMap((account) => {
          const target = actualFolder(account, name);
          return target ? [{ account, target, tag: key(account.id, target) }] : [];
        });
  const newInFolder = (name: string) =>
    serverFolders(name).reduce((sum, { account, target, tag }) => {
      const entry = folders[account.id]?.find((item) => item.name === target);
      const highlighted = target === "INBOX" || (entry && highlightsNewMail(entry));
      return highlighted ? sum + newMailCount(mail[tag], seenMail[tag]) : sum;
    }, 0);
  const isHidden = (name: string) => {
    const targets = serverFolders(name);
    return targets.length > 0 && targets.every(({ tag }) => hiddenFolders.includes(tag));
  };
  function markFolderSeen(name: string) {
    const targets = serverFolders(name).filter(({ tag }) => mail[tag]);
    setSeenMail((current) => {
      const changed = targets.flatMap(({ tag }) => {
        const seen = seeMail(mail[tag], current[tag]);
        return seen === current[tag] ? [] : [[tag, seen] as const];
      });
      return changed.length ? { ...current, ...Object.fromEntries(changed) } : current;
    });
  }
  const markOpenFolderSeen = useEffectEvent(() => {
    if (view === "mail" && document.hasFocus()) markFolderSeen(folder);
  });
  useEffect(() => {
    markOpenFolderSeen();
    window.addEventListener("focus", markOpenFolderSeen);
    return () => window.removeEventListener("focus", markOpenFolderSeen);
  }, [view, folder, activeAccounts, folders, mail]);
  function setFolderHidden(name: string, hidden: boolean) {
    const tags = serverFolders(name).map(({ tag }) => tag);
    setHiddenFolders((current) => [
      ...current.filter((tag) => !tags.includes(tag)),
      ...(hidden ? tags : []),
    ]);
    if (!hidden) return;
    markFolderSeen(name);
    if (folder === name) switchFolder("INBOX");
    feedback(
      name === "Sent" || name === "Trash"
        ? `${folderTitle(name)} is hidden`
        : `${folderTitle(name)} is hidden until new mail arrives`,
    );
  }
  const trayUnread = useMemo(() => {
    const unseen = new Set<string>();
    for (const account of accounts) {
      const names = new Set(["INBOX"]);
      for (const entry of folders[account.id] || []) {
        if (selectableFolder(entry) && receivesMail(entry) && entry.name.toUpperCase() !== "INBOX")
          names.add(entry.name);
      }
      for (const name of names) {
        for (const message of mail[key(account.id, name)] || []) {
          if (!message.read) unseen.add(key(account.id, message.messageId || message.id));
        }
      }
    }
    return unseen.size;
  }, [accounts, folders, mail]);
  const selectedFolderUnread = unreadInFolder(folder);
  const base = useMemo(() => {
    if (folder === "Drafts")
      return drafts.map(({ id, data, date }): Message => ({
        id,
        date,
        folder: "Drafts",
        from: data.to || "Draft",
        address: data.to,
        subject: data.subject || "(No subject)",
        body: data.body,
        preview: data.body,
        read: true,
        starred: false,
        files: data.files.map((f) => f.name),
      }));
    if (showDemo)
      return demo.filter((m) =>
        folder === "Starred"
          ? m.starred && m.folder !== "Trash"
          : m.folder === folder,
      );
    if (folder === "Starred")
      return Object.values(mail)
        .flat()
        .filter(
          (m) => m.starred && activeAccounts.some((a) => a.id === m.accountId),
        );
    return activeAccounts.flatMap((a) => {
      const tag = key(a.id, actualFolder(a, folder));
      const listed = mail[tag] || [];
      const found = serverSearch?.found[tag];
      if (!found?.length) return listed;
      const ids = new Set(listed.map((item) => item.id));
      return [...listed, ...found.filter((item) => !ids.has(item.id))];
    });
  }, [folder, drafts, showDemo, demo, mail, activeAccounts, folders, serverSearch]);
  const searchableAccounts =
    desktop && view === "mail" && !["Drafts", "Outbox", "Starred"].includes(folder)
      ? activeAccounts.map((account) => account.id).join("\n")
      : "";
  const searchServer = useEffectEvent(async (text: string, current: () => boolean) => {
    setServerSearch({ text, found: {}, status: "searching", limited: false });
    let failed = false;
    await Promise.all(
      activeAccounts.map(async (account) => {
        // Finish one search per account before the next, so typing does not queue many.
        const previous = searchQueue.current.get(account.id);
        const job = (async () => {
          await previous;
          const target = actualFolder(account, folder);
          if (!current() || !desktop || !target) return;
          try {
            const { messages, total } = await desktop.core<{
              messages: Message[];
              total: number;
            }>("search", account.id, { folder: target, query: text });
            if (!current()) return;
            const found = messages.map((item) => ({ ...item, accountId: account.id }));
            setServerSearch(
              (state) =>
                state && {
                  ...state,
                  found: { ...state.found, [key(account.id, target)]: found },
                  limited: state.limited || total > messages.length,
                },
            );
          } catch {
            failed = true;
          }
        })();
        searchQueue.current.set(account.id, job);
        await job;
      }),
    );
    if (current())
      setServerSearch((state) => state && { ...state, status: failed ? "failed" : "done" });
  });
  const searchText = query.trim();
  useEffect(() => {
    setServerSearch(null);
    if (!searchableAccounts || searchText.length < 2) return;
    let active = true;
    const timer = setTimeout(() => void searchServer(searchText, () => active), 600);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchText, searchableAccounts, folder]);
  const visible = useMemo(() => {
    const needle = deferredQuery.toLowerCase().trim();
    const matched = new Set(
      serverSearch?.text.toLowerCase() === needle
        ? Object.values(serverSearch.found).flatMap((items) => items.map((item) => item.id))
        : [],
    );
    return base
      .filter(
        (m) =>
          (filter !== "Unread" || !m.read) &&
          (!needle ||
            matched.has(m.id) ||
            `${m.subject} ${m.from} ${m.address} ${m.to?.join(" ") ?? ""} ${m.body}`
              .toLowerCase()
              .includes(needle)),
      )
      .sort((a, b) => compareMessages(a, b, messageSort));
  }, [base, deferredQuery, filter, messageSort, serverSearch]);
  const pickedMessages = useMemo(
    () => visible.filter((item) => picked.has(item.id)),
    [visible, picked],
  );
  useEffect(() => {
    setPicked(new Set());
    pickAnchor.current = null;
  }, [folder, accountId, filter, view, deferredQuery]);
  const [page, setPage] = useState(0);
  const maxPage = Math.max(0, Math.ceil(visible.length / 50) - 1);
  const currentPage = Math.min(page, maxPage);
  const rows = visible.slice(currentPage * 50, currentPage * 50 + 50);
  const showingInbox = view === "mail" && folder !== "Outbox";
  const wideInbox = showingInbox && mailLayout === "wide";
  const deskInbox = showingInbox && mailLayout === "desk";
  const deskToolbar = deskInbox && !narrowSidebar;
  const message = selected
    ? (base.find((item) => item.id === selected) ?? null)
    : (rows[0] ?? null);
  const needsMessageContent = Boolean(
    message?.truncated ||
      (!message?.inlineImages &&
        (message?.inlineImagesCached || /cid:/i.test(message?.html || ""))),
  );
  const isSample = message?.id === "sample-1";
  const invitation = useMemo(
    () => parseInvitation(message?.calendar),
    [message?.calendar],
  );
  const messageAccount = accounts.find(
    (account) => account.id === message?.accountId,
  );
  const recipientAddresses = message?.to ?? [];
  const copiedAddresses = message?.cc ?? [];
  const mailboxAddress = messageAccount?.email;
  const showMailbox = Boolean(
    mailboxAddress &&
    ![message?.address, ...recipientAddresses, ...copiedAddresses].some(
      (address) => address?.toLowerCase() === mailboxAddress.toLowerCase(),
    ),
  );
  const inviteForMe =
    !!messageAccount &&
    invitation?.attendees.some(
      (attendee) => attendee.email === messageAccount.email.toLowerCase(),
    );
  const recorded =
    invitation &&
    localItems.find(
      (item) =>
        item.meeting?.uid === invitation.uid &&
        item.meeting.organizer === invitation.organizer &&
        item.meeting.accountId === messageAccount?.id,
    )?.meeting;

  function feedback(value: string) {
    setToast(value);
  }
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 4800);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    persist("theme", theme);
    void desktop?.theme(theme).catch(() => {});
  }, [theme]);
  useEffect(() => {
    persist("composerFontSize", defaultFontSize);
  }, [defaultFontSize]);
  useEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-custom-accent", Boolean(accentColor));
    if (accentColor) root.style.setProperty("--custom-accent", accentColor);
    else root.style.removeProperty("--custom-accent");
    persist("accentColor", accentColor);
  }, [accentColor]);
  useEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-custom-background", Boolean(backgroundColor));
    if (backgroundColor) root.style.setProperty("--custom-background", backgroundColor);
    else root.style.removeProperty("--custom-background");
    persist("backgroundColor", backgroundColor);
  }, [backgroundColor]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (titleBarColor) {
      root.dataset.customTitleBar = schemeFor(titleBarColor);
      root.style.setProperty("--custom-title-bar", titleBarColor);
    } else {
      delete root.dataset.customTitleBar;
      root.style.removeProperty("--custom-title-bar");
    }
    persist("titleBarColor", titleBarColor);
  }, [titleBarColor]);
  useEffect(() => {
    persist("notifications", notifications);
  }, [notifications]);
  useEffect(() => {
    persist("loadRemoteImages", loadRemoteImages);
  }, [loadRemoteImages]);
  useEffect(() => {
    persist("demo", demo);
  }, [demo]);
  useEffect(() => {
    persist("demoEnabled", demoEnabled);
  }, [demoEnabled]);
  useEffect(() => {
    persist("items", localItems);
  }, [localItems]);
  useEffect(() => {
    try {
      persist("remoteItems", remoteItems);
      persist("collections", collections);
    } catch {
      feedback("The offline organizer cache is full.");
    }
  }, [remoteItems, collections]);
  useEffect(() => {
    void loadDrafts().then(
      (saved) => {
        setDrafts((current) => mergeDrafts(saved, current));
        setDraftsLoaded(true);
      },
      () => feedback("Saved drafts could not be opened. Restart Hajjaj Mail to try again."),
    );
  }, []);
  useEffect(() => {
    if (!draftsLoaded) return;
    void saveDrafts(drafts).catch(() =>
      feedback("This draft could not be saved. It is available until you close the app."),
    );
  }, [drafts, draftsLoaded]);
  // Keep a copy of the open message so a crash or restart does not lose it.
  useEffect(() => {
    if (!draft || busy || !hasContent(draft)) return;
    const timer = setTimeout(() => storeDraft(draftId, draft), 1500);
    return () => clearTimeout(timer);
  }, [draft, draftId, busy]);
  useEffect(() => {
    void desktop?.unread(trayUnread).catch(() => {});
  }, [trayUnread]);
  useEffect(() => {
    void desktop
      ?.accounts()
      .then(setAccounts)
      .catch((reason) => feedback(describeError(reason)));
  }, []);
  useEffect(() => {
    if (!notifications || !desktop) return;
    function remind() {
      const sent = stored<Record<string, string>>("reminders", {});
      const now = new Date();
      const today = dayKey(now);
      const due = [
        ...allItems.filter((item) => item.kind === "tasks"),
        ...calendarOccurrences(allItems, today, today),
      ];
      for (const item of due) {
        if (
          item.kind === "contacts" ||
          item.done ||
          !item.date ||
          sent[item.id] === item.date
        )
          continue;
        if (
          item.date.slice(0, 10) !== dayKey(now) ||
          (item.date.includes("T") &&
            new Date(item.date).getTime() > now.getTime())
        )
          continue;
        if (["event-1", "task-1"].includes(item.id)) continue;
        sent[item.id] = item.date;
        void desktop
          ?.notify(
            item.kind === "tasks" ? "Task due" : "Calendar reminder",
            item.title,
          )
          .catch(() => {});
      }
      persist("reminders", sent);
    }
    remind();
    const interval = setInterval(remind, 30_000);
    return () => clearInterval(interval);
  }, [allItems, notifications]);

  function refreshFolder(
    account: Account, name: string, announce: boolean,
    { manual = false, label = name } = {},
  ) {
    if (!desktop || !name) return Promise.resolve();
    const cacheKey = key(account.id, name);
    const inProgress = folderRefreshes.current.get(cacheKey);
    if (inProgress) return inProgress;

    const apply = (messages: Message[]) => setMail((current) => {
      const images = new Map((current[cacheKey] || []).map((m) => [m.id, m.inlineImages]));
      return {
        ...current,
        [cacheKey]: messages.map((m) => ({
          ...m,
          accountId: account.id,
          inlineImages: m.inlineImages ?? (m.inlineImagesCached ? images.get(m.id) : undefined),
        })),
      };
    });
    const track = (messages: Message[]) => setSeenMail((current) => {
      const seen = trackMail(messages, current[cacheKey],
        (id) => movedMessages.current.has(key(cacheKey, id)));
      return seen === current[cacheKey] ? current : { ...current, [cacheKey]: seen };
    });
    const refresh = (async () => {
      if (!newestFolderMail.current.has(cacheKey)) {
        const cached = await desktop.core<Message[]>("cache", account.id, { folder: name });
        apply(cached);
        if (cached.length) track(cached);
      }
      const refreshed = await desktop.core<Message[]>("sync", account.id, {
        folder: name,
        limit: downloadLimits.current.get(cacheKey),
        manual,
      });
      apply(refreshed);
      track(refreshed);
      notifyFolderMail(cacheKey, account, name, refreshed, announce, label);
    })().finally(() => folderRefreshes.current.delete(cacheKey));
    folderRefreshes.current.set(cacheKey, refresh);
    return refresh;
  }

  function notifyFolderMail(
    cacheKey: string, account: Account, name: string, messages: Message[], announce: boolean,
    label = name,
  ) {
    const previous = newestFolderMail.current.get(cacheKey);
    const newest = messages.reduce<Message | undefined>(
      (latest, item) => (item.uid ?? 0) > (latest?.uid ?? 0) ? item : latest,
      undefined,
    );
    const generation = newest?.id.slice(0, newest.id.lastIndexOf(":")) ?? previous?.generation;
    const sameGeneration = !previous?.generation || generation === previous.generation;
    newestFolderMail.current.set(cacheKey, {
      generation,
      uid: Math.max(newest?.uid ?? 0, sameGeneration ? previous?.uid ?? 0 : 0),
    });
    if (!desktop || !announce || !notifications || !previous || !sameGeneration) return;
    const unseen = messages.filter((item) => {
      if (item.read || (item.uid ?? 0) <= previous.uid) return false;
      if (!item.messageId) return true;
      const identifier = key(account.id, item.messageId);
      if (recentNotifications.current.has(identifier)) return false;
      recentNotifications.current.add(identifier);
      if (recentNotifications.current.size > 1024) {
        const oldest = recentNotifications.current.values().next().value;
        if (oldest) recentNotifications.current.delete(oldest);
      }
      return true;
    });
    const item = unseen[0];
    if (!item) return;
    const title = name !== "INBOX" ? `New mail in ${label}`
      : unseen.length === 1 ? "New mail" : `${unseen.length} new messages`;
    void desktop.notify(title, `${item.from || item.address}: ${item.subject}`, {
      accountId: account.id, folder: name, id: item.id,
    }).catch(() => {});
  }

  async function syncAccountFolders(account: Account, manual: boolean) {
    if (!desktop) return;
    const failures: unknown[] = [];
    await refreshFolder(account, "INBOX", true, { manual })
      .catch((reason) => failures.push(reason));
    const remote = await desktop.core<Folder[]>("folders", account.id, { checkStatus: true });
    const listing = remote.map(({ name, label, delimiter, attributes }) => ({ name, label, delimiter, attributes }));
    setFolders((current) =>
      JSON.stringify(current[account.id]) === JSON.stringify(listing)
        ? current
        : { ...current, [account.id]: listing },
    );
    const openFolder = actualFolder(account, folder);
    for (const entry of remote) {
      if (!selectableFolder(entry) || entry.name.toUpperCase() === "INBOX") continue;
      const tag = key(account.id, entry.name);
      const state = entry.syncState?.join(":");
      const checkpoint = folderCheckpoints.current.get(tag);
      if (!manual && entry.name !== openFolder && state && checkpoint?.state === state &&
          Date.now() - checkpoint.refreshedAt < folderFullRefreshInterval) continue;
      try {
        await refreshFolder(account, entry.name, receivesMail(entry), { label: folderLabel(entry) });
        if (state) folderCheckpoints.current.set(tag, { state, refreshedAt: Date.now() });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
  }

  /** Fetches announced mail right away, without waiting for a sync of other folders or accounts. */
  async function fetchPushedMail(account: Account, name: string) {
    const entry = folders[account.id]?.find((item) => item.name === name);
    const inbox = name === "INBOX";
    // Drafts, trash and similar folders can wait for the regular sync unless they are open.
    if (!inbox && !(entry && receivesMail(entry)) && name !== actualFolder(account, folder)) return;
    const waiting = pushedFolders.current;
    const tag = key(account.id, name);
    const running = waiting.has(tag);
    waiting.set(tag, true);
    if (running) return;
    try {
      while (waiting.get(tag)) {
        // A refresh that is already running may have looked before this mail arrived.
        await folderRefreshes.current.get(tag)?.catch(() => {});
        waiting.set(tag, false);
        await refreshFolder(account, name, inbox || (!!entry && receivesMail(entry)),
          { label: entry && folderLabel(entry) });
      }
    } catch (reason) {
      setStatus(describeError(reason));
    } finally {
      waiting.delete(tag);
    }
  }
  // Names the folders that most deserve a connection of their own: the open one,
  // then those with the newest mail.
  const watchedFolders = useMemo(() => JSON.stringify(
    accounts.map((account) => {
      const open = actualFolder(account, folder);
      const newest = (name: string) =>
        name === open
          ? Infinity
          : Math.max(0, ...(mail[key(account.id, name)] ?? []).map((item) => Date.parse(item.date) || 0));
      return [
        account.id,
        (folders[account.id] ?? [])
          .filter((entry) =>
            entry.name.toUpperCase() !== "INBOX" && selectableFolder(entry) && receivesMail(entry))
          .map((entry) => ({ name: entry.name, date: newest(entry.name) }))
          .sort((a, b) => b.date - a.date)
          .slice(0, 3)
          .map((entry) => entry.name),
      ] as const;
    }),
  ), [accounts, folders, folder, mail]);
  useEffect(() => {
    // Wait a little, so that browsing through folders does not reconnect each time.
    const timer = setTimeout(() => {
      for (const [id, names] of JSON.parse(watchedFolders) as [string, string[]][])
        void desktop?.watchFolders(id, names).catch(() => {});
    }, 5000);
    return () => clearTimeout(timer);
  }, [watchedFolders]);

  async function sync(manual = false, openFolderOnly = false) {
    if (!desktop || !accounts.length) {
      if (manual) feedback("Connect an account to sync mail");
      return;
    }
    if (mailSyncLock.current) return;
    mailSyncLock.current = true;
    setSyncing(true);
    try {
      const tasks = openFolderOnly
        ? activeAccounts.map((account) => refreshFolder(account, actualFolder(account, folder), false, { manual }))
        : accounts.map((account) => syncAccountFolders(account, manual));
      const results = await Promise.allSettled(tasks);
      const failure = results.find((result) => result.status === "rejected");
      setStatus(failure ? describeError(failure.reason) : "");
      if (manual)
        feedback(
          failure ? describeError(failure.reason) : "Mail is up to date",
        );
    } finally {
      mailSyncLock.current = false;
      setSyncing(false);
    }
  }
  const syncInBackground = useEffectEvent(() => void sync());
  useEffect(() => {
    if (!accounts.length) return;
    syncInBackground();
    const interval = setInterval(syncInBackground, folderSyncInterval);
    return () => clearInterval(interval);
  }, [accounts]);
  useEffect(() => {
    if (folder === "INBOX" || folder === "Starred" || folder === "Drafts")
      return;
    for (const account of activeAccounts) {
      const name = actualFolder(account, folder);
      if (name)
        void refreshFolder(account, name, false).catch((reason) =>
          setStatus(describeError(reason)),
        );
    }
  }, [folder, activeAccounts, folders]);

  async function loadOlder() {
    if (syncing || showDemo) return;
    for (const account of activeAccounts) {
      const name = actualFolder(account, folder);
      if (!name) continue;
      const tag = key(account.id, name);
      downloadLimits.current.set(
        tag,
        Math.min(500, (downloadLimits.current.get(tag) || 100) + 100),
      );
    }
    await sync(true, true);
  }

  async function syncOrganizer() {
    const service = view === "mail" ? undefined : view;
    const hasGoogle = accounts.some(
      (account) => service && account.googleServices?.[service],
    );
    if (service === "calendar" && calendarLinks.collections.length) {
      await Promise.all([
        calendarLinks.refresh(),
        ...(hasGoogle ? [google.sync(service)] : []),
        ...(accounts.some(hasDav) ? [syncDav()] : []),
      ]);
      return;
    }
    if (hasGoogle) {
      await Promise.all([
        google.sync(service),
        ...(accounts.some(hasDav) ? [syncDav()] : []),
      ]);
      return;
    }
    if (
      !accounts.some(hasDav) &&
      accounts.some((account) => account.provider === "gmail")
    ) {
      feedback(
        "Reconnect Gmail in Settings to grant access to this Google service.",
      );
      return;
    }
    await syncDav();
  }

  function syncDav(
    ignoredKeys = hiddenResources,
    targets = accounts,
    report = true,
  ) {
    const bridge = desktop;
    const requests = targets.flatMap((account) => {
      const endpoints = new Map<string, DavKind[]>();
      for (const kind of davKinds) {
        const url = davEndpoint(account, kind);
        if (url) endpoints.set(url, [...(endpoints.get(url) ?? []), kind]);
      }
      return Array.from(endpoints.values(), (kinds) => ({ account, kinds }));
    });
    if (!bridge || !requests.length) {
      if (report) feedback("Add a DAV URL in account settings");
      return Promise.resolve();
    }
    const work = davSyncQueue.current.then(async () => {
      setDavSyncing(true);
      try {
        const results = await Promise.allSettled(
          requests.map(async ({ account, kinds }) => {
            const available = (
              await bridge.core<Omit<Collection, "accountId">[]>(
                "dav_list",
                account.id,
                {
                  davKind: kinds[0],
                },
              )
            )
              .filter((collection) => kinds.includes(davKind(collection.kind)))
              .map((collection) => ({ ...collection, accountId: account.id }));
            const fetched = (
              await Promise.all(
                available
                  .filter((collection) =>
                    (["calendar", "contacts", "tasks"] as const).some(
                      (kind) =>
                        collectionSupports(collection, kind) &&
                        !ignoredKeys[kind].includes(collectionKey(collection)),
                    ),
                  )
                  .map(async (collection) =>
                    (
                      await bridge.core<RemoteItem[]>("dav_read", account.id, {
                        collection: collection.url,
                        davKind: davKind(collection.kind),
                      })
                    )
                      .map((item) => readItem(item, collection))
                      .filter((item): item is Item => !!item),
                  ),
              )
            ).flat();
            const sameEndpoint = (collection?: Collection) =>
              collection?.accountId === account.id &&
              kinds.includes(davKind(collection.kind));
            setCollections((current) => [
              ...current.filter((collection) => !sameEndpoint(collection)),
              ...available,
            ]);
            setRemoteItems((current) => [
              ...current.filter((item) => !sameEndpoint(item.collection)),
              ...fetched,
            ]);
            return available.length;
          }),
        );
        if (report) {
          const failed = results.find((result) => result.status === "rejected");
          feedback(
            failed
              ? describeError(failed.reason)
              : results.some(
                    (result) =>
                      result.status === "fulfilled" && result.value > 0,
                  )
                ? "Collections are up to date"
                : "No calendars or address books were found",
          );
        }
      } finally {
        setDavSyncing(false);
      }
    });
    davSyncQueue.current = work.catch(() => {});
    return work;
  }
  function addItem(date?: string, source?: Message) {
    const kind = source ? "tasks" : view === "mail" ? "tasks" : view;
    setEditItem({
      id: crypto.randomUUID(),
      kind,
      title: source ? `Follow up: ${source.subject}` : "",
      email: "",
      end: "",
      date: date ? date + "T09:00" : "",
      detail: source ? `From ${source.from}\n${source.preview}` : "",
      location: "",
      done: false,
    });
    setMore(false);
  }
  async function scheduleEvent(item: Item, previous?: Item, cancel = false) {
    const prior = previous?.meeting;
    const guests = cancel ? [] : guestAddresses(item.guests || "");
    if (!guests.length && !prior?.attendees.length) return item;
    if (item.collection)
      throw new Error("Save this event on this device to email invitations.");
    if (!desktop || !item.date)
      throw new Error("A sending account and event start are required.");
    const sender = accounts.find(
      (account) =>
        account.id ===
        (prior?.accountId || item.meetingAccount || accounts[0]?.id),
    );
    if (!sender) throw new Error("The event’s sending account is unavailable.");
    const organizer = sender.email.toLowerCase();
    const attendees = guests.filter((guest) => guest !== organizer);
    if (!attendees.length && guests.length && !prior?.attendees.length)
      throw new Error("Add a guest other than the organizing account.");
    const changed =
      !previous ||
      ["title", "date", "end", "location", "detail", "repeat"].some(
        (key) => item[key as keyof Item] !== previous[key as keyof Item],
      ) ||
      attendees.length !== prior?.attendees.length ||
      attendees.some((guest) => !prior?.attendees.includes(guest));
    if (!cancel && !changed) return { ...item, meeting: prior };
    const meeting: Meeting = {
      uid: prior?.uid || item.id,
      organizer,
      attendees,
      accountId: sender.id,
      sequence: prior ? prior.sequence + 1 : 0,
      stamp: Date.now(),
    };
    const removed = (prior?.attendees || []).filter(
      (guest) => !attendees.includes(guest),
    );
    const entries: { id: string; draft: Draft }[] = [];
    if (attendees.length)
      entries.push({
        id: await invitationQueueId("request", meeting.uid, meeting.sequence),
        draft: invitationDraft(item, meeting, "REQUEST", attendees),
      });
    if (removed.length)
      entries.push({
        id: await invitationQueueId("cancel", meeting.uid, meeting.sequence),
        draft: invitationDraft(previous || item, meeting, "CANCEL", removed),
      });
    if (entries.length) {
      await desktop.queueBatch(sender.id, entries);
      feedback(
        cancel ? "Cancellation queued" : "Calendar mail queued in Outbox",
      );
    }
    return { ...item, meeting };
  }

  async function handleInvitation(
    invite: Invitation,
    message: Message,
    status?: ResponseStatus,
  ) {
    if (responding) return;
    const account = accounts.find((value) => value.id === message.accountId);
    if (!account || !desktop) return;
    const email = account.email.toLowerCase();
    const sender = message.address.trim().toLowerCase();
    const existing = localItems.find(
      (item) =>
        item.meeting?.uid === invite.uid &&
        item.meeting.organizer === invite.organizer &&
        item.meeting.accountId === account.id,
    );
    setResponding(true);
    try {
      if (invite.method === "REPLY") {
        const response = attendeeResponse(invite, sender);
        if (
          !existing ||
          !existing.meeting ||
          existing.meeting.original ||
          !response ||
          !existing.meeting.attendees.includes(sender) ||
          invite.sequence !== existing.meeting.sequence
        ) {
          throw new Error(
            "This reply does not match the current event and guest list.",
          );
        }
        setLocalItems((items) =>
          items.map((item) =>
            item.id === existing.id && item.meeting
              ? {
                  ...item,
                  meeting: {
                    ...item.meeting,
                    responses: {
                      ...item.meeting.responses,
                      [sender]: response,
                    },
                  },
                }
              : item,
          ),
        );
        feedback("Guest response recorded");
        return;
      }
      if (
        sender !== invite.organizer ||
        !invite.attendees.some((attendee) => attendee.email === email)
      ) {
        throw new Error(
          "The sender or attendee does not match this invitation.",
        );
      }
      const old = existing?.meeting;
      if (
        old &&
        (invite.sequence < old.sequence ||
          (invite.sequence === old.sequence &&
            (invite.stamp < old.stamp ||
              (old.cancelled && invite.method === "REQUEST"))))
      ) {
        throw new Error(
          "A newer update for this event is already on your calendar.",
        );
      }
      if (invite.method === "REQUEST") {
        if (!status || !invite.date)
          throw new Error("This invitation is missing its start time.");
        if (
          !old?.hidden &&
          old?.response === status &&
          old.sequence === invite.sequence &&
          old.stamp === invite.stamp
        )
          return;
        const id = await invitationQueueId(
          "reply",
          invite.uid,
          invite.sequence,
          invite.stamp,
          email,
          status,
          (old?.responseVersion || 0) + 1,
        );
        await desktop.queue(
          id,
          account.id,
          responseDraft(invite, email, status),
        );
      }
      const meeting: Meeting = {
        uid: invite.uid,
        organizer: invite.organizer,
        attendees: invite.attendees.map((attendee) => attendee.email),
        sequence: invite.sequence,
        stamp: invite.stamp,
        accountId: account.id,
        response: status,
        cancelled: invite.method === "CANCEL",
        original: invite.raw,
        responseVersion: (old?.responseVersion || 0) + 1,
      };
      const item: Item = {
        id: existing?.id || crypto.randomUUID(),
        kind: "calendar",
        title: invite.title,
        date: invite.date || existing?.date || "",
        end: invite.end,
        detail: invite.detail,
        location: invite.location,
        repeat: invite.repeat,
        done: false,
        email: "",
        meeting,
      };
      setLocalItems((items) => [
        ...items.filter((value) => value.id !== item.id),
        item,
      ]);
      feedback(
        invite.method === "CANCEL"
          ? "Cancellation applied"
          : "Calendar response queued",
      );
    } catch (reason) {
      feedback(describeError(reason));
    } finally {
      setResponding(false);
    }
  }

  async function saveItem(item: Item) {
    if (!item.title.trim()) throw new Error("Enter a title.");
    if (
      item.kind === "calendar" &&
      item.collection &&
      (item.guests?.trim() || item.meeting)
    ) {
      throw new Error("Save invited events on this device.");
    }
    if (!item.collection) {
      if (item.kind === "calendar") {
        if (item.meeting?.original)
          throw new Error("Respond to this event from its invitation email.");
        item = await scheduleEvent(
          item,
          localItems.find((value) => value.id === item.id),
        );
      }
      setLocalItems((current) => [
        ...current.filter((value) => value.id !== item.id),
        item,
      ]);
      return;
    }
    if (!desktop) throw new Error("Open the desktop app to sync this item.");
    if (item.collection.googleId) {
      await google.save(item);
      return;
    }
    const data = writeItem(item);
    const collection = item.collection;
    const target =
      item.resource?.url ??
      new URL(
        `${item.id}.${item.kind === "contacts" ? "vcf" : "ics"}`,
        collection.url.endsWith("/") ? collection.url : collection.url + "/",
      ).href;
    const response = await desktop.core<{ url: string; etag: string }>(
      "dav_write",
      collection.accountId,
      {
        resource: target,
        davKind: davKind(collection.kind),
        etag: item.resource?.etag,
        data,
        contentType:
          item.kind === "contacts"
            ? "text/vcard; charset=utf-8"
            : "text/calendar; charset=utf-8",
      },
    );
    setRemoteItems((current) => [
      ...current.filter((value) => value.id !== item.id),
      { ...item, id: response.url, resource: { ...response, data } },
    ]);
    if (!response.etag) void syncDav();
  }
  async function removeItem(item: Item) {
    if (item.collection?.googleId) {
      await google.remove(item);
      return;
    }
    if (item.meeting?.original) {
      setLocalItems((items) =>
        items.map((value) =>
          value.id === item.id
            ? { ...item, meeting: { ...item.meeting!, hidden: true } }
            : value,
        ),
      );
      return;
    }
    if (item.meeting?.attendees.length) await scheduleEvent(item, item, true);
    if (item.collection && item.resource) {
      if (!desktop)
        throw new Error("Open the desktop app to delete this item.");
      await desktop.core("dav_delete", item.collection.accountId, {
        resource: item.resource.url,
        davKind: davKind(item.collection.kind),
        etag: item.resource.etag,
      });
      setRemoteItems((current) =>
        current.filter((value) => value.id !== item.id),
      );
    } else
      setLocalItems((current) =>
        current.filter((value) => value.id !== item.id),
      );
  }

  function switchFolder(name: string) {
    setFolder(name);
    setSelected(null);
    setPage(0);
    setNarrowReader(false);
    setView("mail");
    setFilter(name === "INBOX" ? "Unread" : "All");
    setQuery("");
    setMore(false);
  }
  function switchView(next: View) {
    setView(next);
    setQuery("");
    setNarrowReader(false);
    setMore(false);
  }
  function mutateMessages(
    items: Message[],
    update: (m: Message) => Message | null,
  ) {
    const ids = new Set(items.map((item) => item.id));
    const transform = (current: Message[]) =>
      current.flatMap((value) => {
        if (!ids.has(value.id)) return [value];
        const changed = update(value);
        return changed ? [changed] : [];
      });
    if (items.some((item) => !item.accountId)) setDemo(transform);
    const tags = new Set(
      items.flatMap((item) => (item.accountId ? [key(item.accountId, item.folder)] : [])),
    );
    if (!tags.size) return;
    const apply = (current: Record<string, Message[]>) => ({
      ...current,
      ...Object.fromEntries([...tags].map((tag) => [tag, transform(current[tag] || [])])),
    });
    setMail(apply);
    setServerSearch((state) => state && { ...state, found: apply(state.found) });
  }
  const mutateMessage = (item: Message, update: (m: Message) => Message | null) =>
    mutateMessages([item], update);
  /** Runs one server request per account and folder, and marks the messages as busy. */
  async function withMessages(
    items: Message[],
    work: (group: Message[], uids: number[]) => Promise<void>,
  ) {
    const ready = items.filter(
      (item) => item.folder !== "Drafts" && !pendingMessages.current.has(item.id),
    );
    for (const item of ready) pendingMessages.current.add(item.id);
    const groups = new Map<string, Message[]>();
    for (const item of ready) {
      const tag = item.accountId ? key(item.accountId, item.folder) : "";
      groups.set(tag, [...(groups.get(tag) ?? []), item]);
    }
    const failures: unknown[] = [];
    await Promise.all(
      [...groups.values()].map((group) =>
        work(group, group.flatMap((item) => (item.uid ? [item.uid] : [])))
          .catch((reason) => failures.push(reason)),
      ),
    );
    for (const item of ready) pendingMessages.current.delete(item.id);
    if (failures.length) feedback(describeError(failures[0]));
    return ready.length > 0 && !failures.length;
  }
  function setFlag(items: Message[], field: "read" | "starred", enabled: boolean) {
    return withMessages(items, async (group, uids) => {
      const before = new Map(group.map((item) => [item.id, item[field]]));
      mutateMessages(group, (m) => ({ ...m, [field]: enabled }));
      const { accountId, folder } = group[0];
      if (!accountId || !desktop) return;
      try {
        const result = await desktop.core<{ queued: boolean }>("flag", accountId, {
          folder, uids, flag: field, enabled,
        });
        if (result.queued)
          feedback("Change saved. It will sync when the server is reachable.");
      } catch (reason) {
        mutateMessages(group, (m) => ({ ...m, [field]: before.get(m.id) ?? m[field] }));
        throw reason;
      }
    });
  }
  const flag = (item: Message, field: "read" | "starred") =>
    setFlag([item], field, !item[field]);

  /** Takes messages out of the list and opens the next one in the split view. */
  function removeFromView(items: Message[], update: (m: Message) => Message | null) {
    const gone = new Set(items.map((item) => item.id));
    if (message && gone.has(message.id)) {
      const index = visible.findIndex((item) => item.id === message.id);
      const next =
        visible.slice(index + 1).find((item) => !gone.has(item.id)) ??
        visible.slice(0, Math.max(index, 0)).reverse().find((item) => !gone.has(item.id));
      setSelected(wideInbox ? null : next?.id ?? null);
      setNarrowReader(false);
    }
    mutateMessages(items, update);
    setPicked((current) => new Set([...current].filter((id) => !gone.has(id))));
  }
  async function move(
    items: Message[],
    destination: string,
    { done = `Moved to ${folderTitle(destination)}`, target: chosen = "" } = {},
  ) {
    const moved = await withMessages(items, async (group, uids) => {
      const { accountId, folder: source } = group[0];
      if (!accountId) {
        removeFromView(group, (m) => ({ ...m, folder: destination }));
        return;
      }
      const account = accounts.find((a) => a.id === accountId);
      const target = chosen || (account && actualFolder(account, destination));
      if (!target || !desktop)
        throw new Error(
          `No ${folderTitle(destination).toLowerCase()} folder was found on this account`,
        );
      if (target === source) throw new Error("The message is already in this folder.");
      for (const item of group)
        if (item.messageId)
          movedMessages.current.add(key(key(accountId, target), item.messageId));
      await desktop.core("move", accountId, { folder: source, uids, destination: target });
      removeFromView(group, () => null);
      // Refresh the destination on the next background sync.
      folderCheckpoints.current.delete(key(accountId, target));
    });
    if (moved) feedback(done);
  }
  /** Spam or Trash when the message is in one of those folders, otherwise null. */
  function disposal(item: Message) {
    const entry = item.accountId
      ? folders[item.accountId]?.find((value) => value.name === item.folder)
      : { name: item.folder, attributes: [] };
    const special = entry && specialFolder(entry);
    return special === "Spam" || special === "Trash" ? special : null;
  }
  const isSpam = (item: Message) => disposal(item) === "Spam";
  function toggleSpam(items: Message[]) {
    if (!items.length) return;
    void (items.every(isSpam)
      ? move(items, "INBOX", { done: "Marked as not spam and moved to Inbox" })
      : move(items.filter((item) => !isSpam(item)), "Spam", { done: "Marked as spam" }));
  }
  function trash(items: Message[]) {
    if (!items.length) return;
    if (!items.every(disposal)) {
      const kept = items.filter((item) => disposal(item) !== "Trash");
      void move(kept, "Trash");
      return;
    }
    const one = items.length === 1;
    setConfirmation({
      title: one ? "Delete message permanently" : `Delete ${items.length} messages permanently`,
      detail: `${one ? `“${items[0].subject || "(No subject)"}” will be deleted` : "The selected messages will be deleted"} from the mail server. This can’t be undone.`,
      action: "Delete permanently",
      run: async () => {
        const deleted = await withMessages(items, async (group, uids) => {
          const { accountId, folder } = group[0];
          if (accountId) await desktop?.core("delete", accountId, { folder, uids });
          removeFromView(group, () => null);
        });
        if (deleted) feedback(one ? "Message deleted" : "Messages deleted");
      },
    });
  }
  /** Accounts whose folder behind this sidebar entry is Spam or Trash. */
  const disposableTargets = (name: string) =>
    activeAccounts.flatMap((account) => {
      const target = actualFolder(account, name);
      const entry = folders[account.id]?.find((item) => item.name === target);
      const special = entry && specialFolder(entry);
      return special === "Spam" || special === "Trash" ? [{ account, target }] : [];
    });
  const canEmpty = (name: string) =>
    showDemo
      ? (name === "Trash" || name === "Spam") && demo.some((item) => item.folder === name)
      : Boolean(desktop) && disposableTargets(name).length > 0;
  function emptyFolder(name: string) {
    const targets = disposableTargets(name);
    const title = folderTitle(name);
    const owners = targets.map(({ account }) => account.email).join(", ");
    setConfirmation({
      title: `Empty ${title}`,
      detail: `Every message in ${title}${owners && ` for ${owners}`} will be permanently deleted, including messages that aren’t shown here. This can’t be undone.`,
      action: `Empty ${title}`,
      run: async () => {
        if (showDemo) {
          setDemo((current) => current.filter((item) => item.folder !== name));
          feedback(`${title} is empty`);
          return;
        }
        let deleted = 0;
        const failures: string[] = [];
        for (const { account, target } of targets) {
          try {
            const result = await desktop!.core<{ deleted: number }>("empty", account.id, {
              folder: target,
            });
            deleted += result.deleted;
            setMail((current) => ({ ...current, [key(account.id, target)]: [] }));
            setServerSearch(
              (state) =>
                state && { ...state, found: { ...state.found, [key(account.id, target)]: [] } },
            );
          } catch (reason) {
            failures.push(`${account.email}: ${describeError(reason)}`);
          }
        }
        setSelected(null);
        setPicked(new Set());
        if (failures.length) throw new Error(failures.join(" "));
        feedback(
          deleted === 1 ? "1 message deleted" : `${deleted.toLocaleString()} messages deleted`,
        );
      },
    });
  }
  async function markAllRead(name: string) {
    if (showDemo) {
      setDemo((current) =>
        current.map((item) => (item.folder === name ? { ...item, read: true } : item)),
      );
      return;
    }
    const results = await Promise.allSettled(
      activeAccounts.map(async (account) => {
        const target = actualFolder(account, name);
        if (!target || !desktop) return;
        await desktop.core("mark_all_read", account.id, { folder: target });
        const tag = key(account.id, target);
        const apply = (current: Record<string, Message[]>) => ({
          ...current,
          [tag]: (current[tag] || []).map((item) => (item.read ? item : { ...item, read: true })),
        });
        setMail(apply);
        setServerSearch((state) => state && { ...state, found: apply(state.found) });
      }),
    );
    const failed = results.find((result) => result.status === "rejected");
    feedback(failed ? describeError(failed.reason) : `Everything in ${folderTitle(name)} is read`);
  }
  function togglePick(item: Message, range = false) {
    if (item.folder === "Drafts") return;
    const from = visible.findIndex((value) => value.id === pickAnchor.current);
    const to = visible.findIndex((value) => value.id === item.id);
    setPicked((current) => {
      const next = new Set(current);
      if (range && from >= 0 && to >= 0) {
        for (const value of visible.slice(Math.min(from, to), Math.max(from, to) + 1))
          next.add(value.id);
      } else if (!next.delete(item.id)) next.add(item.id);
      return next;
    });
    if (!range || from < 0) pickAnchor.current = item.id;
  }
  /** Folders the messages can move to. They must share one account. */
  function moveTargets(items: Message[]): FolderEntry[] {
    const [first] = items;
    if (!first?.accountId || items.some((item) => item.accountId !== first.accountId)) return [];
    return (folders[first.accountId] ?? []).filter(
      (entry) => selectableFolder(entry) && items.some((item) => item.folder !== entry.name),
    );
  }
  async function expandMessage(item: Message, reload = false) {
    if (!item.accountId || !desktop || pendingBodies.current.has(item.id))
      return;
    pendingBodies.current.add(item.id);
    setBodyStatus((current) => ({ ...current, [item.id]: "loading" }));
    try {
      const location = { folder: item.folder, uid: item.uid };
      if (!reload && item.inlineImagesCached && !item.truncated) {
        const inlineImages = await desktop.core<Record<string, string>>(
          "cache_inline_images", item.accountId, { ...location, messageId: item.id },
        );
        mutateMessage(item, (m) => ({ ...m, inlineImages }));
      } else {
        const full = await desktop.core<
          Pick<Message, "body" | "html" | "files" | "calendar" | "truncated" | "inlineImages" | "unsubscribe">
        >("attachment", item.accountId, location);
        mutateMessage(item, (m) => ({ ...m, ...full, truncated: false }));
      }
      setBodyStatus((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
    } catch (reason) {
      if (reload) feedback(describeError(reason));
      setBodyStatus((current) => ({
        ...current,
        [item.id]: describeError(reason),
      }));
    } finally {
      pendingBodies.current.delete(item.id);
    }
  }
  const loadUnsubscribeHeaders = useEffectEvent((item: Message) => {
    if (!desktop || !item.accountId) return;
    void desktop.core<NonNullable<Message["unsubscribe"]> | null>(
      "unsubscribe_headers", item.accountId, { folder: item.folder, uid: item.uid },
    ).then(
      (unsubscribe) => mutateMessage(item, (current) => ({ ...current, unsubscribe })),
      () => {},
    );
  });
  useEffect(() => {
    if (view === "mail" && (!wideInbox || narrowReader) && message?.uid && message.unsubscribe === undefined)
      loadUnsubscribeHeaders(message);
  }, [view, wideInbox, narrowReader, message?.id, message?.uid, message?.unsubscribe]);
  useEffect(() => {
    const item = message;
    if (view !== "mail" || !needsMessageContent || !item?.accountId) return;
    const media = window.matchMedia("(max-width: 720px)");
    const loadIfVisible = () => {
      if ((!wideInbox && !media.matches) || narrowReader) void expandMessage(item);
    };
    loadIfVisible();
    media.addEventListener("change", loadIfVisible);
    return () => media.removeEventListener("change", loadIfVisible);
  }, [view, wideInbox, narrowReader, message?.id, needsMessageContent]);
  function backToMessages() {
    setNarrowReader(false);
    if (!wideInbox) return;
    requestAnimationFrame(() => {
      const rows = list.current;
      if (!rows) return;
      rows.scrollTop = listScroll.current;
      const visibleTop = rows.getBoundingClientRect().top;
      const restore = rows.querySelector<HTMLButtonElement>('[aria-current="true"]') ??
        Array.from(rows.querySelectorAll<HTMLButtonElement>(".mail-open"))
          .find((button) => button.getBoundingClientRect().bottom > visibleTop);
      (restore ?? rows).focus({ preventScroll: true });
    });
  }
  function openMessage(item: Message) {
    if (item.folder === "Drafts") {
      const saved = drafts.find((value) => value.id === item.id);
      if (saved) {
        if (draft) {
          composerWindow.current?.focus();
          return;
        }
        setSendError("");
        setDraft({
          ...saved.data,
          fontSize: composerFontSize(saved.data.fontSize, defaultFontSize),
        });
        setDraftId(saved.id);
      }
      return;
    }
    if (wideInbox && !narrowReader) {
      listScroll.current = list.current?.scrollTop ?? 0;
      requestAnimationFrame(() => readerBack.current?.focus());
    }
    setSelected(item.id);
    setNarrowReader(true);
    setMore(false);
    if (!item.read) void flag(item, "read");
  }
  function openComposer(data: Partial<Draft> = {}, replaceCurrent = false) {
    if (draft) {
      composerWindow.current?.focus();
      if (!replaceCurrent || busy) return;
      saveDraft(false);
    }
    setSendError("");
    setDraft({
      ...draftBlank,
      fontSize: defaultFontSize,
      accountId: accountId || accounts[0]?.id,
      ...data,
    });
    setDraftId(crypto.randomUUID());
    setMore(false);
  }
  const selectedAccount = accounts.find((account) => account.id === accountId);
  // Folders shown for several accounts together have no single account color.
  const folderAccount = selectedAccount || (accounts.length === 1 ? accounts[0] : undefined);
  const selectedAccountLabel =
    selectedAccount?.name ||
    (accounts.length ? "All accounts" : "Sample workspace");

  function switchAccount(id: string) {
    setAccountId(id);
    switchFolder("INBOX");
  }

  function toggleAccountDropdown(anchor: HTMLButtonElement) {
    if (contextMenu?.label === "Accounts") {
      closeContextMenu();
      return;
    }
    const bounds = anchor.getBoundingClientRect();
    setContextMenu({
      label: "Accounts",
      anchor,
      x: bounds.left,
      y: bounds.bottom + 4,
      toggleAnchor: true,
      actions: [
        {
          label: accounts.length ? "All accounts" : "Sample workspace",
          icon: <Layers size={17} />,
          checked: !accountId,
          run: () => switchAccount(""),
        },
        ...accounts.map((account) => ({
          label: account.name,
          description:
            account.name === account.email ? undefined : account.email,
          icon: (
            <span
              className="account-option-icon"
              style={entityStyle(accountColors.color(account.id))}
            >
              <Avatar name={account.name} size={24} />
            </span>
          ),
          checked: account.id === accountId,
          run: () => switchAccount(account.id),
        })),
        {
          label: "Add account",
          icon: <Plus size={17} />,
          divider: true,
          run: () => setDialog(desktop ? "add-account" : "settings"),
        },
      ],
    });
  }
  function openContext(
    event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>,
    label: string,
    actions: MenuAction[],
  ) {
    const keyboard = "key" in event;
    if (
      keyboard &&
      event.key !== "ContextMenu" &&
      !(event.key === "F10" && event.shiftKey)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    setMore(false);
    const anchor =
      event.target instanceof HTMLElement
        ? (event.target.closest("button") ??
          event.currentTarget.querySelector("button") ??
          event.currentTarget)
        : (event.currentTarget.querySelector("button") ?? event.currentTarget);
    const bounds = anchor.getBoundingClientRect();
    const x = keyboard ? bounds.left + 8 : event.clientX;
    const y = keyboard ? bounds.bottom : event.clientY;
    setContextMenu({ anchor, x, y, label, actions });
  }

  function messageActions(item: Message): MenuAction[] {
    if (item.folder === "Drafts") {
      return [
        {
          label: "Edit draft",
          icon: <PencilLine size={16} />,
          run: () => openMessage(item),
        },
      ];
    }
    return [
      {
        label: "Reply",
        icon: <Reply size={16} />,
        run: () => reply(item, "reply"),
      },
      {
        label: "Reply all",
        icon: <ReplyAll size={16} />,
        run: () => reply(item, "all"),
      },
      {
        label: "Forward",
        icon: <Forward size={16} />,
        run: () => reply(item, "forward"),
      },
      {
        label: item.read ? "Mark as unread" : "Mark as read",
        icon: item.read ? <Mail size={16} /> : <MailOpen size={16} />,
        run: () => void flag(item, "read"),
        divider: true,
      },
      {
        label: item.starred ? "Remove star" : "Star message",
        icon: <Star size={16} />,
        run: () => void flag(item, "starred"),
      },
      {
        label: "Create task",
        icon: <ClipboardPlus size={16} />,
        run: () => addItem(undefined, item),
      },
      ...(item.unsubscribe?.links.length ? [{
        label: "Unsubscribe",
        icon: <MailMinus size={16} />,
        run: () => setUnsubscribeMessage(item),
      }] : []),
      {
        label: "Archive",
        icon: <Archive size={16} />,
        run: () => void move([item], "Archive"),
        divider: true,
      },
      ...(moveTargets([item]).length ? [{
        label: "Move to folder…",
        icon: <FolderInput size={16} />,
        run: () => setMoving([item]),
      }] : []),
      {
        label: isSpam(item) ? "Not spam" : "Mark as spam",
        icon: isSpam(item) ? <ShieldCheck size={16} /> : <OctagonAlert size={16} />,
        run: () => toggleSpam([item]),
      },
      {
        label: "Select",
        icon: <ListChecks size={16} />,
        run: () => togglePick(item),
      },
      {
        label: disposal(item) ? "Delete permanently" : "Move to trash",
        icon: <Trash2 size={16} />,
        run: () => trash([item]),
        danger: true,
        divider: true,
      },
    ];
  }

  async function copyMessageText(value: string, confirmation: string) {
    try {
      if (desktop) await desktop.copyMessageText(value);
      else await navigator.clipboard.writeText(value);
      feedback(confirmation);
    } catch (reason) {
      feedback(describeError(reason));
    }
  }

  function headerAddresses(addresses: string[], item: Message) {
    return addresses.filter(Boolean).map((address, index) => {
      const compose = () =>
        openComposer({ to: address, ...(item.accountId && { accountId: item.accountId }) }, true);
      const actions = [
        { label: "New message", icon: <Mail size={16} />, run: compose },
        {
          label: "Copy address",
          icon: <Copy size={16} />,
          run: () => void copyMessageText(address, "Email address copied"),
        },
      ];
      return (
        <Fragment key={`${index}:${address}`}>
          {index > 0 && ", "}
          <button
            type="button"
            className="message-address"
            onClick={compose}
            onContextMenu={(event) => openContext(event, "Email address", actions)}
            onKeyDown={(event) => openContext(event, "Email address", actions)}
          >
            {address}
          </button>
        </Fragment>
      );
    });
  }

  function openContentMenu(item: Message, menu: MessageContentMenu) {
    const { x, y, anchor, selection, link, reloadDisplay } = menu;
    const actions: MenuAction[] = [];
    if (link) {
      actions.push(
        { label: "Open link", icon: <ExternalLink size={16} />, run: link.open },
        {
          label: "Copy link",
          icon: <Copy size={16} />,
          run: () => void copyMessageText(link.url, "Link copied"),
        },
      );
    }
    if (selection) {
      actions.push({
        label: "Copy text",
        icon: <Copy size={16} />,
        run: () => void copyMessageText(selection, "Text copied"),
      });
    }
    actions.push(
      {
        label: "Reload message",
        icon: <RefreshCw size={16} />,
        divider: actions.length > 0,
        run: () => {
          reloadDisplay();
          void expandMessage(item, true);
        },
      },
      {
        label: "Show message source",
        icon: <CodeXml size={16} />,
        run: () => setMessageSource(item),
      },
      ...messageActions(item).map((action, index) => ({
        ...action,
        divider: action.divider || index === 0,
      })),
    );
    setMore(false);
    setContextMenu({ label: "Message content", anchor, x, y, actions });
  }

  async function refreshNamedFolder(name: string) {
    if (mailSyncLock.current) return;
    mailSyncLock.current = true;
    setSyncing(true);
    try {
      const results = await Promise.allSettled(
        activeAccounts.flatMap((account) => {
          const target = actualFolder(account, name);
          return target ? [refreshFolder(account, target, false, { manual: true })] : [];
        }),
      );
      const failed = results.find((result) => result.status === "rejected");
      feedback(failed ? describeError(failed.reason) : "Folder is up to date");
    } finally {
      mailSyncLock.current = false;
      setSyncing(false);
    }
  }

  function folderActions(name: string): MenuAction[] {
    const virtual = ["Drafts", "Outbox"].includes(name);
    const options: MenuAction[] = [
      {
        label: "Open folder",
        icon: <Inbox size={16} />,
        run: () => switchFolder(name),
      },
    ];
    if (!virtual) {
      options.push({
        label: "Show unread",
        icon: <Mail size={16} />,
        run: () => {
          switchFolder(name);
          setFilter("Unread");
        },
      });
    }
    if (
      !virtual &&
      name !== "Starred" &&
      !syncing &&
      desktop &&
      activeAccounts.some((account) => actualFolder(account, name))
    ) {
      options.push({
        label: "Sync this folder",
        icon: <RefreshCw size={16} />,
        run: () => void refreshNamedFolder(name),
        divider: true,
      });
    }
    if (
      !virtual &&
      name !== "Starred" &&
      (showDemo || activeAccounts.some((account) => actualFolder(account, name)))
    ) {
      options.push({
        label: "Mark all as read",
        icon: <MailOpen size={16} />,
        run: () => void markAllRead(name),
      });
    }
    if (name !== "INBOX" && serverFolders(name).length) {
      const hidden = isHidden(name);
      options.push({
        label: hidden ? "Show in sidebar" : "Hide from sidebar",
        icon: hidden ? <Eye size={16} /> : <EyeOff size={16} />,
        run: () => setFolderHidden(name, !hidden),
        divider: true,
      });
    }
    if (canEmpty(name)) {
      options.push({
        label: `Empty ${folderTitle(name)}…`,
        icon: <Trash2 size={16} />,
        run: () => emptyFolder(name),
        divider: true,
        danger: true,
      });
    }
    return options;
  }

  function reply(item: Message, mode: "reply" | "all" | "forward") {
    const prefix = mode === "forward" ? "Fwd:" : "Re:";
    const recipients =
      mode === "forward"
        ? { to: "", cc: "" }
        : replyRecipients(item, mode, accounts.map((account) => account.email));
    const attribution = `${item.from} wrote:`;
    openComposer({
      accountId: item.accountId,
      ...recipients,
      inReplyTo: mode === "forward" ? undefined : item.messageId,
      references:
        mode !== "forward" && item.messageId
          ? [...(item.references || []), item.messageId]
          : undefined,
      subject: item.subject.toLowerCase().startsWith(prefix.toLowerCase())
        ? item.subject
        : `${prefix} ${item.subject}`,
      body: `\n${attribution}\n${item.body
        .split("\n")
        .map((line) => "> " + line)
        .join("\n")}`,
      html: quotedHtml(attribution, item.html, item.body),
    }, true);
  }
  function storeDraft(id: string, data: Draft) {
    setDrafts((current) => [
      ...current.filter((item) => item.id !== id),
      { id, data, date: new Date().toISOString() },
    ]);
  }
  function saveDraft(announce: boolean) {
    if (!draft || busy) return;
    if (hasContent(draft)) {
      storeDraft(draftId, draft);
      if (announce) feedback("Draft saved");
    }
    setDraft(null);
  }
  async function send() {
    if (!draft || busy) return;
    setSendError("");
    if (!draft.to.trim()) {
      setSendError("Enter a recipient.");
      return;
    }
    const sender = draft.accountId || accounts[0]?.id;
    const signature = draftSignature(draft, accounts);
    const body = [draft.body, signature.text].filter(Boolean).join("\n\n");
    if (!sender || !desktop) {
      if (!showDemo) {
        setSendError("Connect an account to send mail.");
        return;
      }
      setDemo((current) => [
        {
          id: crypto.randomUUID(),
          folder: "Sent",
          from: draft.to,
          address: draft.to,
          subject: draft.subject || "(No subject)",
          date: new Date().toISOString(),
          body,
          html: composedHtml(draft, signature),
          preview: body,
          read: true,
          starred: false,
          files: draft.files.map((f) => f.name),
        },
        ...current,
      ]);
      feedback("Saved in sample Sent folder");
    } else {
      setBusy(true);
      try {
        const embedded = embedSignatureImages(signature.html);
        const html = composedHtml(draft, { ...signature, html: embedded.html });
        await desktop.queue(draftId, sender, { ...draft, html, body, inlineImages: embedded.inlineImages });
        feedback("Message queued in Outbox");
      } catch (reason) {
        setSendError(describeError(reason));
        return;
      } finally {
        setBusy(false);
      }
    }
    setDrafts((current) => current.filter((item) => item.id !== draftId));
    setDraft(null);
  }

  const notificationOpen = useRef(0);
  const openNotifiedMessage = useEffectEvent(
    async (target: MailNotificationTarget) => {
      const request = ++notificationOpen.current;
      const tag = key(target.accountId, target.folder);
      let item = mail[tag]?.find((message) => message.id === target.id);
      if (!item && desktop) {
        try {
          const cached = await desktop.core<Message[]>("cache", target.accountId, {
            folder: target.folder,
          });
          if (request !== notificationOpen.current) return;
          const found = cached.find((message) => message.id === target.id);
          if (found) {
            const restored = { ...found, accountId: target.accountId };
            item = restored;
            setMail((current) => {
              const messages = current[tag] || [];
              if (messages.some((message) => message.id === restored.id))
                return current;
              return { ...current, [tag]: [...messages, restored] };
            });
          }
        } catch {
          // The account may have been removed after the notification was posted.
        }
      }
      if (request !== notificationOpen.current) return;
      if (!item || !accounts.some((account) => account.id === target.accountId)) {
        feedback("This message is no longer available in its original folder.");
        return;
      }
      setAccountId(target.accountId);
      switchFolder(target.folder);
      openMessage(item);
    },
  );
  async function receiveLinks() {
    try {
      const links = await desktop?.takeLinks();
      if (links?.length) setPendingLinks((pending) => [...pending, ...links]);
    } catch (reason) {
      feedback(describeError(reason));
    }
  }
  const handleDesktopAction = useEffectEvent((action: DesktopAction) => {
    if (action === "compose") openComposer();
    else if (action === "sync") void sync(true);
    else if (action === "links-pending") void receiveLinks();
    else if (action.type === "mail-changed") {
      const account = accounts.find((item) => item.id === action.accountId);
      if (account) void fetchPushedMail(account, action.folder);
    } else if (action.type === "open-message") void openNotifiedMessage(action.target);
  });
  useEffect(() => {
    const unsubscribe = desktop?.onAction((action) => handleDesktopAction(action));
    handleDesktopAction("links-pending");
    return unsubscribe;
  }, []);
  const openLink = useEffectEvent((url: string) => {
    try {
      if (isCalendarLink(url) || isCalendarFile(url)) setOpenedCalendarLink(url);
      else openComposer(draftFromMailto(url), true);
    } catch (reason) {
      feedback(describeError(reason));
    }
  });
  useEffect(() => {
    if (busy || !pendingLinks.length) return;
    openLink(pendingLinks[0]);
    setPendingLinks((pending) => pending.slice(1));
  }, [busy, pendingLinks]);
  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;
      const pressed = event.key.toLowerCase();
      const typing =
        event.target instanceof HTMLElement &&
        (["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName) ||
          event.target.isContentEditable);
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      if (dialog || editItem || unsubscribeMessage || confirmation || moving || (draft && !composerWindow.current)) return;
      if (modifier && pressed === "k") {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
        return;
      }
      if (modifier && pressed === "n") {
        event.preventDefault();
        if (view === "mail") openComposer();
        else addItem(view === "calendar" ? dayKey() : undefined);
        return;
      }
      if (modifier && /^[1-4]$/.test(pressed)) {
        event.preventDefault();
        switchView(primary[Number(pressed) - 1].id);
        return;
      }
      if (modifier && pressed === ",") {
        event.preventDefault();
        setDialog("settings");
        return;
      }
      if (modifier && event.shiftKey && pressed === "r") {
        event.preventDefault();
        void (view === "mail" ? sync(true) : syncOrganizer());
        return;
      }
      if (modifier && pressed === "a" && !typing && view === "mail" &&
          folder !== "Outbox" && folder !== "Drafts") {
        event.preventDefault();
        setPicked(new Set(visible.map((item) => item.id)));
        return;
      }
      if (pressed === "escape") {
        if (picked.size) setPicked(new Set());
        else if (wideInbox && narrowReader && !more) {
          backToMessages();
        } else if (query) {
          setQuery("");
          search.current?.blur();
        } else if (more) setMore(false);
        else backToMessages();
        return;
      }
      if (
        typing ||
        modifier ||
        (event.target instanceof HTMLButtonElement && pressed === "enter")
      )
        return;
      if (pressed === "?") {
        event.preventDefault();
        setDialog("help");
        return;
      }
      if (view !== "mail" || folder === "Outbox") return;
      const index = visible.findIndex((m) => m.id === message?.id);
      if (
        ["j", "k", "arrowdown", "arrowup"].includes(pressed) &&
        visible.length
      ) {
        event.preventDefault();
        const next = Math.max(
          0,
          Math.min(
            visible.length - 1,
            index + (["j", "arrowdown"].includes(pressed) ? 1 : -1),
          ),
        );
        setSelected(visible[next].id);
        setPage(Math.floor(next / 50));
        requestAnimationFrame(() => {
          if (wideInbox && narrowReader) return;
          const row = list.current?.querySelector<HTMLElement>("[aria-current=true]");
          row?.scrollIntoView({ block: "nearest" });
          if (wideInbox) row?.focus({ preventScroll: true });
        });
      } else if (message) {
        if (pressed === "enter") {
          event.preventDefault();
          openMessage(message);
        } else if (message.folder !== "Drafts") {
          if (["r", "a", "f"].includes(pressed))
            reply(
              message,
              pressed === "r" ? "reply" : pressed === "a" ? "all" : "forward",
            );
          const targets = pickedMessages.length ? pickedMessages : [message];
          if (pressed === "s")
            void setFlag(targets, "starred", !targets.every((item) => item.starred));
          if (pressed === "u")
            void setFlag(targets, "read", !targets.every((item) => item.read));
          if (pressed === "e") void move(targets, "Archive");
          if (pressed === "delete") trash(targets);
          if (pressed === "!") toggleSpam(targets);
          if (pressed === "x") togglePick(message);
          if (pressed === "v" && moveTargets(targets).length) setMoving(targets);
        }
      }
    };
    window.addEventListener("keydown", focus);
    return () => window.removeEventListener("keydown", focus);
  });
  const otherFolders = Array.from(
    new Set(
      activeAccounts.flatMap((a) =>
        (folders[a.id] || [])
          .filter(selectableFolder)
          .map((f) => f.name),
      ),
    ),
  ).filter(
    (name) =>
      !canonical.some((c) => c.toLowerCase() === name.toLowerCase()) &&
      !activeAccounts.some((a) =>
        canonical.some((c) => actualFolder(a, c) === name),
      ),
  );

  const folderEntries = [...canonical, ...otherFolders].map((name) => ({
    name,
    fresh: newInFolder(name),
    hidden: isHidden(name),
  }));
  const concealed = folderEntries.filter(
    ({ name, fresh, hidden }) => hidden && !fresh && !(view === "mail" && folder === name),
  );
  const listedFolders = revealHidden
    ? folderEntries
    : folderEntries.filter((entry) => !concealed.includes(entry));
  const firstOther = listedFolders.find(({ name }) => otherFolders.includes(name))?.name;

  function controlWindow(action: TitleBarAction) {
    void desktop?.titleBarAction(action).catch((reason) => feedback(describeError(reason)));
  }

  const readerActions = message && message.folder !== "Drafts" && (
    <div className="reader-actions">
      <Tool
        label="Reply (R)"
        text="Reply"
        shortcut="R"
        onClick={() => reply(message, "reply")}
      >
        <Reply size={17} />
      </Tool>
      <Tool
        label="Reply all (A)"
        text="Reply all"
        shortcut="A"
        onClick={() => reply(message, "all")}
      >
        <ReplyAll size={17} />
      </Tool>
      <Tool
        label="Forward (F)"
        text="Forward"
        shortcut="F"
        onClick={() => reply(message, "forward")}
      >
        <Forward size={17} />
      </Tool>
      <div className="toolbar-rule" />

      <Tool
        label="Archive (E)"
        text="Archive"
        onClick={() => void move([message], "Archive")}
      >
        <Archive size={17} />
      </Tool>
      <Tool
        label={isSpam(message) ? "Not spam (!)" : "Mark as spam (!)"}
        text={isSpam(message) ? "Not spam" : "Spam"}
        onClick={() => toggleSpam([message])}
      >
        {isSpam(message) ? <ShieldCheck size={17} /> : <OctagonAlert size={17} />}
      </Tool>
      <Tool
        label={disposal(message) ? "Delete permanently (Delete)" : "Move to trash (Delete)"}
        text="Delete"
        onClick={() => trash([message])}
      >
        <Trash2 size={17} />
      </Tool>
      <Tool
        label={
          message.read
            ? "Mark as unread (U)"
            : "Mark as read (U)"
        }
        onClick={() => void flag(message, "read")}
      >
        {message.read ? (
          <Mail size={17} />
        ) : (
          <MailOpen size={17} />
        )}
      </Tool>
      <div className="toolbar-rule" />
      <Tool
        label={
          message.starred ? "Remove star (S)" : "Star (S)"
        }
        active={message.starred}
        onClick={() => void flag(message, "starred")}
      >
        <Star
          size={17}
          fill={message.starred ? "currentColor" : "none"}
        />
      </Tool>
      <div className="more-holder">
        <Tool
          label="More message actions"
          onClick={() => setMore(!more)}
        >
          <Ellipsis size={21} />
        </Tool>
        {more && (
          <div className="popover">
            <button
              onClick={() => addItem(undefined, message)}
            >
              <ClipboardPlus size={17} />
              Create task
            </button>
          </div>
        )}
      </div>
    </div>
  );

  const workspaces = (
    <>
      <nav
        className={thunderbird ? "spaces" : `workspaces${workspaceIconsOnly ? " icons-only" : ""}`}
        aria-label="Workspaces"
      >
        {primary.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            className={view === id ? "active" : ""}
            aria-current={view === id ? "page" : undefined}
            onClick={() => switchView(id)}
            title={label}
            aria-label={label}
          >
            <Icon size={22} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <Tool label="Settings" onClick={() => setDialog("settings")}>
        <Settings size={18} />
      </Tool>
    </>
  );
  const accountPicker = (
    <button
      type="button"
      className="account-pick account-selector"
      aria-label={`Switch account, ${selectedAccountLabel}`}
      aria-haspopup="menu"
      aria-expanded={contextMenu?.label === "Accounts"}
      title={`Switch account · ${selectedAccountLabel}`}
      style={
        selectedAccount
          ? entityStyle(accountColors.color(selectedAccount.id))
          : undefined
      }
      onClick={(event) => toggleAccountDropdown(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown") return;
        event.preventDefault();
        if (contextMenu?.label !== "Accounts")
          toggleAccountDropdown(event.currentTarget);
      }}
    >
      {selectedAccount ? (
        <Avatar name={selectedAccount.name} size={24} />
      ) : (
        <Layers size={17} />
      )}
      <span className="account-selector-label">
        {selectedAccountLabel}
      </span>
      {!sidebarCollapsed && <ChevronDown size={14} />}
    </button>
  );
  const composeButton = !deskToolbar && (
    <button className="compose-button" title="Compose" aria-label="Compose" onClick={() => openComposer()}>
      <PencilLine size={18} />
      <span>{thunderbird ? "New message" : "Compose"}</span>
    </button>
  );
  const syncButton = (
    <Tool label="Sync mail" onClick={() => void sync(true)}>
      <RefreshCw size={17} className={syncing ? "spin" : ""} />
    </Tool>
  );

  return (
    <div
      className={`shell ${narrowReader && (!wideInbox || message) ? "reading" : ""}`}
      data-mail-layout={showingInbox ? mailLayout : undefined}
    >
      {thunderbird && <div className="spaces-bar">{workspaces}</div>}
      <header className="topbar" data-title-bar={titleBar?.mode}>
        <button
          className="brand"
          onClick={() => {
            setAccountId("");
            switchFolder("INBOX");
          }}
        >
          <img src={mark} alt="" />
          <span>
            Hajjaj<span className="brand-mail"> Mail</span>
          </span>
        </button>
        <div className="search">
          <Search size={17} />
          <input
            aria-label="Search"
            placeholder={view === "mail" ? "Search mail" : `Search ${view}`}
            value={query}
            ref={search}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
              setSelected(null);
              if (wideInbox) setNarrowReader(false);
            }}
          />
          {query ? (
            <Tool label="Clear search" onClick={() => {
              setQuery("");
              if (wideInbox) setNarrowReader(false);
            }}>
              <X size={14} />
            </Tool>
          ) : (
            <kbd>{mod} K</kbd>
          )}
        </div>
        <div className="top-actions">
          {update && ["ready", "available", "installing"].includes(update.phase) && (
            <button
              type="button"
              className="update-button"
              title={
                update.phase === "available"
                  ? `Download Hajjaj Mail ${update.version}`
                  : `Restart to update to Hajjaj Mail ${update.version}`
              }
              disabled={update.phase === "installing"}
              onClick={() => void installUpdate()}
            >
              {update.phase === "available" ? (
                <Download size={15} />
              ) : (
                <RotateCw size={15} className={update.phase === "installing" ? "spin" : ""} />
              )}
              <span>
                {update.phase === "available"
                  ? "Download update"
                  : update.phase === "installing"
                    ? "Updating…"
                    : "Restart to update"}
              </span>
            </button>
          )}
          {!thunderbird && workspaces}
          {titleBar?.mode === "custom" && (
            <div className="window-controls" role="group" aria-label="Window controls">
              <button
                type="button"
                className="window-control window-minimize"
                title="Minimize window"
                aria-label="Minimize window"
                onClick={() => controlWindow("minimize")}
              >
                <Minus size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="window-control window-maximize"
                title={titleBar.maximized ? "Restore window" : "Maximize window"}
                aria-label={titleBar.maximized ? "Restore window" : "Maximize window"}
                onClick={() => controlWindow("toggle-maximize")}
              >
                {titleBar.maximized ? (
                  <Copy size={13} aria-hidden="true" />
                ) : (
                  <Square size={13} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className="window-control window-close"
                title="Close window"
                aria-label="Close window"
                onClick={() => controlWindow("close")}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </header>
      <div className={`workspace${sidebarCollapsed ? " sidebar-folded" : ""}${deskToolbar ? " desk-command-layout" : ""}`}>
        <aside id="mail-sidebar" className="sidebar" aria-label="Mail folders">
          <div className="sidebar-controls">
            {!thunderbird && accountPicker}
            {thunderbird && !deskToolbar && syncButton}
            {thunderbird && composeButton}
            <button
              type="button"
              className="tool sidebar-toggle"
              title={sidebarToggleLabel}
              aria-label={sidebarToggleLabel}
              aria-expanded={!sidebarCollapsed}
              aria-controls="mail-sidebar"
              onClick={() => setSidebarPreference(!sidebarCollapsed)}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen size={18} />
              ) : (
                <PanelLeftClose size={18} />
              )}
            </button>
          </div>
          {thunderbird ? accountPicker : composeButton}
          <div className="nav-caption">
            <span>Mailbox</span>
          </div>
          <nav
            className={`folder-list${folderAccount ? " account-folders" : ""}`}
            style={folderAccount && entityStyle(accountColors.color(folderAccount.id))}
          >
            {listedFolders.map(({ name, fresh, hidden }) => {
              const Icon = stylesFor(name);
              const title = folderTitle(name);
              const open = view === "mail" && folder === name;
              const unreadCount = unreadInFolder(name);
              const count =
                name === "Outbox" ? outbox.length
                : name === "Drafts" ? drafts.length
                : unreadCount;
              const detail = fresh > 0 ? `${fresh} new` : unreadCount > 0 ? `${unreadCount} unread` : "";
              const showActions = (event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>) =>
                openContext(event, `${title} actions`, folderActions(name));
              return (
                <Fragment key={name}>
                  {name === firstOther && (
                    <div className="nav-caption">
                      <span>Folders</span>
                    </div>
                  )}
                  <button
                    data-folder={name}
                    className={[
                      open && "selected",
                      fresh > 0 && "has-new",
                      hidden && "hidden-folder",
                    ].filter(Boolean).join(" ")}
                    aria-current={open ? "page" : undefined}
                    title={detail ? `${title} (${detail})` : title}
                    aria-label={fresh > 0 ? `${title}, ${detail}` : title}
                    onClick={() => switchFolder(name)}
                    onContextMenu={showActions}
                    onKeyDown={showActions}
                  >
                    <Icon size={17} />
                    <span>{title}</span>
                    {count > 0 && <small>{count}</small>}
                  </button>
                </Fragment>
              );
            })}
            {concealed.length > 0 && (
              <button
                type="button"
                className="hidden-toggle"
                aria-expanded={revealHidden}
                title={revealHidden ? "Collapse hidden folders" : "Show hidden folders"}
                onClick={() => setRevealHidden(!revealHidden)}
              >
                {revealHidden ? <EyeOff size={17} /> : <Eye size={17} />}
                <span>
                  {revealHidden
                    ? "Collapse hidden folders"
                    : `${concealed.length} hidden ${concealed.length === 1 ? "folder" : "folders"}`}
                </span>
              </button>
            )}
          </nav>
          <div className="sidebar-bottom">
            <button
              title="Keyboard shortcuts"
              aria-label="Keyboard shortcuts"
              onClick={() => setDialog("help")}
            >
              <CircleHelp size={18} />
              <span>Keyboard shortcuts</span>
              <kbd>?</kbd>
            </button>
            <button
              title={status || (showDemo ? "Sample workspace" : "Sync mail")}
              aria-label={
                showDemo ? "Open sample workspace settings" : "Sync mail"
              }
              onClick={() =>
                showDemo ? setDialog("settings") : void sync(true)
              }
              className="connection"
            >
              <span className={`status-dot ${status ? "warning" : ""}`} />
              <span>
                {syncing
                  ? "Syncing mail"
                  : status
                    ? "Sync needs attention"
                    : showDemo
                      ? "Sample workspace"
                      : accounts.length
                        ? "Mail connected"
                        : "No accounts"}
              </span>
            </button>
          </div>
        </aside>
        {view === "mail" && folder === "Outbox" ? (
          <Outbox entries={outbox} />
        ) : view !== "mail" ? (
          <Organizer
            key={view}
            kind={view}
            items={allItems}
            edit={setEditItem}
            toggle={(item) =>
              void saveItem({ ...item, done: !item.done }).catch((reason) =>
                feedback(describeError(reason)),
              )
            }
            add={addItem}
            sync={() => void syncOrganizer()}
            syncing={davSyncing || google.syncing || (view === "calendar" && calendarLinks.syncing)}
            query={deferredQuery}
            calendarMonth={calendarMonth}
            setCalendarMonth={setCalendarMonth}
            resources={allCollections.filter((collection) =>
              collectionSupports(collection, view),
            )}
            resourceAccounts={accounts}
            addCalendarLink={() => setOpenedCalendarLink("")}
            removeCalendarLink={(collection) =>
              setConfirmation({
                title: "Remove calendar",
                detail: `“${collection.name}” and its events will no longer be shown. The original calendar is not changed.`,
                action: "Remove",
                run: async () => {
                  await calendarLinks.remove(collection.linkId!);
                  setResourceVisible(collection, "calendar", true);
                },
              })
            }
            calendarColors={calendarColors}
            hiddenResources={hiddenResources[view]}
            setResourceVisible={(collection, visible) =>
              setResourceVisible(collection, view, visible)
            }
            syncIssue={
              google.issue(view) ||
              (view === "calendar" && calendarLinks.issue) ||
              (accounts.some((account) => account.provider === "gmail") &&
              !accounts.some((account) => account.googleServices?.[view])
                ? "Reconnect Gmail in Settings to grant access to this Google service."
                : undefined)
            }
            contactMail={(email) => openComposer({ to: email })}
          />
        ) : (
          <>
            {deskToolbar && (
              <div className="desk-commands" role="group" aria-label="Mail commands">
                <button type="button" className="primary" onClick={() => openComposer()}>
                  <PencilLine size={16} /> New message
                </button>
                <Tool label="Sync mail" onClick={() => void sync(true)}>
                  <RefreshCw size={17} className={syncing ? "spin" : ""} />
                </Tool>
                {readerActions && <span className="toolbar-rule" aria-hidden="true" />}
                {readerActions}
              </div>
            )}
            <section className="message-list">
              <div className="list-head">
                <div className="list-title">
                  <h1>{folderTitle(folder)}</h1>
                  {!deskToolbar && !thunderbird && syncButton}
                </div>
                <div className="list-meta">
                  {visible.length}{" "}
                  {visible.length === 1 ? "message" : "messages"}
                  {selectedFolderUnread > 0 && (
                    <>
                      {" "}
                      <span>·</span> {selectedFolderUnread} unread
                    </>
                  )}
                  {canEmpty(folder) && (
                    <button type="button" className="empty-folder" onClick={() => emptyFolder(folder)}>
                      Empty {folderTitle(folder)}
                    </button>
                  )}
                </div>
              </div>
              {pickedMessages.length > 0 && (
                <div className="pick-bar" role="toolbar" aria-label="Selected messages">
                  <Tool label="Clear selection (Esc)" onClick={() => setPicked(new Set())}>
                    <X size={16} />
                  </Tool>
                  <span aria-live="polite">{pickedMessages.length} selected</span>
                  {pickedMessages.length < visible.length && (
                    <button
                      type="button"
                      className="older"
                      onClick={() => setPicked(new Set(visible.map((item) => item.id)))}
                    >
                      Select all {visible.length}
                    </button>
                  )}
                  <span className="pick-actions">
                    <Tool
                      label={pickedMessages.every((item) => item.read) ? "Mark as unread (U)" : "Mark as read (U)"}
                      onClick={() =>
                        void setFlag(pickedMessages, "read", !pickedMessages.every((item) => item.read))}
                    >
                      {pickedMessages.every((item) => item.read) ? <Mail size={16} /> : <MailOpen size={16} />}
                    </Tool>
                    <Tool label="Archive (E)" onClick={() => void move(pickedMessages, "Archive")}>
                      <Archive size={16} />
                    </Tool>
                    {moveTargets(pickedMessages).length > 0 && (
                      <Tool label="Move to folder (V)" onClick={() => setMoving(pickedMessages)}>
                        <FolderInput size={16} />
                      </Tool>
                    )}
                    <Tool
                      label={pickedMessages.every(isSpam) ? "Not spam (!)" : "Mark as spam (!)"}
                      onClick={() => toggleSpam(pickedMessages)}
                    >
                      {pickedMessages.every(isSpam) ? <ShieldCheck size={16} /> : <OctagonAlert size={16} />}
                    </Tool>
                    <Tool
                      label={pickedMessages.every(disposal) ? "Delete permanently (Delete)" : "Move to trash (Delete)"}
                      onClick={() => trash(pickedMessages)}
                    >
                      <Trash2 size={16} />
                    </Tool>
                  </span>
                </div>
              )}
              <div className="tabs mail-tabs">
                {["All", "Unread"].map((value) => (
                  <button
                    key={value}
                    className={filter === value ? "current" : ""}
                    aria-pressed={filter === value}
                    onClick={() => {
                      setFilter(value);
                      setPage(0);
                      setSelected(null);
                    }}
                  >
                    {value}
                  </button>
                ))}
                {folder !== "Outbox" && (
                  <select
                    className="message-sort"
                    aria-label="Sort messages"
                    title="Sort messages"
                    value={messageSort}
                    onChange={(event) => {
                      const value = event.currentTarget.value as MessageSort;
                      setMessageSort(value);
                      persist("messageSort", value);
                      setPage(0);
                      list.current?.scrollTo(0, 0);
                    }}
                  >
                    {Object.entries(messageSortOptions).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div ref={list} className={`mail-rows${picked.size ? " picking" : ""}`} aria-label="Messages" tabIndex={wideInbox ? -1 : undefined}>
                {rows.length === 0 ? (
                  <Empty
                    title={
                      query
                        ? "No matches"
                        : filter === "Unread"
                          ? "No unread messages"
                          : "Nothing here yet"
                    }
                    detail={
                      query
                        ? serverSearch?.status === "searching"
                          ? "Still searching the mail server…"
                          : "Try a different search."
                        : filter === "Unread"
                          ? "Choose All to see messages you’ve already read."
                          : folder === "Drafts"
                            ? "Saved drafts appear here."
                            : "Messages in this folder will appear here."
                    }
                  />
                ) : (
                  rows.map((item, index) => {
                    const current = message?.id === item.id;
                    const earlier = rows[index - 1];
                    const date = new Date(item.date);
                    const day = groupMessagesByDay && !Number.isNaN(date.getTime())
                      ? dayKey(date)
                      : "";
                    const group =
                      day &&
                      (!earlier || day !== dayKey(new Date(earlier.date)));
                    const groupLabel = group && (
                      day === dayKey()
                        ? "Today"
                        : day === dayKey(new Date(Date.now() - 86_400_000))
                          ? "Yesterday"
                          : date.toLocaleDateString(undefined, {
                              weekday: "long",
                              month: "short",
                              day: "numeric",
                            })
                    );
                    const star = item.folder !== "Drafts" && (
                      <button
                        type="button"
                        className={`row-star ${item.starred ? "starred" : ""}`}
                        title={item.starred ? "Remove star" : "Star message"}
                        aria-label={item.starred ? "Remove star" : "Star message"}
                        aria-pressed={item.starred}
                        onClick={() => void flag(item, "starred")}
                      >
                        <Star size={14} fill={item.starred ? "currentColor" : "none"} />
                      </button>
                    );
                    return (
                      <div className="row-group" key={item.id}>
                        {group && (
                          <div className="group-title">{groupLabel}</div>
                        )}
                        <div
                          className={`mail-row ${current ? "current" : ""} ${!item.read ? "unread" : ""} ${picked.has(item.id) ? "picked" : ""} ${item.accountId ? "from-account" : ""}`}
                          style={
                            item.accountId
                              ? entityStyle(accountColors.color(item.accountId))
                              : undefined
                          }
                          onContextMenu={(event) =>
                            openContext(
                              event,
                              "Message actions",
                              messageActions(item),
                            )
                          }
                          onKeyDown={(event) =>
                            openContext(
                              event,
                              "Message actions",
                              messageActions(item),
                            )
                          }
                        >
                          {item.folder !== "Drafts" && (
                            <input
                              type="checkbox"
                              className="row-pick"
                              aria-label={`Select ${item.subject || "message"}`}
                              checked={picked.has(item.id)}
                              onClick={(event) => togglePick(item, event.shiftKey)}
                              onChange={() => {}}
                            />
                          )}
                          {wideInbox && star}
                          <button
                            className="mail-open"
                            aria-current={current ? "true" : undefined}
                            onClick={(event) => {
                              if (event.ctrlKey || event.metaKey) togglePick(item);
                              else if (event.shiftKey) togglePick(item, true);
                              else openMessage(item);
                            }}
                          >
                            {!wideInbox && <Avatar name={item.from} size={35} />}
                            <span className="mail-summary">
                              <span className="row-top">
                                <strong>
                                  {item.from ||
                                    item.address ||
                                    "Unknown sender"}
                                </strong>
                                <time>{messageTime(item.date)}</time>
                              </span>
                              <span className="row-copy">
                                <span className="row-subject">{item.subject}</span>
                                <span className="row-preview">{item.preview}</span>
                              </span>
                            </span>
                          </button>
                          {!wideInbox && star}
                          {wideInbox && item.folder !== "Drafts" && (
                            <div className="row-quick-actions" role="group" aria-label="Quick message actions">
                              <Tool label={item.read ? "Mark as unread" : "Mark as read"} onClick={() => void flag(item, "read")}>
                                {item.read ? <Mail size={15} /> : <MailOpen size={15} />}
                              </Tool>
                              <Tool label="Archive message" onClick={() => void move([item], "Archive")}>
                                <Archive size={15} />
                              </Tool>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <footer className="list-footer">
                <span>
                  {visible.length
                    ? `${currentPage * 50 + 1}–${Math.min((currentPage + 1) * 50, visible.length)} of ${visible.length}`
                    : "0 messages"}
                </span>
                {query && serverSearch && (serverSearch.status !== "done" || serverSearch.limited) && (
                  <span className="search-status" role="status">
                    {serverSearch.status === "searching"
                      ? "Searching server…"
                      : serverSearch.status === "failed"
                        ? "Couldn’t search server"
                        : "Newest matches only"}
                  </span>
                )}
                {!showDemo &&
                  !query &&
                  !["Starred", "Drafts"].includes(folder) &&
                  activeAccounts.some((account) => {
                    const cacheKey = key(
                      account.id,
                      actualFolder(account, folder),
                    );
                    const limit = downloadLimits.current.get(cacheKey) || 100;
                    return (
                      limit < 500 && (mail[cacheKey]?.length ?? 0) >= limit
                    );
                  }) && (
                    <button
                      className="older"
                      disabled={syncing}
                      onClick={() => void loadOlder()}
                    >
                      Load older
                    </button>
                  )}
                <Tool
                  label="Previous page"
                  disabled={currentPage === 0}
                  onClick={() => {
                    setPage(currentPage - 1);
                    setSelected(null);
                    list.current?.scrollTo(0, 0);
                  }}
                >
                  <ChevronLeft size={17} />
                </Tool>
                <Tool
                  label="Next page"
                  disabled={currentPage === maxPage}
                  onClick={() => {
                    setPage(currentPage + 1);
                    setSelected(null);
                    list.current?.scrollTo(0, 0);
                  }}
                >
                  <ChevronRight size={17} />
                </Tool>
              </footer>
              {!wideInbox && <MessageListDivider />}
            </section>
            <section className="reader" aria-label="Reading pane">
              {message && (!wideInbox || narrowReader) ? (
                <>
                  <div className="reader-toolbar">
                    <div className="reader-nav">
                      <span className="mobile-back">
                        <button
                          ref={readerBack}
                          type="button"
                          className="tool"
                          title="Back to messages"
                          aria-label="Back to messages"
                          onClick={backToMessages}
                        >
                          <ArrowLeft size={20} />
                        </button>
                      </span>
                      <Inbox size={17} />
                      {messageAccount && (
                        <span className="crumb-account">
                          <span title={messageAccount.email}>
                            {messageAccount.name || messageAccount.email}
                          </span>
                          <ChevronRight size={13} />
                        </span>
                      )}
                      <span>{folderTitle(folder)}</span>
                    </div>
                    {!deskToolbar && !thunderbird && readerActions}
                  </div>
                  <div className="reader-scroll" key={message.id}>
                    <article
                      className="letter"
                      onContextMenu={(event) => {
                        if (
                          !window.getSelection()?.toString() &&
                          !(event.target as Element).closest("button, a, input")
                        ) {
                          openContext(
                            event,
                            "Message actions",
                            messageActions(message),
                          );
                        }
                      }}
                    >
                      <header className="letter-head">
                      <h2>{message.subject}</h2>
                      <div className="sender">
                        <Avatar name={message.from} size={47} />
                        <div>
                          <strong>{message.from}</strong>
                          {headerAddresses([message.address], message)}
                          {(recipientAddresses.length > 0 || copiedAddresses.length > 0 || showMailbox) && (
                            <dl className="message-recipients">
                              {recipientAddresses.length > 0 && (
                                <>
                                  <dt>To</dt>
                                  <dd>{headerAddresses(recipientAddresses, message)}</dd>
                                </>
                              )}
                              {copiedAddresses.length > 0 && (
                                <>
                                  <dt>Cc</dt>
                                  <dd>{headerAddresses(copiedAddresses, message)}</dd>
                                </>
                              )}
                              {showMailbox && (
                                <>
                                  <dt>Mailbox</dt>
                                  <dd>{headerAddresses([mailboxAddress ?? ""], message)}</dd>
                                </>
                              )}
                            </dl>
                          )}
                          {message.folder !== "Drafts" && Boolean(message.unsubscribe?.links.length) && (
                            <button
                              type="button"
                              className="message-address unsubscribe-link"
                              onClick={() => setUnsubscribeMessage(message)}
                            >
                              Unsubscribe
                            </button>
                          )}
                        </div>
                        <time>{messageTime(message.date)}</time>
                      </div>
                      {thunderbird && !deskToolbar && readerActions}
                      </header>
                      {isSample && (
                        <div
                          className="collection-art"
                          aria-label="Fieldwork Spring Collection cover"
                        >
                          <div className="art-text">
                            <span>Fieldwork Studio</span>
                            <strong>
                              Spring
                              <br />
                              collection.
                            </strong>
                          </div>
                          <div className="art-shapes" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                          </div>
                        </div>
                      )}
                      {invitation && message.accountId && (
                        <div className="invitation-card">
                          <CalendarDays size={24} />
                          <div>
                            <strong>{invitation.title}</strong>
                            <p>
                              {invitation.method === "CANCEL"
                                ? "Event canceled"
                                : invitation.method === "REPLY"
                                  ? "Guest response"
                                  : "Calendar invitation"}
                              {invitation.date &&
                                ` · ${invitation.date.replace("T", " ")}`}
                            </p>
                            {recorded?.response && (
                              <p>
                                Your response: {recorded.response.toLowerCase()}
                              </p>
                            )}
                            {invitation.method === "REQUEST" && inviteForMe && (
                              <div className="invitation-actions">
                                {(
                                  [
                                    ["ACCEPTED", "Accept"],
                                    ["TENTATIVE", "Maybe"],
                                    ["DECLINED", "Decline"],
                                  ] as const
                                ).map(([status, label]) => (
                                  <button
                                    className={
                                      status === "ACCEPTED"
                                        ? "primary"
                                        : "quiet"
                                    }
                                    key={status}
                                    disabled={responding}
                                    onClick={() =>
                                      void handleInvitation(
                                        invitation,
                                        message,
                                        status,
                                      )
                                    }
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                            )}
                            {invitation.method === "CANCEL" && inviteForMe && (
                              <button
                                className="quiet"
                                disabled={responding}
                                onClick={() =>
                                  void handleInvitation(invitation, message)
                                }
                              >
                                Apply cancellation
                              </button>
                            )}
                            {invitation.method === "REPLY" && recorded && (
                              <button
                                className="quiet"
                                disabled={responding}
                                onClick={() =>
                                  void handleInvitation(invitation, message)
                                }
                              >
                                Record response
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                      <MailBody
                        dark={darkReader}
                        key={message.id}
                        message={message}
                        onCompose={(fields) => {
                          if (draft)
                            feedback("Save or close the current draft to open this email link.");
                          openComposer({
                            ...fields,
                            ...(message.accountId && { accountId: message.accountId }),
                          });
                        }}
                        onCalendarLink={setOpenedCalendarLink}
                        onMessageMenu={(menu) => openContentMenu(message, menu)}
                        loadRemoteImages={loadRemoteImages}
                        trustedSenders={trustedImageSenders}
                        trustSender={(address) =>
                          updateTrustedImageSenders([
                            ...trustedImageSenders,
                            address,
                          ])
                        }
                        onError={(reason) => feedback(describeError(reason))}
                      />
                      {needsMessageContent &&
                        (bodyStatus[message.id] === "loading" ? (
                          <p className="subtle inline-action" role="status">
                            Loading full message…
                          </p>
                        ) : (
                          <div className="inline-action">
                            {bodyStatus[message.id] && (
                              <p className="subtle">{bodyStatus[message.id]}</p>
                            )}
                            <button
                              className="quiet"
                              onClick={() => void expandMessage(message)}
                            >
                              {bodyStatus[message.id]
                                ? "Retry full message"
                                : "Load full message"}
                            </button>
                          </div>
                        ))}
                      {message.files.length > 0 && (
                        <div className="file-list">
                          {message.files.map((file, index) => (
                            <button
                              className="quiet"
                              key={index}
                              onClick={() => {
                                if (!message.accountId || !desktop)
                                  return feedback(
                                    "This file belongs to the local draft",
                                  );
                                void desktop
                                  .core("attachment", message.accountId, {
                                    folder: message.folder,
                                    uid: message.uid,
                                    index,
                                  })
                                  .catch((reason) =>
                                    feedback(describeError(reason)),
                                  );
                              }}
                            >
                              <Paperclip size={15} />
                              {file}
                            </button>
                          ))}
                        </div>
                      )}
                      {message.folder === "Drafts" && (
                        <button
                          className="primary inline-action"
                          onClick={() => openMessage(message)}
                        >
                          Edit draft
                        </button>
                      )}
                    </article>
                  </div>
                </>
              ) : (
                <Empty
                  title="No message selected"
                  detail="Choose a message to read it here."
                />
              )}
            </section>
          </>
        )}
      </div>
      {contextMenu && (
        <ContextMenu menu={contextMenu} close={closeContextMenu} />
      )}
      {dialog === "help" && <Help close={() => setDialog(null)} />}
      {confirmation && (
        <ConfirmDialog request={confirmation} close={() => setConfirmation(null)} />
      )}
      {moving && (
        <MoveDialog
          count={moving.length}
          folders={moveTargets(moving)}
          close={() => setMoving(null)}
          move={(target) => {
            setMoving(null);
            const label = target.name.toUpperCase() === "INBOX" ? "Inbox" : folderLabel(target);
            void move(moving.filter((item) => item.folder !== target.name), target.name, {
              target: target.name,
              done: `Moved to ${label}`,
            });
          }}
        />
      )}
      {unsubscribeMessage && (
        <UnsubscribeDialog
          message={unsubscribeMessage}
          close={() => setUnsubscribeMessage(null)}
          compose={(draft) => openComposer(draft, true)}
          feedback={feedback}
        />
      )}
      {(dialog === "settings" || dialog === "add-account") && (
        <SettingsDialog
          close={() => setDialog(null)}
          startWithAddAccount={dialog === "add-account"}
          theme={theme}
          setTheme={(next) => {
            document.documentElement.dataset.theme = next;
            setTheme(next);
          }}
          titleBar={titleBar}
          setTitleBar={setTitleBar}
          uiFontSize={uiFontSize}
          setUiFontSize={setUiFontSize}
          defaultFontSize={defaultFontSize}
          setDefaultFontSize={setDefaultFontSize}
          workspaceIconsOnly={workspaceIconsOnly}
          setWorkspaceIconsOnly={setWorkspaceIconsOnly}
          mailLayout={mailLayout}
          setMailLayout={(layout) => {
            setMailLayout(layout);
            setNarrowReader(false);
          }}
          accentColor={accentColor}
          setAccentColor={setAccentColor}
          backgroundColor={backgroundColor}
          setBackgroundColor={setBackgroundColor}
          titleBarColor={titleBarColor}
          setTitleBarColor={setTitleBarColor}
          look={look}
          setLook={(next) => {
            // Settings reads the new default colors while it renders.
            document.documentElement.dataset.look = next;
            setLook(next);
          }}
          notifications={notifications}
          setNotifications={setNotifications}
          loadRemoteImages={loadRemoteImages}
          setLoadRemoteImages={setLoadRemoteImages}
          trustedImageSenders={trustedImageSenders}
          removeTrustedImageSender={(address) =>
            updateTrustedImageSenders(
              trustedImageSenders.filter((value) => value !== address),
            )
          }
          accounts={accounts}
          accountColors={accountColors}
          davCollections={collections}
          davSyncing={davSyncing}
          syncDav={() => void syncDav()}
          setAccounts={(next, davAccountId) => {
            if (davAccountId) {
              const previous = accounts.find(
                (account) => account.id === davAccountId,
              );
              const saved = next.find((account) => account.id === davAccountId);
              const current = (collection?: Collection) => {
                if (collection?.accountId !== davAccountId) return true;
                if (!previous || !saved) return false;
                const kind = davKind(collection.kind);
                return davEndpoint(previous, kind) === davEndpoint(saved, kind);
              };
              setCollections((items) => items.filter(current));
              setRemoteItems((items) =>
                items.filter((item) => current(item.collection)),
              );
              if (saved && hasDav(saved))
                void syncDav(hiddenResources, [saved], false);
            }
            setAccounts(next);
            if (next.length) {
              setDemoEnabled(false);
              setAccountId("");
              switchFolder("INBOX");
            }
          }}
          feedback={feedback}
        />
      )}
      {messageSource && (
        <MessageSource
          key={messageSource.id}
          message={messageSource}
          close={() => setMessageSource(null)}
          copy={(text) => void copyMessageText(text, "Message source copied")}
        />
      )}
      {draft && (
        <ComposerWindow
          windowRef={composerWindow}
          busy={busy}
          close={() => saveDraft(false)}
        >
          {(detached) => (
            <Composer
              key={draftId}
              detached={detached}
              draft={draft}
              setDraft={setDraft}
              close={() => saveDraft(false)}
              busy={busy}
              send={() => void send()}
              sendError={sendError}
              accounts={accounts}
              contacts={allItems.filter((i) => i.kind === "contacts")}
              discard={() => {
                if (!busy) {
                  setDrafts((current) =>
                    current.filter((i) => i.id !== draftId),
                  );
                  setDraft(null);
                }
              }}
              save={() => saveDraft(true)}
            />
          )}
        </ComposerWindow>
      )}
      {editItem && (
        <ItemEditor
          item={editItem}
          close={() => setEditItem(null)}
          save={saveItem}
          remove={removeItem}
          collections={allCollections.filter(
            (collection) =>
              !hiddenResources[editItem.kind].includes(
                collectionKey(collection),
              ),
          )}
          accounts={accounts}
        />
      )}
      {openedCalendarLink !== null && (
        <CalendarLinkDialog
          key={openedCalendarLink}
          address={openedCalendarLink}
          close={() => setOpenedCalendarLink(null)}
          has={calendarLinks.has}
          subscribe={async (name, url) => {
            await calendarLinks.subscribe(name, url);
            setView("calendar");
            feedback(isCalendarFile(url) ? `Added ${name}` : `Subscribed to ${name}`);
          }}
          copy={(copies) => {
            const added = copies.filter(
              (copy) => !localItems.some((item) => item.id === copy.id),
            );
            setLocalItems((current) => [...current, ...added]);
            setCalendarMonth(new Date(`${copies[0].date.slice(0, 10)}T12:00`));
            setView("calendar");
            feedback(
              !added.length
                ? "Already in your calendar"
                : added.length === 1
                  ? "Event added on this device"
                  : `${added.length} events added on this device`,
            );
          }}
        />
      )}
      {toast && (
        <div role="status" className="toast">
          <Bell size={17} />
          <span>{toast}</span>
          <Tool label="Dismiss" onClick={() => setToast("")}>
            <X size={16} />
          </Tool>
        </div>
      )}
    </div>
  );
}

function MessageSource({
  message,
  close,
  copy,
}: {
  message: Message;
  close: () => void;
  copy: (text: string) => void;
}) {
  const { accountId, folder, uid } = message;
  const [source, setSource] = useState<string | null>(
    accountId ? null : message.html || message.body,
  );
  const [error, setError] = useState("");
  useEffect(() => {
    if (!accountId || !desktop) return;
    let active = true;
    void desktop.core<string>("message_source", accountId, { folder, uid }).then(
      (text) => { if (active) setSource(text); },
      (reason) => { if (active) setError(describeError(reason)); },
    );
    return () => { active = false; };
  }, [accountId, folder, uid]);
  return (
    <Modal
      title={accountId ? "Message source" : "Local message source"}
      onClose={close}
      className="message-source"
    >
      {source !== null ? (
        <>
          <div className="message-source-actions">
            <Tool label="Copy source" onClick={() => copy(source)}>
              <Copy size={17} />
            </Tool>
          </div>
          <pre tabIndex={0}>{source}</pre>
        </>
      ) : (
        <p className="message-source-status" role="status">
          {error || "Loading message source…"}
        </p>
      )}
    </Modal>
  );
}

createRoot(document.getElementById("root")!).render(<App />);

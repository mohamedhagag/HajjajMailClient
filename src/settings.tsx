import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Bell,
  Check,
  ChevronRight,
  Network,
  Image,
  Info,
  Mail,
  Monitor,
  Moon,
  Plus,
  Power,
  Server,
  Sun,
  UsersRound,
} from "lucide-react";
import { version } from "../package.json";
import { ColorPicker } from "./color-picker";
import { FontSizeSelect, interfaceFontSizes } from "./composer-font-size";
import { surfaceColor } from "./surface-color";
import { Avatar, Modal, type Look, type Theme } from "./components";
import gmailLogo from "./provider-logos/gmail.png";
import yahooLogo from "./provider-logos/yahoo.png";
import zohoLogo from "./provider-logos/zoho.png";
import {
  EntityColorPicker,
  entityStyle,
  type EntityColors,
} from "./entity-colors";
import {
  davEndpoint,
  davKinds,
  describeError,
  desktop,
  hasDav,
  type Account,
  type Collection,
  type StartupStatus,
  type TitleBarStatus,
  type UpdateStatus,
} from "./data";

const SignatureEditor = lazy(() => import("./signature-editor").then(({ SignatureEditor }) => ({ default: SignatureEditor })));
export type MailLayout = "split" | "wide" | "desk";

const sections = [
  { id: "accounts", label: "Accounts", icon: UsersRound },
  { id: "dav", label: "DAV resources", icon: Network },
  { id: "appearance", label: "Appearance", icon: Sun },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "startup", label: "Startup", icon: Power },
  { id: "images", label: "Email images", icon: Image },
  { id: "about", label: "About", icon: Info },
] as const;
type Section = (typeof sections)[number]["id"];

const accents = [
  { name: "Violet", value: "", preview: "#5c49bd" },
  { name: "Blue", value: "#235fdb" },
  { name: "Teal", value: "#007c79" },
  { name: "Green", value: "#348345" },
  { name: "Orange", value: "#cf580b" },
  { name: "Rose", value: "#ca3e6c" },
];

const blankAccount: Account = {
  id: "",
  name: "",
  email: "",
  username: "",
  imapHost: "",
  imapPort: 993,
  smtpHost: "",
  smtpPort: 587,
  smtpMode: "starttls",
  sentFolder: "",
  davUrl: "",
};

const mailPresets = [
  {
    name: "Yahoo Mail",
    hint: "Connect with a Yahoo app password",
    instructions: "Generate an app password in Yahoo Account Security and enter it here.",
    passwordLabel: "Yahoo app password",
    logo: yahooLogo,
    imapHost: "imap.mail.yahoo.com",
    smtpHost: "smtp.mail.yahoo.com",
  },
  {
    name: "Zoho Mail",
    hint: "Use Zoho’s IMAP and SMTP settings",
    instructions: "Enable IMAP in Zoho Mail. Check your Zoho server settings for your region and account type. Use an app password if you sign in to Zoho with two-factor authentication. To sync calendars, turn on CalDAV in Zoho Calendar’s settings.",
    passwordLabel: "Password or app password",
    logo: zohoLogo,
    imapHost: "imap.zoho.com",
    smtpHost: "smtp.zoho.com",
  },
] as const;
type MailPreset = (typeof mailPresets)[number];

function accountLogo(account: Account) {
  const host = account.imapHost.toLowerCase();
  if (account.provider === "gmail" || host === "imap.gmail.com") return gmailLogo;
  if (host === "imap.mail.yahoo.com") return yahooLogo;
  if (/^imap(?:pro)?\.zoho\.[a-z.]+$/.test(host)) return zohoLogo;
}

type SettingsProps = {
  close: () => void;
  startWithAddAccount: boolean;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  titleBar: TitleBarStatus | null;
  setTitleBar: (status: TitleBarStatus) => void;
  uiFontSize: number;
  setUiFontSize: (size: number) => void;
  defaultFontSize: number;
  setDefaultFontSize: (size: number) => void;
  workspaceIconsOnly: boolean;
  setWorkspaceIconsOnly: (enabled: boolean) => void;
  mailLayout: MailLayout;
  setMailLayout: (layout: MailLayout) => void;
  accentColor: string;
  setAccentColor: (color: string) => void;
  backgroundColor: string;
  setBackgroundColor: (color: string) => void;
  titleBarColor: string;
  setTitleBarColor: (color: string) => void;
  look: Look;
  setLook: (look: Look) => void;
  notifications: boolean;
  setNotifications: (enabled: boolean) => void;
  loadRemoteImages: boolean;
  setLoadRemoteImages: (enabled: boolean) => void;
  trustedImageSenders: string[];
  removeTrustedImageSender: (address: string) => void;
  accounts: Account[];
  accountColors: EntityColors;
  setAccounts: (accounts: Account[], davAccountId?: string) => void;
  davCollections: Collection[];
  davSyncing: boolean;
  syncDav: () => void;
  feedback: (message: string) => void;
};

export function SettingsDialog(props: SettingsProps) {
  const [section, setSection] = useState<Section>("accounts");
  const [savingTitleBar, setSavingTitleBar] = useState(false);
  return (
    <Modal title="Settings" onClose={props.close} className="settings-modal">
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {sections.map(({ id, label, icon: Icon }) => (
            <button
              type="button"
              key={id}
              aria-current={section === id ? "page" : undefined}
              onClick={() => setSection(id)}
            >
              <Icon size={17} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="settings-page">
          <div hidden={section !== "accounts"}>
            <Accounts {...props} />
          </div>
          {section === "dav" && <DavResources {...props} />}
          {section === "appearance" && (
            <section>
              <h3>Appearance</h3>
              <p className="settings-description">
                Choose a theme for Hajjaj Mail.
              </p>
              <div className="theme-choices" aria-label="Theme">
                {(
                  [
                    { id: "light", label: "Light", icon: Sun },
                    { id: "dark", label: "Dark", icon: Moon },
                    { id: "system", label: "System", icon: Monitor },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    type="button"
                    key={id}
                    className="theme-choice"
                    aria-pressed={props.theme === id}
                    onClick={() => props.setTheme(id)}
                  >
                    <span
                      className={`theme-preview theme-preview-${id}`}
                      aria-hidden="true"
                    >
                      <i />
                      <i />
                      <i />
                    </span>
                    <span className="theme-choice-label">
                      <Icon size={15} aria-hidden="true" /> {label}
                      {props.theme === id && (
                        <Check
                          size={15}
                          className="theme-check"
                          aria-hidden="true"
                        />
                      )}
                    </span>
                  </button>
                ))}
              </div>
              <fieldset className="mail-layout-choices">
                <legend>Style</legend>
                <div>
                  {([
                    { id: "hajjaj", label: "Hajjaj Mail", detail: "Rounded and roomy, with workspaces along the top" },
                    { id: "thunderbird", label: "Thunderbird", detail: "Compact cards, with workspaces down the side" },
                  ] as const).map(({ id, label, detail }) => (
                    <label key={id} className="mail-layout-choice">
                      <input
                        type="radio"
                        name="look"
                        checked={props.look === id}
                        onChange={() => props.setLook(id)}
                      />
                      <span className={`mail-layout-preview look-preview-${id}`} aria-hidden="true">
                        <span /><span /><span />
                      </span>
                      <strong>{label}</strong>
                      <small>{detail}</small>
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="mail-layout-choices">
                <legend>Mail layout</legend>
                <div>
                  {([
                    { id: "split", label: "Split view", detail: "Message list and reader side by side" },
                    { id: "wide", label: "Wide inbox", detail: "Compact rows with a separate reading view" },
                    { id: "desk", label: "Reading desk", detail: "Command bar above the list and reader" },
                  ] as const).map(({ id, label, detail }) => (
                    <label key={id} className="mail-layout-choice">
                      <input
                        type="radio"
                        name="mail-layout"
                        checked={props.mailLayout === id}
                        onChange={() => props.setMailLayout(id)}
                      />
                      <span className={`mail-layout-preview mail-layout-preview-${id}`} aria-hidden="true">
                        <span /><span /><span />
                      </span>
                      <strong>{label}</strong>
                      <small>{detail}</small>
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="accent-choices">
                <legend>Accent color</legend>
                <div className="accent-swatches">
                  {accents.map(({ name, value, preview }) => (
                    <button
                      key={name}
                      type="button"
                      className="accent-swatch"
                      aria-pressed={props.accentColor === value}
                      onClick={() => props.setAccentColor(value)}
                    >
                      <span
                        className="accent-dot"
                        style={{ backgroundColor: preview ?? value }}
                        aria-hidden="true"
                      >
                        {props.accentColor === value && <Check size={14} />}
                      </span>
                      {name}
                    </button>
                  ))}
                  <ColorPicker
                    label="Custom color"
                    value={props.accentColor || accents[0].preview || "#5c49bd"}
                    onChange={props.setAccentColor}
                    showLabel
                  />
                </div>
              </fieldset>
              <div className="setting-row">
                <label htmlFor="app-background-color">
                  <strong>App background color</strong>
                  <small>Tint the app surfaces in light and dark mode.</small>
                </label>
                <div className="background-color-actions">
                  {props.backgroundColor && (
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => props.setBackgroundColor("")}
                    >
                      Reset background
                    </button>
                  )}
                  <ColorPicker
                    id="app-background-color"
                    label="Choose background color"
                    value={
                      props.backgroundColor || surfaceColor(".sidebar")
                    }
                    onChange={props.setBackgroundColor}
                    showLabel
                  />
                </div>
              </div>
              <div className="setting-row">
                <label htmlFor="title-bar-color">
                  <strong>Title bar color</strong>
                  <small>Color the bar at the top of Hajjaj Mail. Text and icons adjust to stay readable.</small>
                </label>
                <div className="background-color-actions">
                  {props.titleBarColor && (
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => props.setTitleBarColor("")}
                    >
                      Reset title bar
                    </button>
                  )}
                  <ColorPicker
                    id="title-bar-color"
                    label="Choose title bar color"
                    value={props.titleBarColor || surfaceColor(".topbar")}
                    onChange={props.setTitleBarColor}
                    showLabel
                  />
                </div>
              </div>
              <div className="setting-row">
                <label htmlFor="interface-font-size">
                  <strong>Interface font size</strong>
                  <small>Text in menus, lists and settings. Formatted messages keep their own size.</small>
                </label>
                <FontSizeSelect
                  id="interface-font-size"
                  label="Interface font size"
                  value={props.uiFontSize}
                  onChange={props.setUiFontSize}
                  sizes={interfaceFontSizes}
                />
              </div>
              <div className="setting-row">
                <label htmlFor="default-composer-font-size">
                  <strong>Default composer font size</strong>
                  <small>Applies when you open a new message.</small>
                </label>
                <FontSizeSelect
                  id="default-composer-font-size"
                  label="Default composer font size"
                  value={props.defaultFontSize}
                  onChange={props.setDefaultFontSize}
                />
              </div>
              <div className="setting-row">
                <label htmlFor="hide-title-bar">
                  <strong>Hide title bar</strong>
                  <small>Applies after restarting the desktop app.</small>
                </label>
                <input
                  id="hide-title-bar"
                  type="checkbox"
                  role="switch"
                  checked={props.titleBar?.hidden ?? false}
                  disabled={!props.titleBar || savingTitleBar}
                  onChange={async (event) => {
                    if (!desktop) return;
                    setSavingTitleBar(true);
                    try {
                      props.setTitleBar(await desktop.setTitleBarHidden(event.currentTarget.checked));
                    } catch (reason) {
                      props.feedback(describeError(reason));
                    } finally {
                      setSavingTitleBar(false);
                    }
                  }}
                />
              </div>
              <div className="setting-row">
                <label htmlFor="workspace-icons-only">
                  <strong>Show workspace icons only</strong>
                  <small>
                    Hide the labels for Mail, Calendar, Contacts, and Tasks.
                  </small>
                </label>
                <input
                  id="workspace-icons-only"
                  type="checkbox"
                  role="switch"
                  checked={props.workspaceIconsOnly}
                  onChange={(event) =>
                    props.setWorkspaceIconsOnly(event.target.checked)
                  }
                />
              </div>
            </section>
          )}
          {section === "notifications" && (
            <section>
              <h3>Notifications</h3>
              <div className="setting-row">
                <label htmlFor="desktop-notifications">
                  <strong>New mail and reminders</strong>
                  <small>
                    Show desktop alerts for new mail, calendar events, and
                    tasks.
                  </small>
                </label>
                <input
                  id="desktop-notifications"
                  type="checkbox"
                  role="switch"
                  checked={props.notifications}
                  onChange={(event) =>
                    props.setNotifications(event.target.checked)
                  }
                />
              </div>
              <button
                className="quiet settings-test-notification"
                type="button"
                disabled={!desktop}
                onClick={async () => {
                  try {
                    const sent = await desktop?.notify(
                      "Hajjaj Mail",
                      "Desktop notifications are working.",
                    );
                    props.feedback(
                      sent
                        ? "Test notification sent"
                        : "Notifications are unavailable",
                    );
                  } catch (reason) {
                    props.feedback(describeError(reason));
                  }
                }}
              >
                Send test notification
              </button>
            </section>
          )}
          {section === "startup" && <StartupSettings />}
          {section === "about" && <AboutSettings feedback={props.feedback} />}
          {section === "images" && (
            <section>
              <h3>Email images</h3>
              <div className="setting-row">
                <label htmlFor="load-remote-images">
                  <strong>Show remote images automatically</strong>
                  <small>Load images from all senders when you open a message.</small>
                </label>
                <input
                  id="load-remote-images"
                  type="checkbox"
                  role="switch"
                  checked={props.loadRemoteImages}
                  onChange={(event) =>
                    props.setLoadRemoteImages(event.currentTarget.checked)
                  }
                />
              </div>
              <div className="settings-list" aria-label="Trusted senders">
                {props.trustedImageSenders.length ? (
                  props.trustedImageSenders.map((address) => (
                    <div className="setting-row" key={address}>
                      <span className="trusted-address">{address}</span>
                      <button
                        className="quiet"
                        type="button"
                        aria-label={`Remove ${address} from trusted senders`}
                        onClick={() => props.removeTrustedImageSender(address)}
                      >
                        Remove
                      </button>
                    </div>
                  ))
                ) : (
                  <p className="settings-empty">No trusted senders yet</p>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </Modal>
  );
}

function AboutSettings({ feedback }: Pick<SettingsProps, "feedback">) {
  const [build, setBuild] = useState<
    Awaited<ReturnType<NonNullable<typeof desktop>["appInfo"]>>
  >();
  const [update, setUpdate] = useState<UpdateStatus>();
  useEffect(() => {
    void desktop?.appInfo().then(setBuild).catch(() => {});
    const refresh = () => void desktop?.updateStatus?.().then(setUpdate).catch(() => {});
    refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => window.clearInterval(timer);
  }, []);
  const updateMessage = update?.error || {
    idle: "",
    unavailable: "Update checks run in the packaged app.",
    checking: "Checking GitHub Releases…",
    current: "This build is up to date.",
    downloading: `Downloading ${update?.version ?? ""}…`,
    ready: `Version ${update?.version ?? ""} is ready to install.`,
    available: `Version ${update?.version ?? ""} is available. Download and install it to update.`,
    installing: "Applying the update…",
    error: "Could not check for updates.",
  }[update?.phase ?? "idle"];
  const platform = build && (
    { darwin: "macOS", linux: "Linux", win32: "Windows" }[build.platform] ||
    build.platform
  );
  const repository = "https://github.com/mohamedhagag/HajjajMailClient";
  return (
    <section>
      <h3>About Hajjaj Mail</h3>
      <p className="settings-description">Mail, calendar, contacts, and tasks in one desktop app.</p>
      <dl className="setting-row about-build">
        <dt>Version</dt>
        <dd>{build?.version ?? version}</dd>
        {build && (
          <>
            <dt>Platform</dt>
            <dd>{platform} · {build.arch}</dd>
          </>
        )}
      </dl>
      {update && (
        <div className="about-links">
          {update.phase === "ready" || update.phase === "available" ? (
            <button className="primary" type="button" onClick={() => {
              void desktop?.installUpdate().catch((reason) => feedback(describeError(reason)));
            }}>
              {update.phase === "ready" ? "Restart and update" : "Download update"}
            </button>
          ) : update.phase !== "unavailable" && (
            <button className="quiet" type="button"
              disabled={["checking", "downloading", "installing"].includes(update.phase)}
              onClick={() => {
                setUpdate({ phase: "checking" });
                void desktop?.checkForUpdates().then(setUpdate).catch((reason) =>
                  setUpdate({ phase: "error", error: describeError(reason) }),
                );
              }}
            >
              Check for updates
            </button>
          )}
          {updateMessage && <span className="settings-description" role="status">{updateMessage}</span>}
        </div>
      )}
      <div className="about-links">
        {([["Project on GitHub", repository], ["Releases", repository + "/releases"]] as const).map(([label, url]) => (
          <a
            key={url}
            className="quiet"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (!desktop) return;
              event.preventDefault();
              void desktop.openMailLink(url).catch((reason) => feedback(describeError(reason)));
            }}
          >
            {label}
          </a>
        ))}
      </div>
    </section>
  );
}

function StartupSettings() {
  const [status, setStatus] = useState<StartupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    if (!desktop) setStatus({ available: false, enabled: false });
    else {
      void desktop
        .startupStatus()
        .then((next) => {
          if (active) setStatus(next);
        })
        .catch((reason) => {
          if (active) setError(describeError(reason));
        });
    }
    return () => {
      active = false;
    };
  }, []);

  async function setEnabled(enabled: boolean) {
    if (!desktop || !status?.available || busy) return;
    setBusy(true);
    setError("");
    try {
      setStatus(await desktop.setStartup(enabled));
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h3>Startup</h3>
      <div className="setting-row">
        <label htmlFor="start-on-login">
          <strong>Start on login</strong>
          <small>
            Launch Hajjaj Mail in the tray when you sign in to your computer.
          </small>
        </label>
        <input
          id="start-on-login"
          type="checkbox"
          role="switch"
          disabled={!status?.available || busy}
          checked={status?.enabled ?? false}
          onChange={(event) => void setEnabled(event.target.checked)}
        />
      </div>
      {status?.available === false && (
        <p className="settings-description">
          Available in the packaged desktop app.
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

function DavResources({
  accounts,
  davCollections,
  davSyncing,
  syncDav,
}: Pick<
  SettingsProps,
  "accounts" | "davCollections" | "davSyncing" | "syncDav"
>) {
  const connected = accounts.filter(hasDav);
  return (
    <section>
      <div className="settings-title-row">
        <h3>DAV resources</h3>
        {connected.length > 0 && (
          <button
            className="quiet"
            type="button"
            onClick={syncDav}
            disabled={davSyncing}
          >
            {davSyncing ? "Syncing…" : "Sync collections"}
          </button>
        )}
      </div>
      <p className="settings-description">
        DAV uses the saved mail password. Edit URLs and passwords under the
        account’s settings.
      </p>
      <div className="settings-list">
        {connected.length === 0 && (
          <p className="settings-empty">No DAV endpoints configured</p>
        )}
        {connected.map((account) => (
          <section className="dav-account" key={account.id}>
            <h4>{account.name}</h4>
            {davKinds.map((kind) => {
              const url = davEndpoint(account, kind);
              if (!url) return null;
              const resources = davCollections.filter(
                (item) => item.accountId === account.id && item.kind === kind,
              );
              return (
                <div className="dav-service" key={kind}>
                  <strong>{kind === "calendar" ? "CalDAV" : "CardDAV"}</strong>
                  <span className="dav-address">{url}</span>
                  {resources.length > 0 ? (
                    <ul>
                      {resources.map((item) => (
                        <li key={item.url}>{item.name}</li>
                      ))}
                    </ul>
                  ) : (
                    <small>No collections synced</small>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </section>
  );
}

function Accounts({
  accounts,
  accountColors,
  setAccounts,
  feedback,
  startWithAddAccount,
}: Pick<
  SettingsProps,
  | "accounts"
  | "accountColors"
  | "setAccounts"
  | "feedback"
  | "startWithAddAccount"
>) {
  const [choosing, setChoosing] = useState(startWithAddAccount);
  const [editing, setEditing] = useState<Account | null>(null);
  const [preset, setPreset] = useState<MailPreset | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checkingDav, setCheckingDav] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [gmailAvailable, setGmailAvailable] = useState<boolean | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const editorOpen = Boolean(editing);
  useEffect(() => {
    let active = true;
    void desktop
      ?.oauthAvailability()
      .then(({ gmail }) => {
        if (active) setGmailAvailable(gmail);
      })
      .catch(() => {
        if (active) setGmailAvailable(false);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (editorOpen || choosing) heading.current?.focus();
  }, [editorOpen, choosing]);

  function openEditor(account: Account, providerPreset: MailPreset | null = null) {
    setChoosing(false);
    setEditing(account);
    setPreset(providerPreset);
    setPassword("");
    setError("");
    setConfirmRemoval(false);
  }
  function closeEditor() {
    setChoosing(false);
    setEditing(null);
    setPreset(null);
    setPassword("");
    setError("");
    setConfirmRemoval(false);
    requestAnimationFrame(() => returnFocus.current?.focus());
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!desktop || !editing || busy) return;
    setBusy(true);
    setError("");
    const email = editing.email.trim();
    const name = editing.name.trim() || email;
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute(
      "value",
    );
    const reconnect = action === "reconnect";
    const findDav = action === "discover";
    const id = editing.id || crypto.randomUUID();
    if (
      !editing.provider &&
      (!editing.id || findDav) &&
      davKinds.some((kind) => !davEndpoint(editing, kind))
    ) {
      setCheckingDav(true);
    }
    try {
      const saved =
        editing.provider && editing.id && !reconnect
          ? await desktop.saveOAuthAccountSettings(
              editing.id, name, editing.signature ?? "", editing.signatureHtml ?? "",
            )
          : editing.provider
            ? await desktop.oauthAccount({
                provider: editing.provider,
                email,
                name,
                signature: editing.signature,
                signatureHtml: editing.signatureHtml,
                business: editing.business ?? false,
                id: editing.id || undefined,
              })
            : await desktop.saveAccount(
                {
                  ...editing,
                  id,
                  email,
                  name,
                  username: editing.username.trim() || email,
                  imapHost: editing.imapHost.trim(),
                  smtpHost: editing.smtpHost.trim(),
                  davUrl: "",
                  calDavUrl: davEndpoint(editing, "calendar").trim(),
                  cardDavUrl: davEndpoint(editing, "contacts").trim(),
                  sentFolder: editing.sentFolder.trim(),
                },
                password,
                findDav,
              );
      setAccounts(saved, editing.provider ? undefined : id);
      closeEditor();
      const current = saved.find((account) => account.id === id);
      feedback(
        reconnect
          ? "Account reconnected"
          : (!editing.id || findDav) && current && hasDav(current)
            ? "Account saved. Syncing DAV collections."
            : findDav
              ? "Account saved, but no calendars or contacts were found."
            : "Account saved",
      );
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setCheckingDav(false);
      setBusy(false);
    }
  }

  async function removeAccount() {
    if (!desktop || !editing?.id || busy) return;
    setBusy(true);
    setError("");
    try {
      setAccounts(await desktop.removeAccount(editing.id), editing.id);
      closeEditor();
      feedback("Account removed");
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  }

  if (choosing || editing) {
    const existing = Boolean(editing?.id);
    const gmail = editing?.provider === "gmail";
    const title = choosing
      ? "Add an account"
      : existing
        ? "Account details"
        : gmail
          ? "Connect Gmail"
          : preset
            ? `Connect ${preset.name}`
            : "Connect a mail server";
    return (
      <section>
        <button
          className="quiet settings-back"
          type="button"
          disabled={busy}
          onClick={closeEditor}
        >
          <ArrowLeft size={16} aria-hidden="true" /> All accounts
        </button>
        <h3 tabIndex={-1} ref={heading}>
          {title}
        </h3>
        {choosing && (
          <div className="settings-list provider-list">
            <button
              type="button"
              className="account-link"
              disabled={!gmailAvailable}
              onClick={() => openEditor({ ...blankAccount, provider: "gmail" })}
            >
              <img className="provider-logo" src={gmailLogo} alt="" />
              <span className="account-summary">
                <strong>Gmail</strong>
                <small>
                  {gmailAvailable === false
                    ? "Unavailable in this build"
                    : "Sign in with Google"}
                </small>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
            {mailPresets.map((option) => (
              <button
                key={option.name}
                type="button"
                className="account-link"
                onClick={() => openEditor({
                  ...blankAccount,
                  imapHost: option.imapHost,
                  imapMode: "tls",
                  smtpHost: option.smtpHost,
                  smtpPort: 465,
                  smtpMode: "tls",
                }, option)}
              >
                <img className="provider-logo" src={option.logo} alt="" />
                <span className="account-summary">
                  <strong>{option.name}</strong>
                  <small>{option.hint}</small>
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
            <button
              type="button"
              className="account-link"
              onClick={() => openEditor({ ...blankAccount })}
            >
              <span className="settings-icon">
                <Server size={19} aria-hidden="true" />
              </span>
              <span className="account-summary">
                <strong>Other mail server</strong>
                <small>Set up IMAP and SMTP</small>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {editing && (
          <>
            <form className="account-form" onSubmit={save} aria-busy={busy}>
              <fieldset className="account-section" disabled={busy}>
                <legend>
                  {editing.provider ? "Mailbox" : "Sign-in details"}
                </legend>
                {preset && <p className="settings-description">{preset.instructions}</p>}
                <div className="fields two">
                  <label>
                    Account name
                    <input
                      value={editing.name}
                      placeholder="Optional"
                      onChange={(event) =>
                        setEditing({ ...editing, name: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Email address
                    <input
                      type="email"
                      required
                      readOnly={existing && Boolean(editing.provider)}
                      value={editing.email}
                      onChange={(event) =>
                        setEditing({ ...editing, email: event.target.value })
                      }
                    />
                  </label>
                  {!editing.provider && (
                    <>
                      <label>
                        Username
                        <input
                          placeholder="Uses your email by default"
                          value={editing.username}
                          onChange={(event) =>
                            setEditing({
                              ...editing,
                              username: event.target.value,
                            })
                          }
                        />
                      </label>
                      <label>
                        {preset?.passwordLabel || "Password or app password"}
                        <input
                          type="password"
                          required={!existing}
                          autoComplete="new-password"
                          placeholder={
                            existing
                              ? "Leave blank to keep password"
                              : undefined
                          }
                          value={password}
                          onChange={(event) => setPassword(event.target.value)}
                        />
                      </label>
                    </>
                  )}
                </div>
                <div className="account-signature">
                  <strong>Signature</strong>
                  <Suspense fallback={<p className="settings-description">Opening signature editor…</p>}>
                    <SignatureEditor
                      html={editing.signatureHtml ?? ""}
                      onChange={(signatureHtml) =>
                        setEditing((account) => account ? { ...account, signatureHtml } : account)
                      }
                    />
                  </Suspense>
                  <label htmlFor="account-signature">Plain-text signature</label>
                  <textarea
                    id="account-signature"
                    aria-describedby="account-signature-hint"
                    rows={3}
                    maxLength={4096}
                    value={editing.signature ?? ""}
                    onChange={(event) =>
                      setEditing({ ...editing, signature: event.target.value })
                    }
                  />
                  <span id="account-signature-hint" className="settings-description">
                    Leave blank to generate a text version from the HTML signature.
                  </span>
                </div>
                {existing && (
                  <div className="account-color-setting">
                    <span>Account color</span>
                    <EntityColorPicker
                      name={editing.name || editing.email}
                      id={editing.id}
                      colors={accountColors}
                    />
                  </div>
                )}
              </fieldset>
              {editing.provider ? (
                <p className="settings-description">
                  {gmail && existing
                    ? "Reconnect to renew access or approve additional Google services."
                    : gmail
                      ? "Continue in your browser to approve access to Gmail, Calendar, Contacts, and Tasks."
                      : "Continue in your browser to renew access to this mailbox."}
                </p>
              ) : (
                <>
                  {(["imap", "smtp"] as const).map((protocol) => {
                    const incoming = protocol === "imap";
                    const host = incoming ? "imapHost" : "smtpHost";
                    const port = incoming ? "imapPort" : "smtpPort";
                    const mode = incoming ? "imapMode" : "smtpMode";
                    const label = protocol.toUpperCase();
                    return (
                      <fieldset
                        className="account-section"
                        key={protocol}
                        disabled={busy}
                      >
                        <legend>
                          {incoming
                            ? "Incoming mail (IMAP)"
                            : "Outgoing mail (SMTP)"}
                        </legend>
                        <div className="fields server-fields">
                          <label>
                            {label} host
                            <input
                              required
                              placeholder={`${protocol}.example.com`}
                              value={editing[host]}
                              onChange={(event) =>
                                setEditing({
                                  ...editing,
                                  [host]: event.target.value,
                                })
                              }
                            />
                          </label>
                          <label>
                            {label} port
                            <input
                              type="number"
                              required
                              min="1"
                              max="65535"
                              value={editing[port] || ""}
                              onChange={(event) =>
                                setEditing({
                                  ...editing,
                                  [port]: +event.target.value,
                                })
                              }
                            />
                          </label>
                          <label>
                            {label} security
                            <select
                              value={editing[mode] || "tls"}
                              onChange={(event) => {
                                const nextMode = event.target
                                  .value as Account["smtpMode"];
                                const previousDefault = defaultPort(
                                  protocol,
                                  editing[mode] || "tls",
                                );
                                setEditing({
                                  ...editing,
                                  [mode]: nextMode,
                                  [port]:
                                    editing[port] === previousDefault
                                      ? defaultPort(protocol, nextMode)
                                      : editing[port],
                                });
                              }}
                            >
                              <option value="tls">Implicit TLS</option>
                              <option value="starttls">STARTTLS</option>
                            </select>
                          </label>
                        </div>
                      </fieldset>
                    );
                  })}
                  <details className="account-options">
                    <summary>Optional server settings</summary>
                    <div className="fields two">
                      <label>
                        Sent folder
                        <input
                          placeholder="Leave blank if the server saves sent mail"
                          value={editing.sentFolder}
                          onChange={(event) =>
                            setEditing({
                              ...editing,
                              sentFolder: event.target.value,
                            })
                          }
                          disabled={busy}
                        />
                      </label>
                      {davKinds.map((kind) => {
                        const field =
                          kind === "calendar" ? "calDavUrl" : "cardDavUrl";
                        return (
                          <label key={kind}>
                            {kind === "calendar" ? "CalDAV URL" : "CardDAV URL"}
                            <input
                              type="url"
                              placeholder="https://dav.example.com/"
                              value={davEndpoint(editing, kind)}
                              onChange={(event) =>
                                setEditing({
                                  ...editing,
                                  [field]: event.target.value,
                                })
                              }
                              disabled={busy}
                              onInvalid={(event) => {
                                const details =
                                  event.currentTarget.closest("details");
                                if (details) details.open = true;
                              }}
                            />
                          </label>
                        );
                      })}
                    </div>
                    <p className="settings-description">
                      {existing
                        ? "These URLs use the same password as mail."
                        : "Leave the URLs blank to look for calendars and address books automatically."}
                    </p>
                    {existing &&
                      davKinds.some((kind) => !davEndpoint(editing, kind)) && (
                        <button
                          className="quiet"
                          value="discover"
                          disabled={busy}
                        >
                          Find missing DAV URLs
                        </button>
                      )}
                  </details>
                </>
              )}
              {error && (
                <p className="error settings-error" role="alert">
                  {error}
                </p>
              )}
              <div className="form-footer account-actions">
                <button
                  type="button"
                  className="quiet"
                  onClick={closeEditor}
                  disabled={busy}
                >
                  Cancel
                </button>
                {gmail && existing && (
                  <button className="quiet" value="reconnect" disabled={busy}>
                    Reconnect
                  </button>
                )}
                <button className="primary" disabled={busy}>
                  {checkingDav
                    ? "Looking for calendars and contacts…"
                    : busy
                      ? "Please wait…"
                      : editing.provider && !existing
                          ? "Continue in browser"
                          : "Save account"}
                </button>
              </div>
            </form>
            {existing && (
              <div className="account-removal">
                {confirmRemoval ? (
                  <>
                    <p>
                      Remove {editing.email} from Hajjaj Mail and clear its
                      cached mail?
                    </p>
                    <div className="account-removal-actions">
                      <button
                        className="quiet"
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmRemoval(false)}
                      >
                        Keep account
                      </button>
                      <button
                        className="quiet danger"
                        type="button"
                        disabled={busy}
                        onClick={() => void removeAccount()}
                      >
                        Confirm removal
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    className="quiet danger"
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmRemoval(true)}
                  >
                    Remove account
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </section>
    );
  }

  return (
    <section>
      <div className="settings-title-row">
        <h3>Accounts</h3>
        {desktop && (
          <button
            ref={returnFocus}
            type="button"
            className="primary"
            onClick={() => setChoosing(true)}
          >
            <Plus size={16} aria-hidden="true" /> Add account
          </button>
        )}
      </div>
      <div className="settings-list">
        {accounts.length ? (
          accounts.map((account) => {
            const logo = accountLogo(account);
            return (
              <button
                className="account-link"
                type="button"
                key={account.id}
                style={entityStyle(accountColors.color(account.id))}
                onClick={() => openEditor(account)}
              >
                {logo ? (
                  <img className="provider-logo" src={logo} alt="" />
                ) : (
                  <Avatar name={account.name} size={35} />
                )}
                <span className="account-summary">
                  <strong>{account.name}</strong>
                  <small>{account.email}</small>
                </span>
                <span className="account-type">
                  {account.provider === "gmail"
                    ? "Gmail"
                    : account.provider === "outlook"
                      ? "Outlook"
                      : "IMAP"}
                </span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            );
          })
        ) : (
          <div className="settings-empty">
            <span className="settings-icon">
              <Mail size={20} aria-hidden="true" />
            </span>
            <div>
              <strong>No accounts connected</strong>
              <p>
                {desktop
                  ? "Add Gmail or connect to an IMAP mail server."
                  : "Open the desktop app to connect an account."}
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function defaultPort(protocol: "imap" | "smtp", security: Account["smtpMode"]) {
  if (protocol === "imap") return security === "tls" ? 993 : 143;
  return security === "tls" ? 465 : 587;
}

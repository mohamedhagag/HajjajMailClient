import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Bell,
  Check,
  ChevronRight,
  Network,
  Image,
  Mail,
  Monitor,
  Moon,
  Plus,
  Server,
  Sun,
  UsersRound,
} from "lucide-react";
import { Avatar, Modal, type Theme } from "./components";
import {
  davEndpoint,
  davKinds,
  describeError,
  desktop,
  hasDav,
  type Account,
  type Collection,
} from "./data";

const sections = [
  { id: "accounts", label: "Accounts", icon: UsersRound },
  { id: "dav", label: "DAV resources", icon: Network },
  { id: "appearance", label: "Appearance", icon: Sun },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "images", label: "Email images", icon: Image },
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

type SettingsProps = {
  close: () => void;
  startWithAddAccount: boolean;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  accentColor: string;
  setAccentColor: (color: string) => void;
  notifications: boolean;
  setNotifications: (enabled: boolean) => void;
  trustedImageSenders: string[];
  removeTrustedImageSender: (address: string) => void;
  accounts: Account[];
  setAccounts: (accounts: Account[], davAccountId?: string) => void;
  davCollections: Collection[];
  davSyncing: boolean;
  syncDav: () => void;
  feedback: (message: string) => void;
};

export function SettingsDialog(props: SettingsProps) {
  const [section, setSection] = useState<Section>("accounts");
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
                  <label className="accent-swatch accent-picker">
                    <input
                      type="color"
                      value={
                        props.accentColor || accents[0].preview || "#5c49bd"
                      }
                      onChange={(event) =>
                        props.setAccentColor(event.target.value)
                      }
                    />
                    Custom color
                  </label>
                </div>
              </fieldset>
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
          {section === "images" && (
            <section>
              <h3>Email images</h3>
              <p className="settings-description">
                Remote images are blocked unless you allow them in an email or
                trust its sender.
              </p>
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
  setAccounts,
  feedback,
  startWithAddAccount,
}: Pick<
  SettingsProps,
  "accounts" | "setAccounts" | "feedback" | "startWithAddAccount"
>) {
  const [choosing, setChoosing] = useState(startWithAddAccount);
  const [editing, setEditing] = useState<Account | null>(null);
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

  function openEditor(account: Account) {
    setChoosing(false);
    setEditing(account);
    setPassword("");
    setError("");
    setConfirmRemoval(false);
  }
  function closeEditor() {
    setChoosing(false);
    setEditing(null);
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
        editing.provider === "gmail" && editing.id && !reconnect
          ? await desktop.renameGmailAccount(editing.id, name)
          : editing.provider
            ? await desktop.oauthAccount({
                provider: editing.provider,
                email,
                name,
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
              <span className="settings-icon gmail-icon">
                <Mail size={20} aria-hidden="true" />
              </span>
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
                        Password or app password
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
                      : gmail && existing
                        ? "Save name"
                        : editing.provider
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
          accounts.map((account) => (
            <button
              className="account-link"
              type="button"
              key={account.id}
              onClick={() => openEditor(account)}
            >
              <Avatar name={account.name} size={35} />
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
          ))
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

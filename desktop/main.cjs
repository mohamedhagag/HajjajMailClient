const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  Notification,
  ipcMain,
  safeStorage,
  dialog,
  nativeTheme,
  screen,
  shell,
  clipboard,
  powerMonitor,
  net,
} = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const oauth = require("./oauth.cjs");
const googleOrganizer = require("./google-organizer.cjs");
const { davUrl, discoveryRecords } = require("./dav-discovery.cjs");
const { readRegistration } = require("./oauth-registration.cjs");
const { brokerUrl, createBroker, readBroker } = require("./gmail-broker.cjs");
const { calendarFile, createCalendarLinks } = require("./calendar-link.cjs");
const { createStartup } = require("./startup.cjs");
const { createMailWatchers } = require("./mail-watchers.cjs");
const { createEngines } = require("./engine.cjs");
const { createLoginGuard } = require("./login-guard.cjs");
const { menuTemplate } = require("./menu.cjs");
const { createMailMarker, drawMarkers, trayLabel } = require("./tray-status.cjs");
const { createUpdater } = require("./updates.cjs");
const {
  readWindowState,
  saveWindowState,
  windowBounds,
} = require("./window-state.cjs");
const startup = createStartup(app);
if (process.platform === "win32") app.setAppUserModelId("app.hajjaj.mail");

const icon = path.join(__dirname, "../assets/app.png");
let window,
  tray,
  quitting = false;
let hideTitleBar = false;
let titleBarMode = "native";
let accounts = [];
let oauthRegistrations = {};
let gmailBroker = null;
let accountWrites = Promise.resolve();
const jobs = new Map();
const refreshing = new Map();
let firstPaint = false;
let showOnFirstPaint = false;
const activeNotifications = new Set();
const updates = createUpdater({
  app,
  notify: (version, phase) => {
    refreshTray();
    if (window && !window.isDestroyed() && !quitting)
      window.webContents.send("app-action", { type: "update", status: updates.status() });
    if (!Notification.isSupported()) return;
    const notification = new Notification({
      title: `Hajjaj Mail ${version} is ${phase === "ready" ? "ready" : "available"}`,
      body: phase === "ready"
        ? "Choose Restart to update at the top right when it suits you."
        : "Choose Download update at the top right.",
      icon,
    });
    activeNotifications.add(notification);
    notification.once("close", () => activeNotifications.delete(notification));
    notification.once("click", () => {
      activeNotifications.delete(notification);
      if (window && !quitting) reveal();
    });
    notification.show();
  },
  restart: (execPath, args) => {
    app.relaunch({ execPath, args });
    app.quit();
  },
  open: (url) => shell.openExternal(url),
});
const pendingLinks = [];
const operations = new Set([
  "folders",
  "cache",
  "cache_inline_images",
  "purge",
  "sync",
  "search",
  "flag",
  "move",
  "empty",
  "delete",
  "mark_all_read",
  "attachment",
  "message_source",
  "unsubscribe_headers",
  "unsubscribe",
  "dav_list",
  "dav_read",
  "dav_write",
  "dav_delete",
]);

const database = () => path.join(app.getPath("userData"), "mail.sqlite3");
const accountFile = () => path.join(app.getPath("userData"), "accounts.json");
const windowStateFile = () =>
  path.join(app.getPath("userData"), "window-state.json");
const titleBarFile = () =>
  path.join(app.getPath("userData"), "hide-title-bar");
const titleBarStatus = () => ({
  hidden: hideTitleBar,
  mode: titleBarMode,
  maximized: window.isMaximized(),
});
const executable = () =>
  path.join(
    app.isPackaged
      ? path.join(process.resourcesPath, "core")
      : path.join(__dirname, "../core/target/debug"),
    process.platform === "win32" ? "hajjaj-core.exe" : "hajjaj-core",
  );
const publicAccounts = () => accounts.map(({ secret, ...account }) => account);
const engines = createEngines({ executable, database });
const calendarLinks = createCalendarLinks({
  directory: () => path.join(app.getPath("userData"), "calendars"),
  fetch: (address, options) => net.fetch(address, options),
});
const mailMarker = createMailMarker();
const loginGuard = createLoginGuard();
const longOperations = new Set(["empty", "delete", "mark_all_read", "move"]);
const mailWatchers = createMailWatchers({
  executable,
  authenticate: (account) =>
    schedule(account.id, async () => {
      const active = accounts.find((item) => item.id === account.id);
      if (!active) throw new Error("That account is no longer connected.");
      loginGuard.check(active);
      const { secret, ...config } = active;
      return { account: config, password: await credential(active) };
    }),
  onRejected: rejectSignIn,
  onChange: (accountId, folder) => {
    if (window && !window.isDestroyed() && !quitting) {
      window.webContents.send("app-action", { type: "mail-changed", accountId, folder });
    }
  },
});

function writeAccounts(change) {
  const operation = accountWrites.then(async () => {
    const next = change(accounts);
    const file = accountFile();
    await fs.writeFile(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
    await fs.rename(file + ".tmp", file);
    accounts = next;
    if (!quitting) mailWatchers.reconcile(accounts);
    return publicAccounts();
  });
  accountWrites = operation.catch(() => {});
  return operation;
}

function rejectSignIn(id) {
  // Read the account again because a token refresh can replace its secret.
  const account = accounts.find((item) => item.id === id);
  if (account) loginGuard.rejected(account);
}

function refreshTray() {
  if (!tray || quitting) return;
  const { unread, fresh } = mailMarker.status();
  const { phase, version } = updates.status();
  const update = phase === "ready" || phase === "available" ? version : null;
  const base = nativeImage.createFromPath(path.join(__dirname, "../assets/tray.png"));
  const { width, height } = base.getSize();
  tray.setImage(
    nativeImage.createFromBitmap(
      drawMarkers(base.toBitmap(), width, height, { mail: fresh, update }),
      { width, height },
    ),
  );
  tray.setToolTip(trayLabel({ unread, update, ready: phase === "ready" }));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Hajjaj Mail", click: reveal },
      action("New message", "compose"),
      action("Sync mail", "sync"),
      { type: "separator" },
      ...(update
        ? [
            {
              label: phase === "ready" ? `Restart to update to ${update}` : `Download version ${update}`,
              click: () =>
                updates.install().catch((error) =>
                  dialog.showErrorBox(phase === "ready" ? "The update could not be installed" : "The download could not be opened", error.message),
                ),
            },
            { type: "separator" },
          ]
        : []),
      { role: "quit" },
    ]),
  );
}

async function runMail(input) {
  const { id } = input.account;
  try {
    const result = await engines.run(input, longOperations.has(input.command) ? 600_000 : undefined);
    if (result?.code === "sign-in-rejected") rejectSignIn(id);
    else if (!result?.queued) loginGuard.accepted(id);
    return result;
  } catch (error) {
    if (error.code === "sign-in-rejected") {
      rejectSignIn(id);
      const { email } = accounts.find((item) => item.id === id) ?? {};
      throw new Error(
        `The mail server rejected the sign-in for ${email}. Check the password in Settings → Accounts.`,
      );
    }
    throw error;
  }
}

function run(input, timeoutMs = 90_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable(), [], {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const chunks = [];
    let bytes = 0;
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("The server took too long to respond."));
    }, timeoutMs);
    child.stdout.on("data", (data) => {
      bytes += data.length;
      if (bytes <= 80 * 1024 * 1024) chunks.push(data);
      else {
        child.kill();
        reject(new Error("The server response exceeded the download limit."));
      }
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", () => {
      clearTimeout(timeout);
      try {
        const response = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!response.ok) reject(Object.assign(new Error(response.error), { code: response.code }));
        else resolve(response.data);
      } catch {
        reject(
          new Error("The mail engine closed before completing the operation."),
        );
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ ...input, db: database() }));
  });
}

function schedule(id, execute) {
  const result = (jobs.get(id) || Promise.resolve())
    .catch(() => {})
    .then(execute);
  jobs.set(id, result);
  result
    .finally(() => {
      if (jobs.get(id) === result) jobs.delete(id);
    })
    .catch(() => {});
  return result;
}

function protect(value) {
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === "linux" &&
      safeStorage.getSelectedStorageBackend() === "basic_text")
  ) {
    throw new Error(
      "Unlock your OS credential vault before connecting an account.",
    );
  }
  return safeStorage.encryptString(value).toString("base64");
}

async function credential(account) {
  const saved = safeStorage.decryptString(
    Buffer.from(account.secret, "base64"),
  );
  if (!account.provider) return saved;
  const old = JSON.parse(saved);
  if (old.expiresAt > Date.now() + 60000) return old.accessToken;
  if (refreshing.has(account)) return refreshing.get(account);
  const pending = (async () => {
    let current;
    if (account.provider === "gmail" && old.broker) {
      if (!gmailBroker) throw new Error("Gmail sign-in is unavailable in this build.");
      current = await gmailBroker.refresh(old);
    } else {
      current = await oauth.refresh(account.provider, old);
    }
    if (current !== old) {
      const secret = protect(JSON.stringify(current));
      await writeAccounts((items) =>
        items.map((item) =>
          item.id === account.id && item.secret === account.secret
            ? { ...item, secret }
            : item,
        ),
      );
    }
    return current.accessToken;
  })();
  refreshing.set(account, pending);
  try {
    return await pending;
  } catch (error) {
    if (error.reconnect) loginGuard.rejected(account);
    throw error;
  } finally {
    refreshing.delete(account);
  }
}

let outboxRunning = false;
let outboxRecovery;

function recoverOutbox() {
  outboxRecovery ??= run({ command: "outbox_recover" }).catch((error) => {
    outboxRecovery = undefined;
    throw error;
  });
  return outboxRecovery;
}

function outboxChanged() {
  if (window && !window.isDestroyed())
    window.webContents.send("outbox-changed");
}

async function flushOutbox() {
  if (outboxRunning || quitting) return;
  outboxRunning = true;
  try {
    await recoverOutbox();
    const due = await run({ command: "outbox_due" });
    for (const item of due) {
      if (quitting) break;
      const account = accounts.find((account) => account.id === item.accountId);
      if (!account) {
        await run({
          command: "outbox_defer",
          id: item.id,
          blocked: true,
          error: "The sending account was removed.",
        });
        continue;
      }
      await schedule(account.id, async () => {
        const active = accounts.find((entry) => entry.id === account.id);
        if (!active || quitting) return;
        const { secret, ...config } = active;
        let password;
        try {
          password = await credential(active);
        } catch (error) {
          await run({
            command: "outbox_defer",
            id: item.id,
            blocked: !!error.reconnect,
            error: error.message,
          });
          return;
        }
        try {
          const attempt = run({
            command: "outbox_attempt",
            id: item.id,
            account: config,
            password,
          });
          outboxChanged();
          const result = await attempt;
          if (result?.sent && window && !window.isDestroyed()) {
            window.webContents.send("outbox-result", result.sentCopySaved);
          }
        } catch {
          await run({ command: "outbox_interrupted", id: item.id });
        }
      });
    }
    if (due.length) outboxChanged();
  } catch (error) {
    console.warn("Outbox processing paused:", error.message);
  } finally {
    outboxRunning = false;
  }
}

function reveal() {
  if (!firstPaint) {
    showOnFirstPaint = true;
    return;
  }
  if (window.isMinimized()) window.restore();
  if (!window.isVisible() && !window.isMaximized() && !window.isFullScreen()) {
    const current = window.getNormalBounds();
    const { minWidth, minHeight, ...visible } = windowBounds(screen, current);
    if (
      ["x", "y", "width", "height"].some((key) => visible[key] !== current[key])
    ) {
      window.setMinimumSize(minWidth, minHeight);
      window.setBounds(visible);
    }
  }
  window.show();
  window.focus();
}

function action(label, value, accelerator) {
  return {
    label,
    accelerator,
    click: () => {
      reveal();
      window.webContents.send("app-action", value);
    },
  };
}

function createWindow(startInTray, savedState) {
  titleBarMode = hideTitleBar ? "custom" : "native";
  showOnFirstPaint = !startInTray;
  firstPaint = false;
  window = new BrowserWindow({
    ...windowBounds(screen, savedState?.bounds),
    icon,
    title: "Hajjaj Mail",
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#18181b" : "#f7f7f8",
    frame: !hideTitleBar,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.once("ready-to-show", () => {
    firstPaint = true;
    if (showOnFirstPaint && !quitting) reveal();
  });
  window.webContents.on("render-process-gone", (_, details) => {
    if (quitting) return;
    console.error("Hajjaj Mail interface stopped:", details.reason);
    dialog.showErrorBox(
      "Hajjaj Mail could not display the interface",
      "The interface stopped unexpectedly. Quit Hajjaj Mail and open it again.",
    );
  });
  if (titleBarMode === "custom") {
    const update = () =>
      window.webContents.send("title-bar-maximized", window.isMaximized());
    window.on("maximize", update);
    window.on("unmaximize", update);
  }
  const installWindowKeys = (target) =>
    target.webContents.on("before-input-event", (event, input) => {
      const shortcutModifier =
        input.control || (process.platform === "darwin" && input.meta);
      if (
        input.type !== "keyDown" ||
        !shortcutModifier ||
        input.alt ||
        input.shift ||
        input.isComposing
      ) {
        return;
      }
      switch (input.key.toLowerCase()) {
        case "q":
          event.preventDefault();
          app.quit();
          break;
        case "w":
          event.preventDefault();
          target.close();
          break;
      }
    });
  installWindowKeys(window);
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== "about:blank" || frameName !== "hajjaj-compose")
      return { action: "deny" };
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        width: 800,
        height: 690,
        minWidth: 445,
        minHeight: 390,
        icon,
        title: "New message — Hajjaj Mail",
      },
    };
  });
  window.webContents.on("did-create-window", (child) => {
    installWindowKeys(child);
    child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    child.webContents.on("will-navigate", (event) => event.preventDefault());
  });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  void window.loadFile(path.join(__dirname, "../dist/index.html")).catch((error) => {
    if (quitting) return;
    dialog.showErrorBox("Hajjaj Mail could not load the interface", error.message);
    app.quit();
  });
  if (savedState?.maximized) window.once("show", () => window.maximize());
  window.on("focus", () => {
    if (!mailMarker.status().fresh) return;
    mailMarker.seen();
    refreshTray();
  });
  window.on("close", (event) => {
    saveWindowState(windowStateFile(), window);
    if (!quitting && tray) {
      event.preventDefault();
      window.hide();
    }
  });
  try {
    const trayIcon = nativeImage.createFromPath(
      path.join(__dirname, "../assets/tray.png"),
    );
    tray = new Tray(trayIcon);
    refreshTray();
    tray.on("click", () => {
      if (window.isVisible() && !window.isMinimized()) {
        saveWindowState(windowStateFile(), window);
        window.hide();
      } else {
        reveal();
      }
    });
  } catch (error) {
    console.warn("Tray unavailable:", error.message);
  }
  const template = menuTemplate(process.platform, action);
  Menu.setApplicationMenu(template && Menu.buildFromTemplate(template));
  if (startInTray && !tray) reveal();
}

function normalizeSignature(value = "", limit = 4096) {
  if (typeof value !== "string" || value.length > limit)
    throw new Error(`Keep the signature to ${limit} characters or fewer.`);
  return value.replace(/\r\n?/g, "\n").trim();
}

const maxSignatureHtml = 1024 * 1024;

function installHandlers() {
  const handle = (name, callback) =>
    ipcMain.handle(name, (event, ...args) => {
      if (
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame
      ) {
        throw new Error("Untrusted desktop request.");
      }
      return callback(...args);
    });
  handle("app-info", () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
  }));
  handle("update-status", updates.status);
  handle("update-check", updates.check);
  handle("update-install", updates.install);
  handle("accounts", publicAccounts);
  handle("take-links", () => pendingLinks.splice(0));
  handle("copy-message-text", (value) => {
    if (typeof value !== "string") throw new Error("Invalid clipboard text.");
    clipboard.writeText(value);
  });
  handle("startup-status", startup.status);
  handle("title-bar-status", titleBarStatus);
  handle("title-bar-set", async (hidden) => {
    if (typeof hidden !== "boolean") throw new Error("Invalid title bar setting.");
    const file = titleBarFile();
    await fs.writeFile(file + ".tmp", hidden ? "1" : "0", { mode: 0o600 });
    await fs.rename(file + ".tmp", file);
    hideTitleBar = hidden;
    return titleBarStatus();
  });
  handle("title-bar-action", (action) => {
    if (titleBarMode !== "custom") return;
    if (action === "minimize") window.minimize();
    else if (action === "toggle-maximize") {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    } else if (action === "close") window.close();
    else throw new Error("Invalid window action.");
  });
  handle("startup-set", (enabled) => {
    if (typeof enabled !== "boolean")
      throw new Error("Invalid startup setting.");
    return startup.set(enabled);
  });
  handle("open-mail-link", (address) => {
    if (typeof address !== "string") throw new Error("Invalid mail link.");
    const url = new URL(address);
    const phoneLink = url.protocol === "tel:" || url.protocol === "sms:";
    if (
      !["https:", "http:", "tel:", "sms:"].includes(url.protocol) ||
      (phoneLink && (url.host || !url.pathname))
    ) {
      throw new Error("Unsupported mail link.");
    }
    return shell.openExternal(url.href);
  });
  handle("watch-folders", (id, folders) => {
    if (accounts.some((account) => account.id === id)) mailWatchers.setFolders(id, folders);
  });
  handle("calendar-link-open", calendarLinks.open);
  handle("calendar-link-refresh", calendarLinks.refresh);
  handle("calendar-link-saved", calendarLinks.saved);
  handle("calendar-link-remove", calendarLinks.remove);
  handle("account-save", async (account, password, findDav) => {
    if (!account.id || !account.username || !account.email)
      throw new Error("Enter an email and username.");
    const old = accounts.find((item) => item.id === account.id);
    if (account.provider || old?.provider)
      throw new Error("Reconnect OAuth accounts through their provider.");
    const secret = password ? protect(password) : old?.secret;
    if (!secret) throw new Error("Enter your account password.");
    const legacy = davUrl(account.davUrl);
    const config = {
      ...account,
      signature: normalizeSignature(account.signature ?? old?.signature),
      signatureHtml: normalizeSignature(account.signatureHtml ?? old?.signatureHtml, maxSignatureHtml),
      davUrl: "",
      calDavUrl: davUrl(account.calDavUrl ?? legacy),
      cardDavUrl: davUrl(account.cardDavUrl ?? legacy),
    };
    if ((!old || findDav) && (!config.calDavUrl || !config.cardDavUrl)) {
      try {
        const discovered = await run({
          command: "dav_discover",
          account: config,
          username: config.username,
          password: password || (await credential(old)),
          calendar: !config.calDavUrl,
          contacts: !config.cardDavUrl,
          records: await discoveryRecords(config),
        });
        config.calDavUrl ||= discovered.calDavUrl || "";
        config.cardDavUrl ||= discovered.cardDavUrl || "";
      } catch {
        // Mail setup succeeds even if DAV is unavailable.
      }
    }
    return writeAccounts((items) => [
      ...items.filter((item) => item.id !== account.id),
      { ...config, secret },
    ]);
  });
  handle("account-oauth-settings", (id, name, signature, signatureHtml) => {
    if (typeof name !== "string") throw new Error("Enter an account name.");
    const normalized = normalizeSignature(signature);
    return writeAccounts((items) => {
      const index = items.findIndex((item) => item.id === id);
      const account = items[index];
      if (!account?.provider)
        throw new Error("That account is no longer connected.");
      return items.with(index, {
        ...account,
        name: name.trim() || account.email,
        signature: normalized,
        signatureHtml: normalizeSignature(signatureHtml ?? account.signatureHtml, maxSignatureHtml),
      });
    });
  });
  handle("oauth-availability", () => ({
    gmail: !!(gmailBroker || oauthRegistrations.gmail),
    outlook: !!oauthRegistrations.outlook,
  }));
  let signingIn = false;
  handle("account-oauth", async ({ provider, email, business, id, name, signature, signatureHtml }) => {
    const defaults = oauth.providers[provider];
    if (
      !Object.hasOwn(oauth.providers, provider) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    )
      throw new Error("Choose a provider and enter your mailbox address.");
    const previous = accounts.find((account) => account.id === id);
    const normalized = normalizeSignature(signature ?? previous?.signature);
    const normalizedHtml = normalizeSignature(signatureHtml ?? previous?.signatureHtml, maxSignatureHtml);
    if (
      id &&
      (previous?.provider !== provider ||
        previous.email.toLowerCase() !== email.toLowerCase())
    )
      throw new Error("Reconnect with the original mailbox address.");
    if (signingIn) throw new Error("Finish the current browser sign-in first.");
    signingIn = true;
    try {
      protect("");
      const openBrowser = (url) => shell.openExternal(url);
      let tokens;
      if (provider === "gmail" && gmailBroker) {
        tokens = await gmailBroker.authorize(email, openBrowser);
      } else {
        const registration =
          oauthRegistrations[provider] ??
          (previous
            ? JSON.parse(
                safeStorage.decryptString(Buffer.from(previous.secret, "base64")),
              )
            : null);
        if (!registration?.clientId)
          throw new Error("This build has no Hajjaj Mail registration for this provider.");
        tokens = await oauth.authorize(provider, email, registration, openBrowser);
      }
      const config = {
        id: previous?.id || require("node:crypto").randomUUID(),
        signature: normalized,
        signatureHtml: normalizedHtml,
        name:
          typeof name === "string"
            ? name.trim() || email
            : previous?.name || email,
        email,
        username: email,
        provider,
        ...(provider === "gmail"
          ? { googleServices: oauth.googlePermissions(tokens.scopes) }
          : {}),
        business: !!business,
        imapHost: defaults.imap,
        imapMode: "tls",
        imapPort: 993,
        smtpHost:
          provider === "outlook" && business
            ? "smtp.office365.com"
            : defaults.smtp,
        smtpMode: "starttls",
        smtpPort: 587,
        davUrl: "",
        sentFolder: "",
      };
      const secret = protect(JSON.stringify(tokens));
      await run({
        command: "folders",
        account: config,
        password: tokens.accessToken,
      });
      return writeAccounts((items) => [
        ...items.filter((item) => item.id !== config.id),
        { ...config, secret },
      ]);
    } finally {
      signingIn = false;
    }
  });
  handle("google-organizer", async (service, operation, id, data = {}) => {
    if (!["calendar", "contacts", "tasks"].includes(service)) {
      throw new Error("Unsupported Google service.");
    }
    let perform;
    const { collectionId } = data;
    if (
      operation !== "list" &&
      (typeof collectionId !== "string" || !collectionId)
    ) {
      throw new Error("Choose a Google calendar or task list first.");
    }
    switch (service) {
      case "calendar":
        perform = {
          list: (token) => googleOrganizer.list(token),
          items: (token) => googleOrganizer.events(token, collectionId, data),
          write: (token) => googleOrganizer.write(token, collectionId, data),
          delete: (token) => googleOrganizer.remove(token, collectionId, data),
        };
        break;
      case "contacts":
        perform = { list: (token) => googleOrganizer.contacts(token) };
        break;
      case "tasks":
        perform = {
          list: (token) => googleOrganizer.taskLists(token),
          items: (token) => googleOrganizer.tasks(token, collectionId),
          write: (token) =>
            googleOrganizer.writeTask(token, collectionId, data),
          delete: (token) =>
            googleOrganizer.removeTask(token, collectionId, data),
        };
        break;
    }
    if (!Object.hasOwn(perform, operation))
      throw new Error("Unsupported Google organizer operation.");
    const token = await schedule(id, async () => {
      const account = accounts.find((item) => item.id === id);
      if (account?.provider !== "gmail" || !account.googleServices?.[service]) {
        throw new Error(
          "Reconnect Gmail in Settings and grant access to this Google service.",
        );
      }
      return credential(account);
    });
    return perform[operation](token);
  });
  handle("outbox-list", async () => {
    await recoverOutbox();
    return run({ command: "outbox_list" });
  });
  async function queueEntries(accountId, entries) {
    const account = accounts.find((item) => item.id === accountId);
    if (!account) throw new Error("Choose an available sending account.");
    if (JSON.stringify(entries).length > 23 * 1024 * 1024)
      throw new Error("This message exceeds the outbox size limit.");
    const { secret, ...config } = account;
    await recoverOutbox();
    await run({ command: "outbox_batch", entries, account: config });
    outboxChanged();
    void flushOutbox();
  }
  handle("outbox-queue", (id, accountId, draft) =>
    queueEntries(accountId, [{ id, draft }]),
  );
  handle("outbox-batch", queueEntries);
  handle("outbox-action", async (action, id, confirmed) => {
    if (!["retry", "cancel"].includes(action))
      throw new Error("Unknown outbox action.");
    await recoverOutbox();
    await run({ command: "outbox_" + action, id, confirmed });
    outboxChanged();
    if (action === "retry") void flushOutbox();
  });
  handle("account-remove", async (id) => {
    const account = accounts.find((item) => item.id === id);
    if (!account) return publicAccounts();
    engines.stop(id);
    await schedule(id, () => run({ command: "purge", account: { id } }));
    loginGuard.accepted(id);
    return writeAccounts((items) => items.filter((item) => item.id !== id));
  });
  handle("core", async (command, id, data = {}) => {
    if (!operations.has(command) || command === "purge")
      throw new Error("Unsupported operation.");
    const account = accounts.find((item) => item.id === id);
    if (!account) throw new Error("That account is no longer connected.");
    if (command === "cache")
      return run({ command, account: { id }, folder: data.folder });
    if (command === "cache_inline_images")
      return run({ command, account: { id }, folder: data.folder, uid: data.uid, messageId: data.messageId });
    // Calendars and contacts use other servers, so a slow one should not hold up mail.
    return schedule(command.startsWith("dav_") ? `${id}:dav` : id, async () => {
      const active = accounts.find((item) => item.id === id);
      if (!active) throw new Error("That account is no longer connected.");
      if (active.provider && command.startsWith("dav_"))
        throw new Error("This OAuth connection is for mail.");
      const { secret, ...config } = active;
      let url;
      if (command.startsWith("dav_")) {
        if (!["calendar", "contacts"].includes(data.davKind)) {
          throw new Error("Choose a calendar or address book.");
        }
        url =
          (data.davKind === "contacts"
            ? config.cardDavUrl
            : config.calDavUrl) ?? config.davUrl;
        if (!url) throw new Error("Add the DAV URL in account settings.");
      }
      const { manual, ...fields } = data;
      const isMail = !command.startsWith("dav_");
      let offline = false;
      if (isMail) {
        if (manual) loginGuard.allowOnce(id);
        try {
          loginGuard.check(active);
        } catch (error) {
          // Flag changes are queued locally and sync after the next sign-in.
          if (command !== "flag") throw error;
          offline = true;
        }
      }
      const password = offline ? "" : await credential(active);
      const result = await (isMail ? runMail : run)({
        ...fields,
        command,
        account: config,
        password,
        url,
        username: config.username,
        offline,
      });
      if (command === "attachment" && typeof data.index === "number") {
        const name = path.basename(result.name.replaceAll("\\", "/"));
        const selection = await dialog.showSaveDialog(window, {
          defaultPath: name,
        });
        if (!selection.canceled)
          await fs.writeFile(
            selection.filePath,
            Buffer.from(result.data, "base64"),
          );
        return !selection.canceled;
      }
      return result;
    });
  });
  handle("notify", (title, body, target) => {
    if (!Notification.isSupported()) return false;
    const notification = new Notification({ title, body, icon });
    activeNotifications.add(notification);
    const release = () => activeNotifications.delete(notification);
    notification.once("close", release);
    notification.once("failed", release);
    notification.once("click", () => {
      release();
      if (!window || window.isDestroyed() || quitting) return;
      reveal();
      if (
        typeof target?.id === "string" &&
        typeof target.folder === "string" &&
        typeof target.accountId === "string"
      ) {
        window.webContents.send("app-action", { type: "open-message", target });
      }
    });
    notification.show();
    return true;
  });
  handle("theme", (theme) => {
    if (["light", "dark", "system"].includes(theme))
      nativeTheme.themeSource = theme;
  });
  handle("unread", (count) => {
    if (!Number.isSafeInteger(count) || count < 0) return;
    mailMarker.count(count, window.isFocused());
    refreshTray();
    app.setBadgeCount(count);
  });
}

const appLinks = (args, directory = process.cwd()) =>
  args
    .map((arg) => /^(?:mailto|webcals?):/i.test(arg) ? arg : calendarFile(arg, directory))
    .filter(Boolean);
function receiveLinks(links) {
  for (const link of links) if (/^file:/i.test(link)) calendarLinks.allowFile(link);
  pendingLinks.push(...links);
  if (!links.length || !window || quitting) return;
  reveal();
  window.webContents.send("app-action", "links-pending");
}
const launchLinks = appLinks(process.argv);
if (!app.requestSingleInstanceLock({ appLinks: launchLinks })) app.quit();
else {
  receiveLinks(launchLinks);
  // macOS reports links and files with an event instead of an argument.
  app.on("open-url", (event, link) => {
    event.preventDefault();
    receiveLinks(appLinks([link]));
  });
  app.on("open-file", (event, file) => {
    event.preventDefault();
    receiveLinks(appLinks([file]));
  });
  app.on("second-instance", (_, args, directory, data) => {
    const links = appLinks(Array.isArray(data?.appLinks) ? data.appLinks : args, directory);
    if (!links.length && !args.includes("--start-in-tray") && window && !quitting) reveal();
    receiveLinks(links);
  });
  app.on("before-quit", () => {
    quitting = true;
    updates.discard();
    mailWatchers.stop();
    engines.stop();
  });
  app.on("activate", () => {
    if (window && !quitting) reveal();
  });
  app.on("window-all-closed", () => app.quit());
  app
    .whenReady()
    .then(async () => {
      await fs.mkdir(app.getPath("userData"), { recursive: true, mode: 0o700 });
      try {
        accounts = JSON.parse(await fs.readFile(accountFile(), "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      const resources = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..");
      const url = !app.isPackaged && process.env.HAJJAJ_GMAIL_BROKER_URL
        ? brokerUrl(process.env.HAJJAJ_GMAIL_BROKER_URL)
        : readBroker(resources);
      if (url) gmailBroker = createBroker(url);
      else oauthRegistrations = readRegistration(resources);
      installHandlers();
      const savedWindow = await readWindowState(windowStateFile());
      hideTitleBar = await fs.readFile(titleBarFile(), "utf8").then(
        (saved) => saved === "1",
        (error) => {
          if (error.code !== "ENOENT")
            console.warn("Could not read the title bar setting:", error.message);
          return false;
        },
      );
      createWindow(
        !pendingLinks.length && startup.shouldHide(process.argv),
        savedWindow,
      );
      mailWatchers.reconcile(accounts);
      powerMonitor.on("resume", () => {
        engines.refresh();
        mailWatchers.refresh();
        // Give the network a moment to reconnect.
        setTimeout(() => void updates.checkIfDue(), 15_000).unref();
      });
      setInterval(flushOutbox, 15000).unref();
      updates.start();
      void flushOutbox();
    })
    .catch((error) => {
      dialog.showErrorBox("Hajjaj Mail could not open", error.message);
      app.quit();
    });
}

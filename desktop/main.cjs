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
  shell,
} = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const oauth = require("./oauth.cjs");
const googleOrganizer = require("./google-organizer.cjs");
const { davUrl, discoveryRecords } = require("./dav-discovery.cjs");
const { readRegistration } = require("./oauth-registration.cjs");

const icon = path.join(__dirname, "../assets/app.png");
let window,
  tray,
  quitting = false;
let accounts = [];
let oauthRegistrations = {};
let accountWrites = Promise.resolve();
const jobs = new Map();
const operations = new Set([
  "folders",
  "cache",
  "purge",
  "sync",
  "flag",
  "move",
  "attachment",
  "dav_list",
  "dav_read",
  "dav_write",
  "dav_delete",
]);

const database = () => path.join(app.getPath("userData"), "mail.sqlite3");
const accountFile = () => path.join(app.getPath("userData"), "accounts.json");
const executable = () =>
  path.join(
    app.isPackaged
      ? path.join(process.resourcesPath, "core")
      : path.join(__dirname, "../core/target/debug"),
    process.platform === "win32" ? "hajjaj-core.exe" : "hajjaj-core",
  );
const publicAccounts = () => accounts.map(({ secret, ...account }) => account);

function writeAccounts(change) {
  const operation = accountWrites.then(async () => {
    const next = change(accounts);
    const file = accountFile();
    await fs.writeFile(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
    await fs.rename(file + ".tmp", file);
    accounts = next;
    return publicAccounts();
  });
  accountWrites = operation.catch(() => {});
  return operation;
}

function run(input) {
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
    }, 90000);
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
        if (!response.ok) reject(new Error(response.error));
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
  const current = await oauth.refresh(account.provider, old);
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
}

let outboxRunning = false;
function outboxChanged() {
  if (window && !window.isDestroyed())
    window.webContents.send("outbox-changed");
}

async function flushOutbox() {
  if (outboxRunning || quitting) return;
  outboxRunning = true;
  try {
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
  if (window.isMinimized()) window.restore();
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

function createWindow() {
  window = new BrowserWindow({
    width: 1450,
    height: 920,
    minWidth: 620,
    minHeight: 540,
    icon,
    title: "Hajjaj Mail",
    backgroundColor: "#211d3a",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.webContents.on("before-input-event", (event, input) => {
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
        window.close();
        break;
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.loadFile(path.join(__dirname, "../dist/index.html"));
  window.on("close", (event) => {
    if (!quitting && tray) {
      event.preventDefault();
      window.hide();
    }
  });
  try {
    const artwork = nativeImage.createFromPath(icon);
    const { width, height } = artwork.getSize();
    const bitmap = artwork.getBitmap();
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (bitmap[(y * width + x) * 4 + 3] === 0) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    const cropped =
      right >= left && bottom >= top
        ? artwork.crop({
            x: left,
            y: top,
            width: right - left + 1,
            height: bottom - top + 1,
          })
        : artwork;
    const trayIcon = cropped.resize({ width: 32 });
    tray = new Tray(trayIcon);
    tray.setToolTip("Hajjaj Mail");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Hajjaj Mail", click: reveal },
        action("New message", "compose"),
        action("Sync mail", "sync"),
        { type: "separator" },
        { role: "quit" },
      ]),
    );
    tray.on("click", () => {
      if (window.isVisible() && !window.isMinimized()) {
        window.hide();
      } else {
        reveal();
      }
    });
  } catch (error) {
    console.warn("Tray unavailable:", error.message);
  }
  Menu.setApplicationMenu(null);
}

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
  handle("accounts", publicAccounts);
  handle("open-mail-link", (address) => {
    if (typeof address !== "string") throw new Error("Invalid mail link.");
    const url = new URL(address);
    if (!["https:", "http:"].includes(url.protocol)) {
      throw new Error("Unsupported mail link.");
    }
    return shell.openExternal(url.href);
  });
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
  handle("account-rename-gmail", (id, name) => {
    if (typeof name !== "string") throw new Error("Enter an account name.");
    return writeAccounts((items) => {
      const index = items.findIndex((item) => item.id === id);
      const account = items[index];
      if (account?.provider !== "gmail")
        throw new Error("That Gmail account is no longer connected.");
      return items.with(index, {
        ...account,
        name: name.trim() || account.email,
      });
    });
  });
  handle("oauth-availability", () => ({
    gmail: !!oauthRegistrations.gmail,
    outlook: !!oauthRegistrations.outlook,
  }));
  let signingIn = false;
  handle("account-oauth", async ({ provider, email, business, id, name }) => {
    const defaults = oauth.providers[provider];
    if (
      !Object.hasOwn(oauth.providers, provider) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    )
      throw new Error("Choose a provider and enter your mailbox address.");
    const previous = accounts.find((account) => account.id === id);
    if (
      id &&
      (previous?.provider !== provider ||
        previous.email.toLowerCase() !== email.toLowerCase())
    )
      throw new Error("Reconnect with the original mailbox address.");
    if (signingIn) throw new Error("Finish the current browser sign-in first.");
    signingIn = true;
    try {
      const registration =
        oauthRegistrations[provider] ??
        (previous
          ? JSON.parse(
              safeStorage.decryptString(Buffer.from(previous.secret, "base64")),
            )
          : null);
      if (!registration?.clientId) {
        throw new Error(
          "This build has no Hajjaj Mail registration for this provider.",
        );
      }
      protect("");
      const tokens = await oauth.authorize(
        provider,
        email,
        registration.clientId,
        registration.clientSecret || "",
        (url) => shell.openExternal(url),
      );
      const config = {
        id: previous?.id || require("node:crypto").randomUUID(),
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
  handle("outbox-list", () => run({ command: "outbox_list" }));
  async function queueEntries(accountId, entries) {
    const account = accounts.find((item) => item.id === accountId);
    if (!account) throw new Error("Choose an available sending account.");
    if (JSON.stringify(entries).length > 23 * 1024 * 1024)
      throw new Error("This message exceeds the outbox size limit.");
    const { secret, ...config } = account;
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
    await run({ command: "outbox_" + action, id, confirmed });
    outboxChanged();
    if (action === "retry") void flushOutbox();
  });
  handle("account-remove", async (id) => {
    const account = accounts.find((item) => item.id === id);
    if (!account) return publicAccounts();
    await schedule(id, () => run({ command: "purge", account: { id } }));
    return writeAccounts((items) => items.filter((item) => item.id !== id));
  });
  handle("core", async (command, id, data) => {
    if (!operations.has(command) || command === "purge")
      throw new Error("Unsupported operation.");
    const account = accounts.find((item) => item.id === id);
    if (!account) throw new Error("That account is no longer connected.");
    if (command === "cache")
      return run({ command, account: { id }, folder: data.folder });
    return schedule(id, async () => {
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
      const password = await credential(active);
      const result = await run({
        ...data,
        command,
        account: config,
        password,
        url,
        username: config.username,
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
  handle("notify", (title, body) => {
    if (!Notification.isSupported()) return false;
    const notification = new Notification({ title, body, icon });
    notification.on("click", reveal);
    notification.show();
    return true;
  });
  handle("theme", (theme) => {
    if (["light", "dark", "system"].includes(theme))
      nativeTheme.themeSource = theme;
  });
  handle("unread", (count) => {
    if (!Number.isSafeInteger(count) || count < 0) return;
    tray?.setToolTip(count ? `Hajjaj Mail — ${count} unread` : "Hajjaj Mail");
    app.setBadgeCount(count);
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (window) reveal();
  });
  app.on("before-quit", () => {
    quitting = true;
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
      oauthRegistrations = readRegistration(
        app.isPackaged ? process.resourcesPath : path.join(__dirname, ".."),
      );
      await run({ command: "outbox_recover" });
      installHandlers();
      createWindow();
      setInterval(flushOutbox, 15000).unref();
      void flushOutbox();
    })
    .catch((error) => {
      dialog.showErrorBox("Hajjaj Mail could not open", error.message);
      app.quit();
    });
}

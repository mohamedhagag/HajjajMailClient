const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("desktop", {
  appInfo: () => ipcRenderer.invoke("app-info"),
  updateStatus: () => ipcRenderer.invoke("update-status"),
  checkForUpdates: () => ipcRenderer.invoke("update-check"),
  installUpdate: () => ipcRenderer.invoke("update-install"),
  openMailLink: (url) => ipcRenderer.invoke("open-mail-link", url),
  takeLinks: () => ipcRenderer.invoke("take-links"),
  watchFolders: (id, folders) => ipcRenderer.invoke("watch-folders", id, folders),
  openCalendarLink: (address) => ipcRenderer.invoke("calendar-link-open", address),
  refreshCalendarLink: (id, address) => ipcRenderer.invoke("calendar-link-refresh", id, address),
  savedCalendarLink: (id) => ipcRenderer.invoke("calendar-link-saved", id),
  removeCalendarLink: (id) => ipcRenderer.invoke("calendar-link-remove", id),
  copyMessageText: (text) => ipcRenderer.invoke("copy-message-text", text),
  googleOrganizer: (service, operation, account, data) =>
    ipcRenderer.invoke("google-organizer", service, operation, account, data),
  oauthAvailability: () => ipcRenderer.invoke("oauth-availability"),
  oauthAccount: (details) => ipcRenderer.invoke("account-oauth", details),
  saveOAuthAccountSettings: (id, name, signature, signatureHtml) =>
    ipcRenderer.invoke("account-oauth-settings", id, name, signature, signatureHtml),
  outbox: () => ipcRenderer.invoke("outbox-list"),
  queue: (id, account, draft) =>
    ipcRenderer.invoke("outbox-queue", id, account, draft),
  queueBatch: (account, entries) =>
    ipcRenderer.invoke("outbox-batch", account, entries),
  outboxAction: (action, id, confirmed) =>
    ipcRenderer.invoke("outbox-action", action, id, confirmed),
  onOutbox: (callback) => {
    const changed = () => callback();
    const result = (_, saved) => callback(saved);
    ipcRenderer.on("outbox-changed", changed);
    ipcRenderer.on("outbox-result", result);
    return () => {
      ipcRenderer.removeListener("outbox-changed", changed);
      ipcRenderer.removeListener("outbox-result", result);
    };
  },
  accounts: () => ipcRenderer.invoke("accounts"),
  startupStatus: () => ipcRenderer.invoke("startup-status"),
  setStartup: (enabled) => ipcRenderer.invoke("startup-set", enabled),
  titleBarStatus: () => ipcRenderer.invoke("title-bar-status"),
  setTitleBarHidden: (hidden) => ipcRenderer.invoke("title-bar-set", hidden),
  titleBarAction: (action) => ipcRenderer.invoke("title-bar-action", action),
  onWindowMaximized: (callback) => {
    const handler = (_, maximized) => callback(maximized);
    ipcRenderer.on("title-bar-maximized", handler);
    return () => ipcRenderer.removeListener("title-bar-maximized", handler);
  },
  saveAccount: (account, password, findDav) =>
    ipcRenderer.invoke("account-save", account, password, findDav),
  removeAccount: (id) => ipcRenderer.invoke("account-remove", id),
  core: (command, id, data = {}) =>
    ipcRenderer.invoke("core", command, id, data),
  notify: (title, body, target) => ipcRenderer.invoke("notify", title, body, target),
  theme: (theme) => ipcRenderer.invoke("theme", theme),
  unread: (count) => ipcRenderer.invoke("unread", count),
  onAction: (callback) => {
    const handler = (_, action) => callback(action);
    ipcRenderer.on("app-action", handler);
    return () => ipcRenderer.removeListener("app-action", handler);
  },
});

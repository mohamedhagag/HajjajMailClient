const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("desktop", {
  openMailLink: (url) => ipcRenderer.invoke("open-mail-link", url),
  googleOrganizer: (service, operation, account, data) =>
    ipcRenderer.invoke("google-organizer", service, operation, account, data),
  oauthAvailability: () => ipcRenderer.invoke("oauth-availability"),
  oauthAccount: (details) => ipcRenderer.invoke("account-oauth", details),
  renameGmailAccount: (id, name) =>
    ipcRenderer.invoke("account-rename-gmail", id, name),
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
  saveAccount: (account, password, findDav) =>
    ipcRenderer.invoke("account-save", account, password, findDav),
  removeAccount: (id) => ipcRenderer.invoke("account-remove", id),
  core: (command, id, data = {}) =>
    ipcRenderer.invoke("core", command, id, data),
  notify: (title, body) => ipcRenderer.invoke("notify", title, body),
  theme: (theme) => ipcRenderer.invoke("theme", theme),
  unread: (count) => ipcRenderer.invoke("unread", count),
  onAction: (callback) => {
    const handler = (_, action) => callback(action);
    ipcRenderer.on("app-action", handler);
    return () => ipcRenderer.removeListener("app-action", handler);
  },
});

const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

const connectTimeout = 60_000;
// The engine reports at least every 9 minutes while its connection works.
const idleWatchdog = 11 * 60_000;
const stableAfter = 60_000;
// Servers limit connections, and other mail apps need some too. Gmail allows 15 in total.
const extraFolders = 3;
const connectionFields = ["imapHost", "imapPort", "imapMode", "username", "provider"];

function sameConnection(previous, next) {
  return (
    connectionFields.every((key) => previous[key] === next[key]) &&
    (next.provider || previous.secret === next.secret)
  );
}

/**
 * Keeps one connection per account on the inbox. Where the server cannot report the
 * other folders on it, a few more connections watch the folders chosen by the app.
 */
function createMailWatchers({ executable, authenticate, onChange, onRejected, retryDelay = 1000 }) {
  const inboxes = new Map();
  const wanted = new Map();

  function start(account, inbox, folder = "INBOX") {
    const watcher = { account, inbox, folder, failures: 0, folders: new Map() };
    void connect(watcher);
    return watcher;
  }

  function stop(watcher) {
    watcher.stopped = true;
    clearTimeout(watcher.retry);
    watcher.child?.kill();
    for (const extra of watcher.folders.values()) stop(extra);
    watcher.folders.clear();
  }

  function stopAccount(id) {
    const inbox = inboxes.get(id);
    inboxes.delete(id);
    if (inbox) stop(inbox);
  }

  function watchAccount(account) {
    stopAccount(account.id);
    inboxes.set(account.id, start(account));
  }

  // Waits for the inbox, which matters most and tells whether more connections are needed.
  function updateFolders(inbox) {
    if (inbox.stopped || !inbox.ready) return;
    const next = new Set(inbox.everywhere ? [] : wanted.get(inbox.account.id));
    for (const [folder, watcher] of inbox.folders) {
      if (next.has(folder)) continue;
      stop(watcher);
      inbox.folders.delete(folder);
    }
    for (const folder of next)
      if (!inbox.folders.has(folder)) inbox.folders.set(folder, start(inbox.account, inbox, folder));
  }

  function retry(watcher, renew = false) {
    if (watcher.stopped) return;
    // A server that refuses extra connections is asked less and less, up to every half hour.
    const [first, longest] = watcher.inbox ? [15, 1800] : [1, 60];
    const delay = renew ? 0 : Math.min(2 ** ++watcher.failures * first, longest) * retryDelay;
    watcher.retry = setTimeout(() => void connect(watcher), delay);
    watcher.retry.unref();
  }

  async function connect(watcher) {
    const { inbox, folder } = watcher;
    const { id } = watcher.account;
    try {
      const { account, password } = await authenticate((inbox ?? watcher).account);
      if (watcher.stopped) return;
      const child = spawn(executable(), ["--watch"], {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
      watcher.child = child;
      let listening = 0;
      let renew = false;
      let everywhere = false;
      let watchdog = setTimeout(() => child.kill(), connectTimeout);
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        if (watcher.stopped) return;
        const [event] = line.split(" ", 1);
        if (event === "unsupported") {
          watcher.unsupported = true;
        } else if (event === "sign-in-rejected") {
          // Some servers answer this way when there are too many connections.
          if (!inbox) onRejected(id);
        } else if (event === "all-folders") {
          everywhere = true;
        } else if (event === "listening") {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => {
            renew = true;
            child.kill();
          }, idleWatchdog);
          if (listening) return;
          listening = Date.now();
          // Mail may have arrived while nothing was listening.
          onChange(id, folder);
          if (inbox) return;
          watcher.ready = true;
          watcher.everywhere = everywhere;
          updateFolders(watcher);
        } else if (event === "changed") {
          watcher.failures = 0;
          onChange(id, line === event ? folder : JSON.parse(line.slice(event.length)));
        }
      });
      child.once("close", () => {
        clearTimeout(watchdog);
        lines.close();
        watcher.child = undefined;
        // A connection that worked for a while starts over with a short delay.
        if (listening && Date.now() - listening > stableAfter) watcher.failures = 0;
        if (!watcher.unsupported) retry(watcher, renew);
      });
      child.on("error", () => {});
      child.stdin.on("error", () => {});
      child.stdin.write(JSON.stringify({ account, password, folder }) + "\n");
    } catch {
      retry(watcher);
    }
  }

  return {
    reconcile(accounts) {
      const next = new Map(accounts.map((account) => [account.id, account]));
      for (const [id, inbox] of [...inboxes]) {
        const account = next.get(id);
        if (account && sameConnection(inbox.account, account)) {
          inbox.account = account;
          next.delete(id);
        } else {
          stopAccount(id);
          if (!account) wanted.delete(id);
        }
      }
      for (const account of next.values()) watchAccount(account);
    },
    /** Sets the folders to watch besides the inbox, most important first. */
    setFolders(id, folders) {
      if (!Array.isArray(folders) || folders.some((name) => typeof name !== "string" || !name))
        throw new Error("Invalid folder list.");
      const others = folders.filter((name) => name.toUpperCase() !== "INBOX");
      wanted.set(id, others.slice(0, extraFolders));
      const inbox = inboxes.get(id);
      if (inbox) updateFolders(inbox);
    },
    // Connections rarely survive sleep, and a dead one can stay silent for a long time.
    refresh() {
      for (const inbox of [...inboxes.values()])
        if (!inbox.unsupported) watchAccount(inbox.account);
    },
    stop() {
      for (const id of [...inboxes.keys()]) stopAccount(id);
    },
  };
}

module.exports = { createMailWatchers };

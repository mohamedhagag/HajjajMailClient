const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

const connectTimeout = 60_000;
const idleWatchdog = 28 * 60_000;
const connectionFields = ["imapHost", "imapPort", "imapMode", "username", "provider"];

function sameConnection(previous, next) {
  return (
    connectionFields.every((key) => previous[key] === next[key]) &&
    (next.provider || previous.secret === next.secret)
  );
}

function createInboxWatchers({ executable, authenticate, onChange, onRejected }) {
  const watchers = new Map();

  function stop(watcher) {
    watchers.delete(watcher.account.id);
    clearTimeout(watcher.retry);
    watcher.child?.kill();
  }

  function retry(watcher, renew = false) {
    if (watchers.get(watcher.account.id) !== watcher) return;
    const delay = renew ? 0 : Math.min(2 ** ++watcher.failures * 1000, 60_000);
    watcher.retry = setTimeout(() => void connect(watcher), delay);
    watcher.retry.unref();
  }

  function watch(account) {
    const watcher = { account, failures: 0 };
    watchers.set(account.id, watcher);
    void connect(watcher);
  }

  async function connect(watcher) {
    const id = watcher.account.id;
    const current = () => watchers.get(id) === watcher;
    try {
      const { account, password } = await authenticate(watcher.account);
      if (!current()) return;
      const child = spawn(executable(), ["--watch-inbox"], {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
      watcher.child = child;
      let listening = false;
      let renew = false;
      let watchdog = setTimeout(() => child.kill(), connectTimeout);
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (event) => {
        if (!current()) return;
        if (event === "unsupported") {
          watcher.unsupported = true;
        } else if (event === "sign-in-rejected") {
          onRejected(id);
        } else if (event === "listening") {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => {
            renew = true;
            child.kill();
          }, idleWatchdog);
          if (!listening) onChange(id);
          listening = true;
        } else if (event === "changed") {
          watcher.failures = 0;
          onChange(id);
        }
      });
      child.once("close", () => {
        clearTimeout(watchdog);
        lines.close();
        watcher.child = undefined;
        if (!watcher.unsupported) retry(watcher, renew);
      });
      child.on("error", () => {});
      child.stdin.on("error", () => {});
      child.stdin.write(JSON.stringify({ account, password }) + "\n");
    } catch {
      retry(watcher);
    }
  }

  return {
    reconcile(accounts) {
      const next = new Map(accounts.map((account) => [account.id, account]));
      for (const [id, watcher] of watchers) {
        const account = next.get(id);
        if (account && sameConnection(watcher.account, account)) {
          watcher.account = account;
          next.delete(id);
        } else {
          stop(watcher);
        }
      }
      for (const account of next.values()) {
        watch(account);
      }
    },
    // Connections rarely survive sleep, and a dead one can stay silent for a long time.
    refresh() {
      const active = [...watchers.values()].filter((watcher) => !watcher.unsupported);
      for (const watcher of active) stop(watcher);
      for (const { account } of active) watch(account);
    },
    stop() {
      for (const watcher of watchers.values()) stop(watcher);
    },
  };
}

module.exports = { createInboxWatchers };

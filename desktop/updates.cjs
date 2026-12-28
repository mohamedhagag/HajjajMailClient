const { createHash } = require("node:crypto");
const { createWriteStream, rmSync } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const macUpdate = require("./mac-update.cjs");

const repository = "mohamedhagag/HajjajMailClient";
const allowedHosts = new Set([
  "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com",
]);
const versionParts = (tag) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag)?.slice(1).map(Number);
function compare(left, right) {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function selectUpdate(releases, current, platform, arch) {
  const installed = versionParts(current);
  if (!installed) return null;
  let best = installed;
  let selected = null;
  for (const release of releases) {
    if (release.draft || release.prerelease) continue;
    const version = versionParts(release.tag_name);
    if (!version || compare(version, best) <= 0) continue;
    const label = version.join(".");
    const filename = platform === "win32"
      ? `Hajjaj-Mail-${label}-${arch}-Setup.exe`
      : platform === "darwin"
      ? `Hajjaj-Mail-${label}-macOS-${arch}.dmg`
      : `Hajjaj-Mail-${label}-${arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : arch}.AppImage`;
    const url = `https://github.com/${repository}/releases/download/v${label}/${filename}`;
    const asset = release.assets?.find((file) =>
      file.name === filename && file.browser_download_url === url &&
      Number.isSafeInteger(file.size) && file.size > 0 && file.size <= 1024 ** 3 &&
      /^sha256:[a-f0-9]{64}$/i.test(file.digest),
    );
    if (!asset) continue;
    best = version;
    selected = { version: label, filename, url, size: asset.size, digest: asset.digest.slice(7).toLowerCase() };
  }
  return selected;
}

async function download(update, file) {
  const signal = AbortSignal.timeout(10 * 60_000);
  let url = new URL(update.url);
  for (let attempt = 0; attempt < 5; attempt++) {
    if (url.protocol !== "https:" || !allowedHosts.has(url.hostname) || url.username || url.password)
      throw new Error("GitHub returned an unexpected download address.");
    const response = await fetch(url, { redirect: "manual", signal });
    const location = response.headers.get("location");
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || !response.body) throw new Error("Could not download the update from GitHub.");
    const hash = createHash("sha256");
    let bytes = 0;
    const verify = new Transform({
      transform(chunk, _, callback) {
        bytes += chunk.length;
        if (bytes > update.size) return callback(new Error("Update size did not match GitHub’s release."));
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    const destination = createWriteStream(file, { flags: "wx", mode: 0o700 });
    await pipeline(Readable.fromWeb(response.body), verify, destination, { signal });
    if (bytes !== update.size || hash.digest("hex") !== update.digest)
      throw new Error("Update checksum did not match GitHub’s release.");
    return;
  }
  throw new Error("GitHub redirected the download too many times.");
}

const checkInterval = 60 * 60_000;
const directoryPrefix = ".hajjaj-update-";

/**
 * Checks GitHub Releases, downloads an update and installs it on request. A copy that
 * cannot replace itself, such as one in a read-only folder, opens the download instead.
 */
function createUpdater({ app, notify, restart, open, mac = macUpdate }) {
  const platform = process.platform;
  const appImage = platform === "linux" ? process.env.APPIMAGE : null;
  const supported = app.isPackaged;
  const canInstall = async () =>
    platform === "win32" ||
    Boolean(appImage && path.isAbsolute(appImage)) ||
    (platform === "darwin" && Boolean(await mac.replaceableBundle(process.execPath)));
  let state = { phase: supported ? "idle" : "unavailable" };
  let pending;
  let checkedAt = 0;
  // The update that is ready to install or download, kept while looking for a newer one.
  let found;
  const directories = new Set();

  const settled = () => found
    ? { phase: found.file ? "ready" : "available", version: found.version }
    : { phase: "current" };
  // An update that can already be installed stays on offer during later checks.
  const progress = (next) => { if (!found && state.phase !== "installing") state = next; };

  async function removeDirectory(directory) {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    directories.delete(directory);
  }

  /** Removes installers left by earlier updates. The one still running cannot be removed yet. */
  async function removeOldInstallers() {
    const base = app.getPath("temp");
    const names = await fs.readdir(base).catch(() => []);
    await Promise.all(names
      .filter((name) => name.startsWith(directoryPrefix) && !directories.has(path.join(base, name)))
      .map((name) => fs.rm(path.join(base, name), { recursive: true, force: true }).catch(() => {})));
  }

  async function fetchUpdate(update) {
    const base = appImage ? path.dirname(await fs.realpath(appImage)) : app.getPath("temp");
    const directory = await fs.mkdtemp(path.join(base, directoryPrefix));
    directories.add(directory);
    try {
      const file = path.join(directory, update.filename);
      await download(update, file);
      const handle = await fs.open(file, "r+");
      try { await handle.sync(); }
      finally { await handle.close(); }
      return { ...update, directory, file };
    } catch (error) {
      await removeDirectory(directory);
      throw error;
    }
  }

  async function check() {
    if (!supported || state.phase === "installing") return state;
    if (pending) return pending;
    progress({ phase: "checking" });
    pending = (async () => {
      try {
        if (platform === "win32" && !found) await removeOldInstallers();
        const response = await fetch(`https://api.github.com/repos/${repository}/releases?per_page=20`, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "Hajjaj-Mail-Updater" },
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error("Could not check GitHub Releases.");
        const releases = await response.json();
        checkedAt = Date.now();
        const update = selectUpdate(releases, found?.version ?? app.getVersion(), platform, process.arch);
        if (update) {
          let next = update;
          if (await canInstall()) {
            progress({ phase: "downloading", version: update.version });
            next = await fetchUpdate(update);
          }
          if (state.phase === "installing") {
            if (next.directory) await removeDirectory(next.directory);
            return state;
          }
          const previous = found;
          found = next;
          if (previous?.directory) await removeDirectory(previous.directory);
        }
        if (state.phase === "installing") return state;
        state = settled();
        if (update) {
          try { notify(update.version, state.phase); }
          catch (error) { console.warn("Could not show update notification:", error.message); }
        }
      } catch (error) {
        progress({ phase: "error", error: error.message });
      }
      return state;
    })().finally(() => { pending = undefined; });
    return pending;
  }

  /** Checks when the last successful check is at least an hour old, such as after sleep. */
  const checkIfDue = () =>
    Date.now() - checkedAt >= checkInterval ? check() : Promise.resolve(state);

  function start() {
    setTimeout(() => void check(), 10_000).unref();
    setInterval(() => void check(), checkInterval).unref();
  }

  async function install() {
    if (state.phase === "available") return open(found.url);
    if (state.phase !== "ready") return;
    const { file, directory } = found;
    state = { ...settled(), phase: "installing" };
    try {
      if (appImage) {
        const target = await fs.realpath(appImage);
        await fs.chmod(file, (await fs.stat(target)).mode & 0o777);
        await fs.rename(file, target);
        await fs.rmdir(directory).catch(() => {});
        restart(target, []);
      } else if (platform === "darwin") {
        const bundle = await mac.replaceableBundle(process.execPath);
        if (!bundle) throw new Error("This copy of Hajjaj Mail cannot be replaced.");
        await mac.replaceBundle(file, bundle);
        await removeDirectory(directory);
        restart(process.execPath, []);
      } else {
        // Install over the current copy without the setup pages, then open the app again.
        restart(file, ["--updated", "/S", "--force-run"]);
      }
    } catch (error) {
      if (platform === "darwin") {
        // macOS or the folder refused the change. Offer the disk image instead.
        console.warn("Could not replace the app:", error.message);
        await removeDirectory(directory);
        found = { version: found.version, url: found.url };
        state = settled();
        throw new Error("macOS did not allow the update. Choose Download update to install it yourself.");
      }
      state = { ...settled(), error: error.message };
      throw error;
    }
  }

  function discard() {
    for (const directory of directories) {
      if (state.phase === "installing" && directory === found.directory) continue;
      try { rmSync(directory, { recursive: true, force: true }); }
      catch (error) { console.warn("Could not remove the update download:", error.message); }
    }
  }

  return { status: () => state, check, checkIfDue, start, install, discard };
}

module.exports = { createUpdater, selectUpdate };

const { createHash } = require("node:crypto");
const { createWriteStream, rmSync } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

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

function createUpdater({ app, notify, restart }) {
  const platform = process.platform;
  const appImage = platform === "linux" ? process.env.APPIMAGE : null;
  const supported = app.isPackaged && Boolean(
    (platform === "win32" && !process.env.PORTABLE_EXECUTABLE_FILE) ||
    (appImage && path.isAbsolute(appImage)),
  );
  let state = { phase: supported ? "idle" : "unavailable" };
  let pending;
  let updateDirectory;
  let downloaded;

  async function check() {
    if (!supported || downloaded) return state;
    if (pending) return pending;
    state = { phase: "checking" };
    pending = (async () => {
      try {
        const response = await fetch(`https://api.github.com/repos/${repository}/releases?per_page=20`, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "Hajjaj-Mail-Updater" },
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error("Could not check GitHub Releases.");
        const update = selectUpdate(await response.json(), app.getVersion(), platform, process.arch);
        if (!update) return state = { phase: "current" };
        state = { phase: "downloading", version: update.version };
        const base = appImage ? path.dirname(await fs.realpath(appImage)) : app.getPath("temp");
        updateDirectory = await fs.mkdtemp(path.join(base, ".hajjaj-update-"));
        const file = path.join(updateDirectory, update.filename);
        await download(update, file);
        const handle = await fs.open(file, "r+");
        try { await handle.sync(); }
        finally { await handle.close(); }
        downloaded = file;
        state = { phase: "ready", version: update.version };
        try { notify(update.version); }
        catch (error) { console.warn("Could not show update notification:", error.message); }
      } catch (error) {
        if (updateDirectory && !downloaded) await fs.rm(updateDirectory, { recursive: true, force: true }).catch(() => {});
        state = { phase: "error", error: error.message };
      }
      return state;
    })().finally(() => { pending = undefined; });
    return pending;
  }

  async function install() {
    if (!downloaded || state.phase !== "ready") return;
    state = { ...state, phase: "installing" };
    try {
      if (appImage) {
        const target = await fs.realpath(appImage);
        await fs.chmod(downloaded, (await fs.stat(target)).mode & 0o777);
        await fs.rename(downloaded, target);
        await fs.rmdir(updateDirectory).catch(() => {});
        restart(target);
      } else {
        restart(downloaded);
      }
    } catch (error) {
      state = { ...state, phase: "ready", error: error.message };
      throw error;
    }
  }

  function discard() {
    if (updateDirectory && state.phase !== "installing") {
      try { rmSync(updateDirectory, { recursive: true, force: true }); }
      catch (error) { console.warn("Could not remove the update download:", error.message); }
    }
  }

  return { status: () => state, check, install, discard };
}

module.exports = { createUpdater, selectUpdate };

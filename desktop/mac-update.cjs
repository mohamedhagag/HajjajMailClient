const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");

const execute = promisify(execFile);
const run = (program, ...args) => execute(program, args, { timeout: 5 * 60_000 });

/** The app bundle, when it is somewhere this user can replace it. */
async function replaceableBundle(executable) {
  const bundle = path.resolve(executable, "../../..");
  // Apps opened from a disk image or from quarantine run from a read-only location.
  if (!bundle.endsWith(".app") || bundle.startsWith("/Volumes/") || bundle.includes("/AppTranslocation/"))
    return null;
  try {
    await fs.access(bundle, fs.constants.W_OK);
    await fs.access(path.dirname(bundle), fs.constants.W_OK);
    return bundle;
  } catch {
    return null;
  }
}

/** Replaces the app with the copy in a disk image, and keeps the old app if anything fails. */
async function replaceBundle(image, bundle) {
  const work = await fs.mkdtemp(path.join(path.dirname(bundle), ".hajjaj-update-"));
  const mount = path.join(work, "image");
  const next = path.join(work, "next.app");
  const previous = path.join(work, "previous.app");
  let restored = true;
  try {
    await fs.mkdir(mount);
    await run("/usr/bin/hdiutil", "attach", image, "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount);
    try {
      await run("/usr/bin/ditto", path.join(mount, "Hajjaj Mail.app"), next);
    } finally {
      await run("/usr/bin/hdiutil", "detach", mount, "-force");
    }
    await run("/usr/bin/codesign", "--verify", "--deep", "--strict", next);
    await fs.rename(bundle, previous);
    restored = false;
    try {
      await fs.rename(next, bundle);
    } catch (error) {
      await fs.rename(previous, bundle);
      restored = true;
      throw error;
    }
    restored = true;
  } finally {
    // Never delete the only remaining copy of the app.
    if (restored) await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { replaceableBundle, replaceBundle };

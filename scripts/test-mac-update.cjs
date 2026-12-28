// Replaces an installed copy with the app in a disk image. Run on macOS after building.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { replaceableBundle, replaceBundle } = require("../desktop/mac-update.cjs");

async function main() {
  const [app, image] = process.argv.slice(2).map((file) => path.resolve(file));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "hajjaj-applications-"));
  const bundle = path.join(folder, "Hajjaj Mail.app");
  const stale = path.join(bundle, "Contents", "Resources", "stale");
  try {
    execFileSync("/usr/bin/ditto", [app, bundle]);
    fs.writeFileSync(stale, "from the old version");
    assert.equal(await replaceableBundle(path.join(bundle, "Contents", "MacOS", "Hajjaj Mail")), bundle);

    const broken = path.join(folder, "broken.dmg");
    fs.writeFileSync(broken, "not a disk image");
    await assert.rejects(replaceBundle(broken, bundle));
    assert(fs.existsSync(stale), "A failed update changed the installed app.");

    await replaceBundle(image, bundle);
    assert(!fs.existsSync(stale), "The old app is still installed.");
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
    assert.deepEqual(fs.readdirSync(folder).sort(), ["Hajjaj Mail.app", "broken.dmg"]);
    console.log("macOS update checks passed.");
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

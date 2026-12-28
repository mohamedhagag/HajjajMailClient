const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { stat } = require("node:fs/promises");
const path = require("node:path");
const { version } = require("../package.json");
const { selectUpdate } = require("../desktop/updates.cjs");

const repository = "mohamedhagag/HajjajMailClient";
const tag = process.env.GITHUB_REF_NAME;
const output = process.argv[2];
const files = [
  "x64-Setup.exe",
  "x86_64.AppImage",
  "macOS-arm64.dmg",
  "macOS-x64.dmg",
].map((suffix) => "Hajjaj-Mail-" + version + "-" + suffix);

function gh(...args) {
  const command = spawnSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (command.error) throw command.error;
  if (command.status !== 0) throw new Error("GitHub CLI command failed: gh " + args.slice(0, 2).join(" "));
  return command.stdout.trim();
}

function getRelease() {
  const releases = gh(
    "api", "--paginate", "repos/" + repository + "/releases?per_page=100",
    "--jq", ".[] | select(.tag_name == " + JSON.stringify(tag) + ")",
  );
  return releases ? JSON.parse(releases) : undefined;
}

async function describeFile(name) {
  const filename = path.join(output, name);
  const { size } = await stat(filename);
  assert(size > 0, "Empty package: " + name);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return { filename, size, digest: "sha256:" + hash.digest("hex") };
}

function verifyRelease(release, local) {
  assert(release && !release.prerelease, "Expected a stable release for " + tag);
  assert.equal(release.tag_name, tag, "The release tag does not match the package version.");
  for (const name of files) {
    const asset = release.assets.find((entry) => entry.name === name);
    assert.equal(asset?.state, "uploaded", "Missing uploaded package: " + name);
    assert.match(asset.digest || "", /^sha256:[a-f0-9]{64}$/i, "Missing SHA-256: " + name);
    const expected = local?.get(name);
    if (expected) {
      assert.equal(asset.size, expected.size, "Package size changed: " + name);
      assert.equal(asset.digest, expected.digest, "Package checksum changed: " + name);
    }
  }
  // Draft asset URLs use a temporary GitHub identifier until publication.
  if (release.draft) return;
  for (const [platform, arch] of [["win32", "x64"], ["linux", "x64"], ["darwin", "arm64"], ["darwin", "x64"]]) {
    assert.equal(
      selectUpdate([release], "0.0.0", platform, arch)?.version,
      version,
      "The updater would skip the " + platform + " " + arch + " package.",
    );
  }
}

async function main() {
  assert(output, "Pass the directory containing the four desktop packages.");
  assert.equal(process.env.GITHUB_REPOSITORY, repository);
  assert.match(version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
  assert.equal(tag, "v" + version, "Publish from a tag matching package.json.");

  let release = getRelease();
  if (release && !release.draft) {
    verifyRelease(release);
    console.log("Verified existing release and updater assets: " + release.html_url);
    return;
  }
  const local = new Map(await Promise.all(files.map(async (name) => [name, await describeFile(name)])));
  if (!release) {
    gh("release", "create", tag, "--repo", repository, "--verify-tag", "--draft", "--generate-notes",
      "--title", "Hajjaj Mail " + version,
      "--notes", "Hajjaj Mail downloads new versions by itself. Choose Restart to update at the top right when you are ready. On macOS, versions before this feature need one manual update from the disk image here.");
  }
  const pending = [...local].filter(([name, expected]) => {
    const asset = release?.assets.find((entry) => entry.name === name);
    return asset?.state !== "uploaded" || asset.size !== expected.size || asset.digest !== expected.digest;
  });
  if (pending.length) {
    gh("release", "upload", tag, "--repo", repository, "--clobber",
      ...pending.map(([, { filename }]) => filename));
  }
  verifyRelease(getRelease(), local);
  gh("release", "edit", tag, "--repo", repository, "--draft=false", "--latest");
  release = getRelease();
  assert.equal(release?.draft, false);
  verifyRelease(release, local);
  console.log("Published and verified updater assets: " + release.html_url);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

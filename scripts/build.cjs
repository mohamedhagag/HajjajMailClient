const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const lockfile = require("proper-lockfile");

const project = path.resolve(__dirname, "..");
const packageManifest = "package.json";
const npmLock = "package-lock.json";
const rustFiles = ["core/Cargo.toml", "core/Cargo.lock"];
const cargoManifest = "core/Cargo.toml";

function run(program, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: project, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(`${path.basename(program)} exited with ${signal || code}.`),
        );
    });
  });
}

function node(script, ...args) {
  return run(process.execPath, script, ...args);
}

function runCli(packageName, command, ...args) {
  const metadata = require.resolve(`${packageName}/package.json`);
  return node(
    path.resolve(path.dirname(metadata), require(metadata).bin[command]),
    ...args,
  );
}

function setRustVersion(source, version, file) {
  const packageVersion = /(^name = "hajjaj-core"\r?\nversion = ")[^"]+(")/m;
  if (!packageVersion.test(source))
    throw new Error(`Cannot find the hajjaj-core version in ${file}.`);
  return source.replace(
    packageVersion,
    (_, prefix, suffix) => prefix + version + suffix,
  );
}

async function bumpVersion() {
  const files = [npmLock, ...rustFiles, packageManifest];
  const originals = await Promise.all(
    files.map((file) => fs.readFile(path.join(project, file), "utf8")),
  );
  const [npmSource, cargoSource, cargoLockSource, packageSource] = originals;
  const manifest = JSON.parse(packageSource);
  const lock = JSON.parse(npmSource);
  const current = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*))\.(0|[1-9]\d*)$/.exec(
    manifest.version,
  );
  if (!current)
    throw new Error("Use a major.minor.patch version in package.json.");
  if (!lock.packages?.[""])
    throw new Error("Cannot find the root package in package-lock.json.");

  const version = `${current[1]}.${BigInt(current[2]) + 1n}`;
  manifest.version = lock.version = lock.packages[""].version = version;
  const json = (value) => JSON.stringify(value, null, 2) + "\n";
  const updated = [
    json(lock),
    setRustVersion(cargoSource, version, rustFiles[0]),
    setRustVersion(cargoLockSource, version, rustFiles[1]),
    json(manifest),
  ];

  // Commit the authoritative version last. If interrupted, the next build can
  // regenerate the earlier files from package.json.
  const temp = await fs.mkdtemp(path.join(project, ".build-version-"));
  const applied = [];
  try {
    await Promise.all(
      files.map((_, index) =>
        Promise.all([
          fs.writeFile(path.join(temp, `previous-${index}`), originals[index]),
          fs.writeFile(path.join(temp, `next-${index}`), updated[index]),
        ]),
      ),
    );
    for (const [index, file] of files.entries()) {
      await fs.rename(
        path.join(temp, `next-${index}`),
        path.join(project, file),
      );
      applied.push(index);
    }
  } catch (error) {
    await Promise.all(
      applied.map((index) =>
        fs.rename(
          path.join(temp, `previous-${index}`),
          path.join(project, files[index]),
        ),
      ),
    );
    throw error;
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }

  console.log(`Hajjaj Mail version ${version}`);
}

async function build(target) {
  const packaging = ["directory", "release", "appimage", "portable"].includes(target);
  if (!packaging && !["web", "core", "start"].includes(target)) {
    throw new Error("Choose a build target from package.json.");
  }
  if (target === "portable" && process.platform !== "win32") {
    throw new Error("Run this command on Windows so it builds the Windows mail engine.");
  }
  const releaseLock = await lockfile.lock(project, {
    lockfilePath: path.join(project, ".build.lock"),
    stale: 30000,
    retries: { retries: 100, minTimeout: 500, maxTimeout: 3000 },
  });
  try {
    if (["release", "appimage", "portable"].includes(target)) {
      await node(path.join(__dirname, "package-oauth.cjs"));
    }
    await bumpVersion();
    if (target !== "core") {
      await runCli("typescript", "tsc", "--noEmit");
      await runCli("vite", "vite", "build");
    }
    if (target !== "web") {
      const args = ["build", "--manifest-path", cargoManifest];
      if (packaging) args.push("--release");
      await run("cargo", ...args);
    }
    if (target === "appimage") {
      await node(path.join(__dirname, "package-appimage.cjs"));
    } else if (target === "portable") {
      await runCli("electron-builder", "electron-builder", "--win", "portable");
    } else if (target === "release" && process.platform === "win32") {
      await runCli("electron-builder", "electron-builder", "--win", "nsis");
    } else if (packaging) {
      await runCli("electron-builder", "electron-builder", "--dir");
    }
  } finally {
    await releaseLock();
  }
  if (target === "start") await run(require("electron"), ".");
}

build(process.argv[2]).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

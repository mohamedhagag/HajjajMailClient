const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Arch } = require("builder-util");
const { getAppImageTools } = require("app-builder-lib/out/toolsets/linux");

const project = path.resolve(__dirname, "..");

async function packageAppImage() {
  if (
    process.platform !== "linux" ||
    !["x64", "arm64"].includes(process.arch)
  ) {
    throw new Error("Build the AppImage on a Linux x64 or ARM64 host.");
  }
  const runtimeSource = path.join(__dirname, "appimage");
  const buildScript = path.join(runtimeSource, "build-runtime.sh");
  const inputs = await Promise.all([
    fs.readFile(buildScript),
    fs.readFile(path.join(runtimeSource, "auto-extract.patch")),
  ]);
  const hash = createHash("sha256");
  for (const input of inputs) hash.update(input);
  const cache = path.join(project, "core", "target", "appimage-runtime");
  const runtime = path.join(
    cache,
    `runtime-${process.arch}-${hash.digest("hex").slice(0, 16)}`,
  );
  const appImageTools = await getAppImageTools("0.0.0", Arch[process.arch]);
  const tools = await fs.mkdtemp(
    path.join(os.tmpdir(), "hajjaj-appimage-tools-"),
  );
  try {
    if (!(await fs.stat(runtime).catch(() => null))?.size) {
      await fs.mkdir(cache, { recursive: true });
      const built = path.join(tools, "runtime");
      execFileSync("bash", [buildScript, built], {
        cwd: project,
        stdio: "inherit",
      });
      const staged = await fs.mkdtemp(path.join(cache, "build-"));
      try {
        const copy = path.join(staged, "runtime");
        await fs.copyFile(built, copy);
        await fs.rename(copy, runtime);
      } finally {
        await fs.rm(staged, { recursive: true, force: true });
      }
    }
    const hostTools = path.dirname(appImageTools.mksquashfs);
    const libraries = path.dirname(appImageTools.runtimeLibraries);
    await Promise.all([
      fs.symlink(hostTools, path.join(tools, path.basename(hostTools)), "dir"),
      fs.symlink(libraries, path.join(tools, "lib"), "dir"),
      fs.symlink(
        runtime,
        path.join(tools, path.basename(appImageTools.runtime)),
      ),
    ]);
    execFileSync(
      path.join(project, "node_modules", ".bin", "electron-builder"),
      ["--linux", "AppImage", "--publish", "never"],
      {
        cwd: project,
        env: { ...process.env, APPIMAGE_TOOLS_PATH: tools },
        stdio: "inherit",
      },
    );
  } finally {
    await fs.rm(tools, { recursive: true, force: true });
  }
}

packageAppImage().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

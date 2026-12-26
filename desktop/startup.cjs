const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const launchFlag = "--start-in-tray";
const desktopId = "app.hajjaj.mail.autostart.desktop";
const owner = "X-Hajjaj-Mail-Autostart=true";

function desktopArgument(executable) {
  if (/[\0\r\n]/.test(executable))
    throw new Error("This app path cannot be used for login startup.");
  return (
    '"' +
    executable
      .replace(/(["`$\\])/g, "\\$1")
      .replace(/\\/g, "\\\\")
      .replace(/%/g, "%%") +
    '"'
  );
}

function createStartup(
  app,
  {
    platform = process.platform,
    executable = process.execPath,
    environment = process.env,
  } = {},
) {
  const available =
    app.isPackaged && ["linux", "win32", "darwin"].includes(platform);
  const entry = () => path.join(app.getPath("appData"), "autostart", desktopId);
  const windowsOptions = {
    path: executable,
    args: [launchFlag],
  };

  async function readEntry() {
    try {
      return await fs.readFile(entry(), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return "";
      throw error;
    }
  }

  async function status() {
    if (!available) return { available, enabled: false };
    if (platform === "linux") {
      const lines = (await readEntry()).split(/\r?\n/);
      return {
        available,
        enabled: lines.includes(owner) && !lines.includes("Hidden=true"),
      };
    }
    const result = app.getLoginItemSettings(
      platform === "win32" ? windowsOptions : {},
    );
    return {
      available,
      enabled:
        result.openAtLogin &&
        (platform !== "win32" || result.executableWillLaunchAtLogin !== false),
    };
  }

  async function set(enabled) {
    if (!available)
      throw new Error(
        "Start on login is available in the packaged desktop app.",
      );
    if (platform === "linux") {
      const previous = await readEntry();
      if (previous && !previous.split(/\r?\n/).includes(owner)) {
        throw new Error("A startup entry with this name already exists.");
      }
      if (enabled) {
        const appImage = environment.APPIMAGE;
        const launchPath =
          appImage && path.isAbsolute(appImage) ? appImage : executable;
        const file = entry();
        const temp = file + "." + randomUUID() + ".tmp";
        const content = [
          "[Desktop Entry]",
          "Type=Application",
          "Name=Hajjaj Mail",
          "Terminal=false",
          `Exec=${desktopArgument(launchPath)} ${launchFlag}`,
          owner,
          "",
        ].join("\n");
        await fs.mkdir(path.dirname(file), { recursive: true });
        try {
          await fs.writeFile(temp, content, { mode: 0o644, flag: "wx" });
          await fs.rename(temp, file);
        } finally {
          await fs.rm(temp, { force: true });
        }
      } else if (previous) {
        await fs.rm(entry(), { force: true });
      }
    } else {
      app.setLoginItemSettings(
        platform === "win32"
          ? { ...windowsOptions, openAtLogin: enabled, enabled }
          : { openAtLogin: enabled },
      );
    }
    return status();
  }

  function shouldHide(args) {
    return (
      args.includes(launchFlag) ||
      (available &&
        platform === "darwin" &&
        !!app.getLoginItemSettings().wasOpenedAtLogin)
    );
  }

  return { status, set, shouldHide };
}

module.exports = { createStartup };

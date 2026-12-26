const { readFile } = require("node:fs/promises");
const { writeFileSync, renameSync } = require("node:fs");

const defaultSize = { width: 1450, height: 920 };
const minimumSize = { width: 620, height: 540 };

async function readWindowState(file) {
  try {
    const { bounds, maximized } = JSON.parse(await readFile(file, "utf8"));
    if (
      bounds &&
      [bounds.x, bounds.y, bounds.width, bounds.height].every(
        (value) => Number.isInteger(value) && Math.abs(value) <= 0x7fffffff,
      ) &&
      bounds.width > 0 &&
      bounds.height > 0
    ) {
      return { bounds, maximized: maximized === true };
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn("Could not read main window state:", error.message);
    }
  }
  return null;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function windowBounds(screen, bounds) {
  const display = bounds
    ? screen.getDisplayMatching(bounds)
    : screen.getPrimaryDisplay();
  const area = display.workArea;
  const minWidth = Math.min(minimumSize.width, area.width);
  const minHeight = Math.min(minimumSize.height, area.height);
  const width = clamp(bounds?.width ?? defaultSize.width, minWidth, area.width);
  const height = clamp(
    bounds?.height ?? defaultSize.height,
    minHeight,
    area.height,
  );
  const position = bounds
    ? {
        x: clamp(bounds.x, area.x, area.x + area.width - width),
        y: clamp(bounds.y, area.y, area.y + area.height - height),
      }
    : {};
  return { ...position, width, height, minWidth, minHeight };
}

function saveWindowState(file, window) {
  if (!window.isVisible() && !window.isMinimized()) return;
  const state = {
    bounds: window.getNormalBounds(),
    maximized: window.isMaximized(),
  };
  try {
    const temporary = file + ".tmp";
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    console.warn("Could not save main window state:", error.message);
  }
}

module.exports = { readWindowState, saveWindowState, windowBounds };

const markers = {
  mail: { x: 24, y: 8, color: [0xe5, 0x39, 0x35] },
  update: { x: 24, y: 24, color: [0x2e, 0xa0, 0x43] },
};
const dotRadius = 6;
const ringRadius = 7.5;

/** Draws a ringed dot on a premultiplied BGRA bitmap for each active marker. */
function drawMarkers(bitmap, width, height, active) {
  const output = Buffer.from(bitmap);
  const scale = width / 32;
  const coverage = (radius, distance) => Math.min(1, Math.max(0, radius * scale - distance + 0.5));
  for (const [name, { x, y, color: [red, green, blue] }] of Object.entries(markers)) {
    if (!active[name]) continue;
    for (let row = 0; row < height; row++) {
      for (let column = 0; column < width; column++) {
        const distance = Math.hypot(column + 0.5 - x * scale, row + 0.5 - y * scale);
        const offset = (row * width + column) * 4;
        for (const [radius, paint] of [[ringRadius, [255, 255, 255]], [dotRadius, [blue, green, red]]]) {
          const alpha = coverage(radius, distance);
          if (!alpha) continue;
          for (const [channel, value] of [...paint, 255].entries())
            output[offset + channel] = Math.round(value * alpha + output[offset + channel] * (1 - alpha));
        }
      }
    }
  }
  return output;
}

function trayLabel({ unread, update, ready }) {
  return [
    "Hajjaj Mail",
    unread && `${unread} unread`,
    update && `Version ${update} is ${ready ? "ready to install" : "available"}`,
  ].filter(Boolean).join(" — ");
}

/** New mail is marked until the window is opened or everything has been read. */
function createMailMarker() {
  let unread = 0;
  let fresh = false;
  return {
    count(next, watching) {
      if (!next) fresh = false;
      else if (next > unread && !watching) fresh = true;
      unread = next;
    },
    seen: () => { fresh = false; },
    status: () => ({ unread, fresh }),
  };
}

module.exports = { createMailMarker, drawMarkers, trayLabel };

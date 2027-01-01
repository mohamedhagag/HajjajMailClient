const fs = require("node:fs/promises");
const path = require("node:path");

const sizeLimit = 10 * 1024 * 1024;
const timeout = 20_000;

// webcal: names a calendar without saying whether its server uses HTTPS, so try that first.
function addresses(text) {
  const invalid = new Error("Enter a calendar link that starts with webcal:// or https://.");
  let url;
  try {
    url = new URL(String(text).trim());
  } catch {
    throw invalid;
  }
  if (url.username || url.password)
    throw new Error("Calendar links with a username and password are not supported.");
  const rest = url.href.slice(url.protocol.length);
  if (!rest.startsWith("//") || !url.host) throw invalid;
  if (url.protocol === "webcal:") return ["https:" + rest, "http:" + rest];
  if (url.protocol === "webcals:") return ["https:" + rest];
  if (url.protocol === "https:" || url.protocol === "http:") return [url.href];
  throw invalid;
}

async function read(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > sizeLimit) throw new Error("This calendar is larger than 10 MB.");
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function fetchCalendar(text, fetch) {
  let response;
  for (const address of addresses(text)) {
    try {
      response = await fetch(address, {
        credentials: "omit",
        cache: "no-store",
        headers: { Accept: "text/calendar, */*;q=0.5" },
        signal: AbortSignal.timeout(timeout),
      });
      break;
    } catch {
      // The next address is tried. Reasons can contain the link, which may be private.
    }
  }
  if (!response) throw new Error("The calendar server could not be reached.");
  if (!response.ok)
    throw new Error(
      [401, 403].includes(response.status)
        ? "This calendar is private. Ask its owner for a public or secret link."
        : [404, 410].includes(response.status)
          ? "This calendar no longer exists at this address."
          : `The calendar server answered with error ${response.status}.`,
    );
  const data = await read(response);
  if (!/^\s*BEGIN:VCALENDAR/i.test(data))
    throw new Error("This link does not lead to a calendar.");
  return data;
}

// Keeps the last copy of each subscribed calendar for use without a connection.
function createCalendarLinks({ directory, fetch }) {
  const file = (id) => {
    if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) throw new Error("Unknown calendar.");
    return path.join(directory(), `${id}.ics`);
  };
  return {
    open: (address) => fetchCalendar(address, fetch),
    async refresh(id, address) {
      const target = file(id);
      const data = await fetchCalendar(address, fetch);
      await fs.mkdir(directory(), { recursive: true, mode: 0o700 });
      await fs.writeFile(target + ".tmp", data, { mode: 0o600 });
      await fs.rename(target + ".tmp", target);
      return data;
    },
    saved: (id) =>
      fs.readFile(file(id), "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      }),
    remove: (id) => fs.rm(file(id), { force: true }),
  };
}

module.exports = { addresses, createCalendarLinks, fetchCalendar };

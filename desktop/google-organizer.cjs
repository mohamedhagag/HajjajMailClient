const api = {
  calendar: "https://www.googleapis.com/calendar/v3/",
  contacts: "https://people.googleapis.com/v1/",
  tasks: "https://tasks.googleapis.com/tasks/v1/",
};
const labels = {
  calendar: "Google Calendar",
  contacts: "Google Contacts",
  tasks: "Google Tasks",
};
const labelFor = (url) =>
  url.hostname === "people.googleapis.com"
    ? labels.contacts
    : url.hostname === "tasks.googleapis.com"
      ? labels.tasks
      : labels.calendar;

function urlFor(...segments) {
  return new URL(segments.map(encodeURIComponent).join("/"), api.calendar);
}

async function request(token, url, { method = "GET", data, etag } = {}) {
  const label = labelFor(url);
  const response = await fetch(url, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: `Bearer ${token}`,
      ...(etag ? { "If-Match": etag } : {}),
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    const reason =
      result.error?.details?.find((detail) => detail.reason)?.reason ||
      result.error?.errors?.[0]?.reason;
    if (response.status === 412) {
      throw new Error(`This item changed in ${label}. Sync it and try again.`);
    }
    if (reason === "accessNotConfigured" || reason === "SERVICE_DISABLED") {
      throw new Error(
        `The ${label} API is disabled for the Hajjaj Mail project.`,
      );
    }
    if (response.status === 401) {
      throw new Error(`Reconnect Gmail in Settings to renew ${label} access.`);
    }
    if (
      response.status === 403 &&
      !["rateLimitExceeded", "userRateLimitExceeded"].includes(reason)
    ) {
      throw new Error(`${label} denied access to this item or operation.`);
    }
    throw new Error(`${label} request failed (HTTP ${response.status}).`);
  }
  return response.status === 204 ? null : response.json();
}

async function pages(token, url, field = "items") {
  const items = [];
  const seen = new Set();
  while (true) {
    const page = await request(token, url);
    items.push(...(page[field] || []));
    if (!page.nextPageToken) return items;
    if (seen.has(page.nextPageToken))
      throw new Error("Google returned a repeated calendar page.");
    seen.add(page.nextPageToken);
    url.searchParams.set("pageToken", page.nextPageToken);
  }
}

async function list(token) {
  const url = urlFor("users", "me", "calendarList");
  url.searchParams.set("maxResults", "250");
  return (await pages(token, url))
    .filter((item) => item.id && item.accessRole !== "freeBusyReader")
    .map((item) => ({
      id: item.id,
      name: item.summaryOverride || item.summary || item.id,
      primary: !!item.primary,
      writable: ["owner", "writer", "writerWithoutPrivateAccess"].includes(
        item.accessRole,
      ),
    }))
    .sort(
      (a, b) =>
        Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name),
    );
}

async function events(token, calendarId, { start, end }) {
  const startTime = new Date(start);
  const endTime = new Date(end);
  const span = endTime.getTime() - startTime.getTime();
  if (!Number.isFinite(span) || span <= 0 || span > 60 * 86400000) {
    throw new Error("Invalid calendar date range.");
  }
  const url = urlFor("calendars", calendarId, "events");
  url.search = new URLSearchParams({
    singleEvents: "true",
    timeMin: startTime.toISOString(),
    timeMax: endTime.toISOString(),
    maxResults: "2500",
  }).toString();
  return (await pages(token, url)).filter(
    (item) => item.id && item.start && item.status !== "cancelled",
  );
}

function write(token, calendarId, { id, etag, data }) {
  if (id && !etag) throw new Error("Sync this event before editing it.");
  const url = id
    ? urlFor("calendars", calendarId, "events", id)
    : urlFor("calendars", calendarId, "events");
  return request(token, url, { method: id ? "PATCH" : "POST", etag, data });
}

function remove(token, calendarId, { id, etag }) {
  if (!id || !etag) throw new Error("Sync this event before deleting it.");
  return request(token, urlFor("calendars", calendarId, "events", id), {
    method: "DELETE",
    etag,
  });
}

async function contacts(token) {
  const url = new URL("people/me/connections", api.contacts);
  url.search = new URLSearchParams({
    personFields: "names,emailAddresses,addresses",
    sources: "READ_SOURCE_TYPE_CONTACT",
    pageSize: "1000",
  }).toString();
  return pages(token, url, "connections");
}

function taskUrl(...segments) {
  return new URL(segments.map(encodeURIComponent).join("/"), api.tasks);
}

async function taskLists(token) {
  return pages(token, new URL("users/@me/lists", api.tasks));
}

function tasks(token, listId) {
  const url = taskUrl("lists", listId, "tasks");
  url.search = new URLSearchParams({
    maxResults: "100",
    showCompleted: "true",
    showHidden: "true",
  }).toString();
  return pages(token, url);
}

function writeTask(token, listId, { id, etag, data }) {
  if (id && !etag) throw new Error("Sync this task before editing it.");
  const url = id
    ? taskUrl("lists", listId, "tasks", id)
    : taskUrl("lists", listId, "tasks");
  return request(token, url, { method: id ? "PATCH" : "POST", etag, data });
}

function removeTask(token, listId, { id, etag }) {
  if (!id || !etag) throw new Error("Sync this task before deleting it.");
  return request(token, taskUrl("lists", listId, "tasks", id), {
    method: "DELETE",
    etag,
  });
}

module.exports = {
  list,
  events,
  write,
  remove,
  contacts,
  taskLists,
  tasks,
  writeTask,
  removeTask,
};

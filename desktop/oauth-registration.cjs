const fs = require("node:fs");
const path = require("node:path");

const registrationFile = "oauth.registration.json";

function readRegistration(
  directory,
  filename = path.join(directory, registrationFile),
) {
  let source;
  try {
    source = fs.readFileSync(filename, "utf8");
  } catch (error) {
    if (
      error.code === "ENOENT" &&
      filename === path.join(directory, registrationFile)
    )
      return {};
    throw new Error("Could not read the Hajjaj Mail OAuth registration file.");
  }

  let data;
  try {
    data = JSON.parse(source);
  } catch {
    throw new Error(
      "The Hajjaj Mail OAuth registration file contains invalid JSON.",
    );
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(
      "Expected an object with Gmail and Outlook registration entries.",
    );
  }

  const registrations = {};
  if (Object.hasOwn(data, "gmail")) {
    // Accept Google's downloaded Desktop app JSON inside the Gmail entry.
    const client = data.gmail?.installed ?? data.gmail;
    const clientId = client?.clientId ?? client?.client_id;
    const clientSecret = client?.clientSecret ?? client?.client_secret ?? "";
    if (
      typeof clientId !== "string" ||
      !/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
      typeof clientSecret !== "string" ||
      /\s/.test(clientSecret)
    ) {
      throw new Error(
        "The Gmail registration must contain a Google Desktop app client ID.",
      );
    }
    registrations.gmail = { clientId, clientSecret };
  }
  if (Object.hasOwn(data, "outlook")) {
    const clientId = data.outlook?.clientId ?? data.outlook?.appId;
    if (
      typeof clientId !== "string" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId)
    ) {
      throw new Error(
        "The Outlook registration must contain a Microsoft Entra application client ID.",
      );
    }
    registrations.outlook = { clientId };
  }
  return registrations;
}

function requireGmail(registrations) {
  if (!registrations.gmail) {
    throw new Error(
      `Add the Hajjaj Mail Gmail registration to ${registrationFile} before building a release.`,
    );
  }
}

module.exports = { readRegistration, requireGmail, registrationFile };

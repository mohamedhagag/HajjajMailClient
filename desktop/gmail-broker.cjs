const fs = require("node:fs");
const path = require("node:path");
const oauth = require("./oauth.cjs");

const brokerFile = "gmail-broker.json";

function brokerUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new Error("The Gmail sign-in service requires a public HTTPS URL.");
  url.pathname = url.pathname.replace(/\/*$/, "/");
  return url.href;
}

function readBroker(directory) {
  try {
    const { url } = JSON.parse(fs.readFileSync(path.join(directory, brokerFile), "utf8"));
    return brokerUrl(url);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function createBroker(url) {
  async function request(route, data) {
    let response;
    try {
      response = await fetch(new URL(route, url), {
        ...(data && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(25000),
      });
    } catch {
      throw new Error("Could not reach the Gmail sign-in service. Try again shortly.");
    }
    const result = await response.json().catch(() => ({}));
    if (response.ok && result && typeof result === "object") return result;
    const reconnect = result?.error === "reconnect";
    const error = new Error(
      reconnect
        ? "Gmail sign-in expired. Reconnect this account in Settings."
        : response.status === 429
          ? "The Gmail sign-in service is busy. Try again shortly."
          : "The Gmail sign-in service could not complete the request. Try again shortly.",
    );
    error.reconnect = reconnect;
    throw error;
  }

  function tokens(result) {
    const { accessToken, refreshHandle, expiresAt, scopes } = result;
    if (
      typeof accessToken !== "string" || !accessToken ||
      typeof refreshHandle !== "string" || !refreshHandle ||
      !Number.isFinite(expiresAt) || expiresAt <= Date.now() ||
      (scopes !== undefined && (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== "string")))
    ) {
      throw new Error("The Gmail sign-in service returned an invalid token response.");
    }
    return { accessToken, refreshHandle, expiresAt, scopes };
  }

  return {
    async authorize(email, openBrowser) {
      const { clientId } = await request("v1/gmail/client");
      if (typeof clientId !== "string" || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId))
        throw new Error("The Gmail sign-in service is missing its Google registration.");
      const result = await oauth.authorize(
        "gmail", email, { clientId }, openBrowser,
        async (grant) => tokens(await request("v1/gmail/token", grant)),
      );
      return { ...result, broker: url };
    },
    async refresh(stored) {
      if (stored.expiresAt > Date.now() + 60000) return stored;
      if (stored.broker !== url) {
        const error = new Error("The Gmail sign-in service has changed. Reconnect this account in Settings.");
        error.reconnect = true;
        throw error;
      }
      const renewed = tokens(await request("v1/gmail/refresh", { refreshHandle: stored.refreshHandle }));
      return { ...stored, ...renewed, scopes: renewed.scopes ?? stored.scopes };
    },
  };
}

module.exports = { brokerFile, brokerUrl, readBroker, createBroker };

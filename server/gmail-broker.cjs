const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { readRegistration } = require("../desktop/oauth-registration.cjs");
const { exchange, gmailMailScope, providers } = require("../desktop/oauth.cjs");

const handleContext = Buffer.from("hajjaj-mail/gmail/refresh/v1");
const maxBody = 8192;
const credentialsError = Symbol("credentials");

function createGmailBroker({ registration, key, exchangeToken = exchange }) {
  if (!registration?.clientId || !registration.clientSecret || key?.length !== 32)
    throw new Error("Configure the Gmail registration and a 32-byte broker key.");

  const credentials = {
    client_id: registration.clientId,
    client_secret: registration.clientSecret,
  };
  let active = 0;

  function seal(refreshToken) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(handleContext);
    const encrypted = Buffer.concat([cipher.update(refreshToken, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
  }

  function unseal(value) {
    if (typeof value !== "string" || !/^[\w-]{39,4096}$/.test(value))
      throw credentialsError;
    const input = Buffer.from(value, "base64url");
    if (input.toString("base64url") !== value) throw credentialsError;
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, input.subarray(0, 12), {
        authTagLength: 16,
      });
      decipher.setAAD(handleContext);
      decipher.setAuthTag(input.subarray(12, 28));
      return Buffer.concat([decipher.update(input.subarray(28)), decipher.final()]).toString("utf8");
    } catch {
      throw credentialsError;
    }
  }

  function respond(res, status, result) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify(result));
  }

  async function readRequest(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBody) throw new Error("Request too large.");
      chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Invalid request.");
    return value;
  }

  const server = createServer({
    requestTimeout: 12000,
    headersTimeout: 10000,
    connectionsCheckingInterval: 1000,
  }, async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/gmail/client")
      return respond(res, 200, { clientId: registration.clientId });

    const initial = req.url === "/v1/gmail/token";
    if (req.method !== "POST" || (!initial && req.url !== "/v1/gmail/refresh"))
      return respond(res, 404, { error: "not_found" });
    if (Number(req.headers["content-length"]) > maxBody)
      return respond(res, 413, { error: "invalid_request" });
    if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
      return respond(res, 415, { error: "invalid_request" });
    if (active >= 32)
      return respond(res, 429, { error: "busy" });

    active++;
    try {
      let data;
      try {
        data = await readRequest(req);
      } catch {
        return respond(res, 400, { error: "invalid_request" });
      }

      let refresh;
      let fields;
      if (initial) {
        const { code, verifier, redirect } = data;
        const port = typeof redirect === "string"
          ? /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/$/.exec(redirect)
          : null;
        if (
          !port || Number(port[1]) > 65535 ||
          typeof code !== "string" || !/^[!-~]{1,2048}$/.test(code) ||
          typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
        ) {
          return respond(res, 400, { error: "invalid_request" });
        }
        fields = { grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect };
      } else {
        refresh = unseal(data.refreshHandle);
        fields = { grant_type: "refresh_token", refresh_token: refresh };
      }
      const token = await exchangeToken(providers.gmail, { ...credentials, ...fields });
      if (!token.refreshToken || (initial && token.scopes && !token.scopes.includes(gmailMailScope)))
        return respond(res, 403, { error: "reconnect" });
      respond(res, 200, {
        accessToken: token.accessToken,
        expiresAt: token.expiresAt,
        scopes: token.scopes,
        refreshHandle: token.refreshToken === refresh ? data.refreshHandle : seal(token.refreshToken),
      });
    } catch (error) {
      const reconnect = error === credentialsError || error?.reconnect === true;
      respond(res, reconnect ? 401 : 502, { error: reconnect ? "reconnect" : "provider_unavailable" });
    } finally {
      active--;
    }
  });
  server.maxHeadersCount = 40;
  return server;
}

if (require.main === module) {
  const directory = process.env.CREDENTIALS_DIRECTORY;
  const filename = process.env.HAJJAJ_OAUTH_REGISTRATION_FILE
    ?? (directory && path.join(directory, "registration.json"));
  const hex = process.env.HAJJAJ_GMAIL_BROKER_KEY
    ?? (directory ? readFileSync(path.join(directory, "broker.key"), "utf8").trim() : "");
  const port = Number(process.env.PORT ?? 8789);
  if (!filename || !/^[0-9a-f]{64}$/i.test(hex) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Set the registration file, 32-byte hex broker key, and a valid port.");
  }
  const { gmail } = readRegistration(path.dirname(filename), filename);
  createGmailBroker({ registration: gmail, key: Buffer.from(hex, "hex") })
    .listen(port, "127.0.0.1", () => console.log(`Gmail sign-in service listening on loopback port ${port}.`));
}

module.exports = { createGmailBroker };

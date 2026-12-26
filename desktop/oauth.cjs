const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const { createServer } = require("node:http");
const { once } = require("node:events");

const gmailMailScope = "https://mail.google.com/";
const googleCalendarScopes = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];
const googleContactsScope = "https://www.googleapis.com/auth/contacts.readonly";
const googleTasksScope = "https://www.googleapis.com/auth/tasks";
const providers = {
  gmail: {
    authorization: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: [
      gmailMailScope,
      ...googleCalendarScopes,
      googleContactsScope,
      googleTasksScope,
    ].join(" "),
    imap: "imap.gmail.com",
    smtp: "smtp.gmail.com",
  },
  outlook: {
    authorization:
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope:
      "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access",
    imap: "outlook.office365.com",
    smtp: "smtp-mail.outlook.com",
  },
};

async function exchange(provider, fields) {
  let response;
  try {
    response = await fetch(provider.token, {
      method: "POST",
      body: new URLSearchParams(fields),
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Error(
      "Could not reach the sign-in provider. Check your connection.",
    );
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.access_token !== "string") {
    const error = new Error(
      result.error === "invalid_grant"
        ? "The provider sign-in expired. Reconnect this account in Settings."
        : "The provider rejected sign-in. Check the OAuth app registration and account permissions.",
    );
    error.reconnect =
      result.error === "invalid_grant" || result.error === "invalid_client";
    throw error;
  }
  return {
    accessToken: result.access_token,
    refreshToken: result.refresh_token || fields.refresh_token,
    expiresAt: Date.now() + (Number(result.expires_in) || 3600) * 1000,
    ...(typeof result.scope === "string"
      ? { scopes: result.scope.split(/\s+/).filter(Boolean) }
      : {}),
  };
}

async function authorize(kind, email, registration, openBrowser, exchangeCode) {
  const { clientId, clientSecret = "" } = registration;
  const provider = providers[kind];
  if (!provider || !clientId)
    throw new Error(
      "This build has no Hajjaj Mail registration for this provider.",
    );
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const server = createServer();
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const redirect = `http://${kind === "gmail" ? "127.0.0.1" : "localhost"}:${server.address().port}/`;
  let timer;
  try {
    const callback = new Promise((resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error("Browser sign-in timed out. Try connecting again.")),
        180000,
      );
      server.on("request", (req, res) => {
        let url;
        try {
          url = new URL(req.url, redirect);
        } catch {
          /* invalid request target */
        }
        const returned = Buffer.from(url?.searchParams.get("state") || "");
        const expected = Buffer.from(state);
        if (
          req.method !== "GET" ||
          url?.pathname !== "/" ||
          req.headers.host !== new URL(redirect).host ||
          url.origin !== new URL(redirect).origin ||
          returned.length !== expected.length ||
          !timingSafeEqual(returned, expected)
        ) {
          res.writeHead(400, {
            "Content-Type": "text/plain",
            "Cache-Control": "no-store",
          });
          res.end("Invalid sign-in callback.");
          return;
        }
        const code = url.searchParams.get("code");
        res.writeHead(code ? 200 : 400, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": "default-src 'none'",
        });
        res.end(
          code
            ? "Return to Hajjaj Mail to finish connecting your mailbox."
            : "Sign-in did not complete. You can return to Hajjaj Mail.",
        );
        if (code) resolve(code);
        else reject(new Error("Sign-in was canceled or consent was denied."));
      });
    });
    const authorization = new URL(provider.authorization);
    authorization.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: "code",
      scope: provider.scope,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      login_hint: email,
      ...(kind === "gmail"
        ? { access_type: "offline", prompt: "consent" }
        : { prompt: "select_account" }),
    }).toString();
    const [, code] = await Promise.all([
      openBrowser(authorization.href),
      callback,
    ]);
    const credentials = {
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret } : {}),
    };
    const tokens = exchangeCode
      ? await exchangeCode({ code, redirect, verifier })
      : await exchange(provider, {
          ...credentials,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirect,
          code_verifier: verifier,
        });
    if (!tokens.refreshToken && !tokens.refreshHandle)
      throw new Error(
        "The provider did not grant offline access. Reconnect and approve the requested mail permissions.",
      );
    const scopes = tokens.scopes ?? provider.scope.split(" ");
    if (kind === "gmail" && !scopes.includes(gmailMailScope)) {
      throw new Error(
        "Gmail access was declined. Reconnect and allow mail access to continue.",
      );
    }
    return exchangeCode
      ? { ...tokens, scopes }
      : { ...tokens, scopes, clientId, clientSecret };
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

async function refresh(kind, stored) {
  if (stored.expiresAt > Date.now() + 60000) return stored;
  const tokens = await exchange(providers[kind], {
    grant_type: "refresh_token",
    refresh_token: stored.refreshToken,
    client_id: stored.clientId,
    ...(stored.clientSecret ? { client_secret: stored.clientSecret } : {}),
    ...(kind === "outlook" ? { scope: providers[kind].scope } : {}),
  });
  return { ...stored, ...tokens };
}

function googlePermissions(scopes) {
  return {
    calendar: googleCalendarScopes.every((scope) => scopes?.includes(scope)),
    contacts: !!scopes?.includes(googleContactsScope),
    tasks: !!scopes?.includes(googleTasksScope),
  };
}

module.exports = { providers, authorize, exchange, refresh, googlePermissions, gmailMailScope };

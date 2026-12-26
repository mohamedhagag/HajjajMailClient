# Hajjaj Mail

A desktop workspace for IMAP mail, SMTP submission, CalDAV calendars and tasks, and CardDAV contacts. A Rust core handles the protocols and the SQLite mail cache. Electron provides the system tray, desktop notifications, and the React interface.

## Run

Use Node.js 22.12+ and a stable Rust toolchain. You may need the OpenSSL development package and `pkg-config` on Linux.

```sh
npm ci
npm start
```

Open **Settings → Accounts → Add account** to connect a mailbox. The sample workspace is available before you connect your first account. Use **Settings → Appearance** for light, dark, or system colors, and press **?** to open the keyboard shortcut guide. Close the window to leave it running in the tray. Choose **Quit** in the tray menu to stop background mail checks and reminders.

Run `npm run web` to work on the sample workspace in a browser. Live accounts, the tray, and native notifications are available in the desktop app. Run `npm run package` to make an unpacked desktop build for the current OS and architecture.

On Windows and macOS, run `npm run package:release` on the target OS to build the desktop app with Gmail sign-in. Open **Settings → Startup → Start on login** to launch the packaged app in the tray or menu bar when you sign in. For reliable macOS login-item behavior, sign and notarize the app. [Electron login item settings](https://www.electronjs.org/docs/latest/api/app#appsetloginitemsettingssettings-macos-windows)

On Linux x86-64 or ARM64, run `npm run package:appimage` to build a Gmail-enabled AppImage for the host architecture. The first build uses Podman or Docker to compile the AppImage runtime. The executable AppImage is written to `release/` and falls back to temporary extraction automatically when mounting is unavailable.

The Linux AppImage advertises `mailto:` support when integrated into the desktop. Set Hajjaj Mail as your default email client in your desktop settings. On Windows, the release installer registers Hajjaj Mail for `MAILTO`. Choose it under **Settings → Apps → Default apps** after installation. Email links open a new draft even when Hajjaj Mail is running in the tray.

Each build command increments the patch version once and keeps the npm and Rust manifests and lockfiles in sync. The Vite development server started with `npm run web` leaves the version alone.

## Connect a server

- Enter an IMAP host and port, typically **993** for implicit TLS or **143** for STARTTLS. Enter the SMTP submission host and port, typically **587** for STARTTLS or **465** for implicit TLS.
- Use a password or provider-issued app password. Credentials are protected by the OS credential store. On Linux, unlock KWallet or another supported keyring before saving an account.
- Set a **Sent folder** to copy submitted messages to that IMAP folder. Leave the field blank when your server saves its own Sent copy.
- Hajjaj Mail looks for CalDAV and CardDAV when you add an IMAP account. It checks secure DNS service records, well-known URLs, and common groupware paths on the mail provider’s domain. Enter either URL manually under **Accounts → Optional server settings** if discovery misses it or your provider uses a different domain. [DAV service discovery](https://www.rfc-editor.org/rfc/rfc6764.html)
- Open **Settings → DAV resources** to see the configured URLs and synced calendars and address books. DAV uses the same saved username and password as mail. Saving a new mail password applies it to both services. Tasks require a calendar that accepts `VTODO`.

## Gmail OAuth

Open **Settings → Accounts → Add account**, choose **Gmail**, and continue in your browser. The app uses the publisher's OAuth registration and saves account tokens through the OS credential store. Choose **Other mail server** for manual IMAP/SMTP setup.

Google asks for Gmail, Calendar, Contacts, and Tasks access in the same sign-in flow. Hajjaj Mail discovers and syncs the services you approve. If you connected Gmail before this update, connect the same address again in Settings to grant the new permissions. Google Contacts syncs read-only, including names, email addresses, and postal addresses. Google Tasks and writable Google calendars can be edited from the app.

Calendar, Contacts, and Tasks each have a resource sidebar. Uncheck a calendar, address book, or task list to hide it on this device. Check it again to resume showing and syncing it. A CalDAV collection that serves both events and tasks can be hidden independently in each view.

Accounts and calendars are assigned colors automatically. Change an account’s color in **Settings → Accounts**, or pick a calendar color in the Calendar sidebar.

### Configure the release once

Register Hajjaj Mail with a Google OAuth client of type **Desktop app**. Enable the Google Calendar API, People API, and Google Tasks API in the same Cloud project. The default scopes are listed in [desktop/oauth.cjs](desktop/oauth.cjs). While the Google project is in testing, add each consenting Gmail mailbox as a test user. Include the requested sensitive and restricted scopes in Google's verification process before public distribution. [Google desktop OAuth setup](https://developers.google.com/identity/protocols/oauth2/native-app) · [Gmail mail scope](https://developers.google.com/workspace/gmail/imap/xoauth2-protocol)

Create a local, Git-ignored `oauth.registration.json` at the project root.

```json
{
  "gmail": {
    "clientId": "<Google Desktop app client ID>",
    "clientSecret": "<Desktop client secret, if provided>"
  }
}
```

You can also place Google's downloaded Desktop app JSON under the `gmail` key. Keep mailbox tokens and confidential server credentials out of this file. Packaged resources are readable on the device, so the registration must be a public desktop client.

Run `npm run package:release` to require and bundle the Gmail registration. A build server can supply the file through `HAJJAJ_OAUTH_REGISTRATION_FILE`. The app lists the mailbox folders before saving a new Gmail account. A development build made with `npm run package` can use manual account setup without a Gmail registration.

## Compose and send offline

The desktop editor opens in its own window and saves rich text as part of a draft. Outgoing messages include HTML and plain-text versions encoded as UTF-8. Each paragraph automatically follows its first strong directional character. Choose **LTR** or **RTL** to override it, or **Auto** to restore detection. Use **Table** to insert a table and manage rows, columns, headers, and cells.

**Send** saves messages and attachments in the SQLite outbox before submission. While the app is running, including in the tray, it retries connection failures and transient SMTP rejections. Quit and reopen to resume the queue. Open **Outbox** to retry or cancel a message. Interrupted SMTP submissions whose delivery cannot be verified require confirmation before retrying.

## Calendar invitations

Create an event **On this device**, enter guest email addresses, and choose **Save and invite**. Updates and cancellations for that meeting queue iCalendar email messages in the Outbox. Open an incoming invitation to accept, mark tentative, or decline. The app records your decision locally and queues a reply. Open guest replies or cancellations to apply them to the event. [iCalendar scheduling](https://www.rfc-editor.org/rfc/rfc5546.html) · [Scheduling over email](https://www.rfc-editor.org/rfc/rfc6047.html)

Email invitations operate on locally stored events and whole series. CalDAV events still sync independently.

## Compatibility

Mail supports multiple accounts, cached reading and search, per-folder sync, unread and starred flags, local drafts, replies and forwards, attachments, and archive and trash actions. Initial sync downloads up to 100 messages per folder, with **Load older** extending the local view to 500. Calendar provides a month view, daily agenda, recurring events, and local reminders. Server-backed organizer edits use ETags to detect concurrent changes.

The desktop package was verified on Linux. Gmail OAuth was verified by listing folders in a real mailbox.

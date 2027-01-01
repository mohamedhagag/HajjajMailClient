# Hajjaj Mail

A desktop workspace for IMAP mail, SMTP submission, CalDAV calendars and tasks, and CardDAV contacts. A Rust core handles the protocols and the SQLite mail cache. Electron provides the system tray, desktop notifications, and the React interface.

![Hajjaj Mail inbox and message reader in the light theme](docs/screenshots/mail.png)

## Run

Download Hajjaj Mail from [GitHub Releases](https://github.com/mohamedhagag/HajjajMailClient/releases).

| Platform | Download | How to open |
| --- | --- | --- |
| Linux x86-64 | [v0.5.55 AppImage](https://github.com/mohamedhagag/HajjajMailClient/releases/download/v0.5.55/Hajjaj-Mail-0.5.55-x86_64.AppImage) | Make it executable in your file manager, then open it. |
| Windows x64 | [v0.5.55 Setup EXE](https://github.com/mohamedhagag/HajjajMailClient/releases/download/v0.5.55/Hajjaj-Mail-0.5.55-x64-Setup.exe) | Run it, choose a folder, and finish setup. You don’t need an administrator account. |
| macOS Apple Silicon | [v0.5.55 ARM64 DMG](https://github.com/mohamedhagag/HajjajMailClient/releases/download/v0.5.55/Hajjaj-Mail-0.5.55-macOS-arm64.dmg) | Open the disk image and drag Hajjaj Mail to Applications. |
| macOS Intel | [v0.5.55 x64 DMG](https://github.com/mohamedhagag/HajjajMailClient/releases/download/v0.5.55/Hajjaj-Mail-0.5.55-macOS-x64.dmg) | Open the disk image and drag Hajjaj Mail to Applications. |

These downloads use hosted Gmail sign-in. You don’t need to create or enter an OAuth client ID. The [build guide](docs/builds.md) covers packaging for Windows, Linux, and macOS.

Hajjaj Mail checks GitHub Releases shortly after it starts and then every hour. It downloads the update in the background and shows **Restart to update** at the top right, so you choose when to restart. Windows updates install without showing the setup pages again. If a copy can’t replace itself, such as one opened from a disk image, the button opens the download instead. Open **Settings → About** to see the build version or check manually.

Use Node.js 24+ and [rustup](https://rustup.rs). The Rust version is pinned in `rust-toolchain.toml`, and rustup installs it on the first build. You may need the OpenSSL development package and `pkg-config` on Linux.

```sh
npm ci
npm start
```

Run `npm test` to check types and run the JavaScript tests, and `cargo test --manifest-path core/Cargo.toml` to test the mail engine.

Open **Settings → Accounts → Add account** to connect a mailbox. The sample workspace is available before you connect your first account. Use **Settings → Appearance** to choose light, dark, or system colors, the Hajjaj Mail or Thunderbird style, and your own accent, background, and title bar colors. Press **?** to open the keyboard shortcut guide. Close the window to leave it running in the tray. A red dot on the tray icon marks mail that arrived since you last opened the window, and a green dot means a new version is ready in the tray menu. Choose **Quit** in the tray menu to stop background mail checks and reminders.

Run `npm run web` to work on the sample workspace in a browser. Live accounts, the tray, and native notifications are available in the desktop app. Run `npm run package` to make an unpacked desktop build for the current OS and architecture.

The Linux AppImage advertises `mailto:`, `webcal:` and calendar file (`.ics`) support when integrated into the desktop. Set Hajjaj Mail as your default email client and calendar in your desktop settings. On Windows, build and run the [Windows installer](docs/builds.md#windows) to register Hajjaj Mail for `MAILTO`, `WEBCAL` and `.ics` files, then choose it under **Settings → Apps → Default apps**.

Each build command increments the patch version once and keeps the npm and Rust manifests and lockfiles in sync. The Vite development server started with `npm run web` leaves the version alone.

## Connect an account

Open **Settings → Accounts → Add account** and choose your provider.

To set a signature, open an account under **Settings → Accounts**. Format it in **Visual**, use **Insert logo** to embed an image from your computer, or switch to **HTML** to paste or edit markup. The composer shows the signature for the selected **From** address. Leave the plain-text field blank to generate a text version from the formatted signature.

Mailing list messages with unsubscribe headers show **Unsubscribe** beside the sender details. Choose a browser page, review an unsubscribe email draft, or send a one-click request when the message supports it and its DKIM signature can be verified.

Hajjaj Mail uses IMAP IDLE to show new Inbox mail within moments, including while the window is hidden in the tray. On servers that support IMAP NOTIFY, such as Dovecot, every folder is watched the same way. On other servers, up to three more folders per account are watched, and the remaining folders are checked every minute. Messages delivered by server-side filters appear in their folder and can trigger notifications there.

In **Settings → Appearance → Mail layout**, choose **Split view**, **Wide inbox** for compact rows and a separate reader, or **Reading desk** for a command bar above the list and reader. The **Thunderbird** style follows the look of the Thunderbird 162 desktop app, with workspaces down the side in the title bar color and compact message cards. It works with every layout and with light and dark colors.

![Hajjaj Mail setup options for Gmail, Yahoo Mail, Zoho Mail, and other mail servers](docs/screenshots/accounts.png)

Provider icons are sourced from the official app listings. [Gmail](https://apps.apple.com/us/app/gmail-email-by-google/id422689480) · [Yahoo Mail](https://apps.apple.com/us/app/yahoo-mail-your-email-inbox/id577586159) · [Zoho Mail](https://apps.apple.com/us/app/zoho-mail-email-and-calendar/id909262651)

- **Gmail** opens Google sign-in in your browser. Approve the services you want Hajjaj Mail to access.
- **Yahoo Mail** fills in `imap.mail.yahoo.com:993` and `smtp.mail.yahoo.com:465` with implicit TLS. Enter your full Yahoo address and an app password from Yahoo Account Security. [Yahoo Mail settings](https://help.yahoo.com/kb/imap-settings-sln4075.html)
- **Zoho Mail** fills in `imap.zoho.com:993` and `smtp.zoho.com:465` with implicit TLS. Enable IMAP in Zoho and check the server settings shown in your mailbox. Paid organization accounts and regional data centers can use different hosts. Edit the preset as needed and use an app-specific password when required. Hajjaj Mail also looks for Zoho Calendar and Zoho Contacts in the same region. Turn on CalDAV in Zoho Calendar’s settings first. New free-plan accounts may lack IMAP access. [Zoho Mail settings](https://www.zoho.com/mail/help/imap-access.html)
- **Other mail server** lets you enter your provider’s IMAP and SMTP settings.

### Manual server settings

- Enter an IMAP host and port, typically **993** for implicit TLS or **143** for STARTTLS. Enter the SMTP submission host and port, typically **587** for STARTTLS or **465** for implicit TLS.
- Use a password or provider-issued app password. Credentials are protected by the OS credential store. On Linux, unlock KWallet or another supported keyring before saving an account.
- Set a **Sent folder** to copy submitted messages to that IMAP folder. Leave the field blank when your server saves its own Sent copy.
- Hajjaj Mail looks for CalDAV and CardDAV when you add an IMAP account. It checks secure DNS service records, well-known URLs, and common groupware paths on the mail provider’s domain. Enter either URL manually under **Accounts → Optional server settings** if discovery misses it or your provider uses a different domain. [DAV service discovery](https://www.rfc-editor.org/rfc/rfc6764.html)
- Open **Settings → DAV resources** to see the configured URLs and synced calendars and address books. DAV uses the same saved username and password as mail. Saving a new mail password applies it to both services. Tasks require a calendar that accepts `VTODO`.

## Gmail OAuth

The public Linux and Windows builds use the hosted Gmail sign-in service and store account tokens in the OS credential store. The desktop app connects directly to Google for mail and organizer data.

Google asks for Gmail, Calendar, Contacts, and Tasks access in the same sign-in flow. Hajjaj Mail discovers and syncs the services you approve. If you connected Gmail before this update, connect the same address again in Settings to grant the new permissions. Google Contacts syncs read-only, including names, email addresses, and postal addresses. Google Tasks and writable Google calendars can be edited from the app.

Calendar, Contacts, and Tasks each have a resource sidebar. Uncheck a calendar, address book, or task list to hide it on this device. Check it again to resume showing and syncing it. A CalDAV collection that serves both events and tasks can be hidden independently in each view.

Open a `webcal://` or `.ics` link in an email, or choose **Add calendar link** in the Calendar sidebar, to preview a shared calendar. **Subscribe** adds it as a read-only calendar that updates every hour and stays available offline. Simple events can also be copied to **On this device**, where you can edit them. Hajjaj Mail contacts the address only after you choose **Open**. You can also open an `.ics` file from your file manager, then add its events to **On this device** or keep it as a separate read-only calendar.

Accounts and calendars are assigned colors automatically, and messages in the list are tinted with their account’s color. Folder icons use it too when you view a single account. Change an account’s color in **Settings → Accounts**, or pick a calendar color in the Calendar sidebar.

![Hajjaj Mail monthly calendar and daily agenda in the dark theme](docs/screenshots/calendar.png)

### Register the Gmail application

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

For local direct sign-in builds, a build server can supply the registration file through `HAJJAJ_OAUTH_REGISTRATION_FILE`. A development build made with `npm run package` can use manual account setup without a Gmail registration.

### Public builds with hosted Gmail sign-in

Run `node server/gmail-broker.cjs` under a service supervisor with Node.js 22 or later. Give the service a private `HAJJAJ_OAUTH_REGISTRATION_FILE` containing the Gmail Desktop registration and set `HAJJAJ_GMAIL_BROKER_KEY` to a persistent, randomly generated 32-byte key encoded as 64 hex digits. With systemd, you can use `LoadCredential` to supply these as `registration.json` and `broker.key`. Rotating the key invalidates existing broker sign-ins.

The process listens on `127.0.0.1:8789` by default. Forward an HTTPS hostname or path to it with a reverse proxy. If using a path prefix, strip the prefix before forwarding. Disable logging of request and response bodies, and apply upstream request limits to the token and refresh routes.

Set `HAJJAJ_GMAIL_BROKER_URL` to your service’s HTTPS address before running the [build command for your platform](docs/builds.md). The package includes only the service URL. The browser returns to Hajjaj Mail’s local callback. The service exchanges the OAuth code and refreshes access tokens. Hajjaj Mail stores the encrypted refresh handle in the OS credential store.

The official service runs at `https://gmail-signin.msr.hajjaj.pro/`. Its systemd unit starts at boot and uses `Restart=on-failure` to recover automatically.

For public users, publish the Google OAuth project to production and complete Google’s review for the requested scopes. [Google’s restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)

## Compose and send offline

The desktop editor opens in its own window and saves rich text as part of a draft. Outgoing messages include HTML and plain-text versions encoded as UTF-8. Each paragraph automatically follows its first strong directional character. Choose **LTR** or **RTL** to override it, or **Auto** to restore detection. Use **Table** to insert a table and manage rows, columns, headers, and cells.

**Send** saves messages and attachments in the SQLite outbox before submission. While the app is running, including in the tray, it retries connection failures and transient SMTP rejections. Quit and reopen to resume the queue. Open **Outbox** to retry or cancel a message. Interrupted SMTP submissions whose delivery cannot be verified require confirmation before retrying.

Replies open in the rich text editor and keep the original message’s formatting, links, and tables. They go to the message’s **Reply-To** address when it has one. If another message is open in the composer, it is saved as a draft first. Drafts save automatically as you type. Drag files onto the composer or paste them to attach them.

## Organize mail

Right-click a message for **Mark as spam**, **Not spam**, **Move to folder…**, and more. Ctrl-click or Shift-click messages, or use their checkboxes, to act on several at once.

Folders with mail that arrived since you last opened them appear in bold with a colored count. Right-click a folder and choose **Hide from sidebar** to tuck it away. It returns when new mail arrives, and hides again after you open it and move on. Hidden folders keep syncing. Choose **hidden folders** at the end of the list to see them all, then right-click one and choose **Show in sidebar** to bring it back. Sent and Trash stay hidden, because mail there isn’t new.

Right-click **Spam** or **Trash** and choose **Empty** to permanently delete everything in that folder on the mail server. In those folders, **Delete** removes the selected messages permanently. Both ask for confirmation.

Hajjaj Mail keeps one signed-in connection open per account for syncing and mail actions. It reconnects by itself after sleep or a network change.

If a server rejects your password, background sign-ins pause for increasing periods so repeated attempts don’t lock the mailbox. Update the password or choose **Sync mail** to try again right away.

## Calendar invitations

Create an event **On this device**, enter guest email addresses, and choose **Save and invite**. Updates and cancellations for that meeting queue iCalendar email messages in the Outbox. Open an incoming invitation to accept, mark tentative, or decline. The app records your decision locally and queues a reply. Open guest replies or cancellations to apply them to the event. [iCalendar scheduling](https://www.rfc-editor.org/rfc/rfc5546.html) · [Scheduling over email](https://www.rfc-editor.org/rfc/rfc6047.html)

Email invitations operate on locally stored events and whole series. CalDAV events still sync independently.

## Compatibility

Mail supports multiple accounts, cached reading and search, per-folder sync, unread and starred flags, local drafts, replies and forwards, attachments, bulk actions, and archive, spam, move, and trash actions. Initial sync downloads up to 100 messages per folder, with **Load older** extending the local view to 500. Search checks subjects, senders, recipients, and message text in the open folder. It shows synced matches at once, then asks the mail server for matches in older messages, up to the newest 100 per account. Calendar provides a month view, daily agenda, recurring events, and local reminders. Server-backed organizer edits use ETags to detect concurrent changes.

The desktop package was verified on Linux. Gmail OAuth was verified by listing folders in a real mailbox.

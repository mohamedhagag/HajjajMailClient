# Desktop builds

See the [download table](../README.md#run) for the Linux x86-64 AppImage, Windows x64 Setup EXE, and macOS disk images for Apple Silicon and Intel.

| Platform | Format | Build command |
| --- | --- | --- |
| Linux x86-64 or ARM64 | AppImage | `npm run package:appimage` |
| Windows | NSIS installer | `npm run package:release` |
| macOS | Disk image | `npm run package:dmg` |
| macOS | Unpacked application bundle | `npm run package:release` |
| Linux, Windows, or macOS | Unpacked build for development | `npm run package` |

Run `npm ci` first. Use Node.js 24+ and rustup, which installs the Rust version pinned in `rust-toolchain.toml`. Run these commands on the target operating system and architecture so Cargo builds the matching mail engine. Build outputs go to `release/`. Each build command advances the local patch version.

For a public build with Gmail sign-in, set `HAJJAJ_GMAIL_BROKER_URL` to your broker’s HTTPS address before packaging. The package carries the address, and the Google OAuth registration stays on the server. [Gmail broker setup](../README.md#public-builds-with-hosted-gmail-sign-in)

## Linux

For a source build, install the OpenSSL development headers and `pkg-config`. The first AppImage build also uses Podman or Docker to compile the runtime. The AppImage can launch by extracting itself temporarily if mounting is unavailable.

## Windows

Hajjaj Mail stores its profile in the Windows user profile so accounts, drafts, and preferences persist between launches. Use the installer build for **Start on login** and system `mailto:` registration. After installing it, choose Hajjaj Mail under **Settings → Apps → Default apps** to handle email links.

The Setup EXE opens a setup wizard where you can choose the folder. It installs for the current user, so it doesn’t need an administrator, and adds Desktop and Start menu shortcuts. Installing over an earlier version keeps its folder and your mail. Updates from inside the app run the same installer without its pages.

The wizard’s settings are in `package.json`, and its pages and images are in `scripts/windows/`. In GitHub Actions, `scripts/windows/test-installer.ps1` installs the previous release, updates it, installs to a chosen folder, and uninstalls.

Set the hosted sign-in address in PowerShell before packaging.

```powershell
$env:HAJJAJ_GMAIL_BROKER_URL = "https://your-oauth-host.example/"
npm run package:release
```

## macOS

Choose the disk image for your Mac's processor. The published disk images are ad-hoc signed and have not been notarized by Apple.

Build on a Mac with the Xcode command-line tools installed. `npm run package:release` produces an unpacked `.app` bundle. Sign and notarize it for distribution. [Electron signing guide](https://www.electronjs.org/docs/latest/tutorial/code-signing)

## GitHub Actions

The **Desktop builds** workflow runs when code is pushed to `main` and for pull requests. It checks types, formatting, and lints, and runs the tests. You can also run it from the **Actions** tab. It builds the AppImage on Linux, the installer on Windows, and both disk images on macOS. The Apple Silicon disk image is cross-compiled with Xcode on an Intel Mac runner. Preview downloads are available in the run's **Artifacts** section for seven days. Extract the downloaded artifact and make the AppImage executable before launching it.

For a public release, commit matching versions in the npm and Rust manifests and their lockfiles. Then push a matching version tag such as `v0.5.54`. The workflow builds that exact version, uploads the four packages to a draft, and publishes after it checks the uploaded sizes and SHA-256 digests. It also verifies that both desktop updater assets match the rules used by Hajjaj Mail.

CI previews have unique versions that include the run number and attempt. Production installers get their version from the tag. The workflow uses the HTTPS Gmail broker address and keeps OAuth registration credentials on the server. macOS CI packages use ad-hoc signing.

## Automatic updates

Attach the versioned Setup EXE and AppImage to a public GitHub release tagged `vX.Y.Z`. Attach both disk images for macOS. Hajjaj Mail checks stable releases every hour in `mohamedhagag/HajjajMailClient` for the exact asset name for its platform and architecture. GitHub’s release asset SHA-256 digest is required and checked before applying the download. The AppImage updates at its current path, which must be writable by the user. Windows runs the downloaded Setup EXE silently after the desktop app exits, then opens the app again. On macOS, Hajjaj Mail copies the app out of the downloaded disk image, verifies its signature, and swaps it with the installed app. If macOS or the folder refuses, and in other packaged builds, it opens the download in the browser. GitHub Actions tests the swap with `scripts/test-mac-update.cjs`.

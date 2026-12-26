# Desktop builds

See the [download table](../README.md#run) for the Linux x86-64 AppImage, Windows x64 Setup EXE, and Windows x64 portable EXE. Build from source for other formats.

| Platform | Format | Build command |
| --- | --- | --- |
| Linux x86-64 or ARM64 | AppImage | `npm run package:appimage` |
| Windows | Portable executable | `npm run package:portable` |
| Windows | NSIS installer | `npm run package:release` |
| macOS | Unpacked application bundle | `npm run package:release` |
| Linux, Windows, or macOS | Unpacked build for development | `npm run package` |

Run `npm ci` first. Use Node.js 22.12+ and stable Rust. Run these commands on the target operating system and architecture so Cargo builds the matching mail engine. Build outputs go to `release/`. Each build command advances the local patch version.

For a public build with Gmail sign-in, set `HAJJAJ_GMAIL_BROKER_URL` to your broker’s HTTPS address before packaging. The package carries the address, and the Google OAuth registration stays on the server. [Gmail broker setup](../README.md#public-builds-with-hosted-gmail-sign-in)

## Linux

For a source build, install the OpenSSL development headers and `pkg-config`. The first AppImage build also uses Podman or Docker to compile the runtime. The AppImage can launch by extracting itself temporarily if mounting is unavailable.

## Windows

The portable executable runs directly. Hajjaj Mail stores its profile in the Windows user profile so accounts, drafts, and preferences persist between launches. Use the NSIS installer build for **Start on login** and system `mailto:` registration. After installing it, choose Hajjaj Mail under **Settings → Apps → Default apps** to handle email links. [Electron Builder portable target](https://www.electron.build/docs/nsis/#portable)

For faster everyday startup, use the self-extracting Setup EXE. It installs the application, adds Desktop and Start menu shortcuts, and opens Hajjaj Mail after setup. Subsequent starts use those installed files.

The portable EXE uses the launcher’s built-in decompression and creates a separate temporary directory on each launch. With the pinned Electron Builder version, `portable.unpackDirName: true` selects a per-launch directory. A fixed extraction path lets one launch remove files used by another.

Set the hosted sign-in address in PowerShell before packaging.

```powershell
$env:HAJJAJ_GMAIL_BROKER_URL = "https://your-oauth-host.example/"
npm run package:portable
```

## macOS

Build on a Mac with the Xcode command-line tools installed. `npm run package:release` produces an unpacked `.app` bundle. Sign and notarize it for distribution. [Electron signing guide](https://www.electronjs.org/docs/latest/tutorial/code-signing)

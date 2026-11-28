# university-social-apps

Client apps for Better University, the MSRIT student app. This repository is
private until the first release build.

| Folder | What | State |
| --- | --- | --- |
| `desktop/` | Electron tray app that reads a student's portal records on their own computer, with their own Google Chrome | shell (DESK-07) |
| `ios/`, `android/` | Mobile apps | later |

The design is in
[`docs/design/desktop-scraper.md`](https://github.com/Nawaab-Labs/better-university/blob/main/docs/design/desktop-scraper.md)
in the `better-university` repository (DS-04 sign-in, DS-08 the app). Work is
tracked there too, in the "Desktop apps" project (DESK ids), not in this
repository.

## Run the desktop app

You need Node 22.12 or newer (`.nvmrc` says 24) and Google Chrome installed.

```bash
npm install
npm run desktop
```

`npm run desktop` builds and starts the app. A small icon appears in the menu
bar (macOS) or tray; **Open** shows the window, **Quit** exits. Closing the
window keeps the app running in the tray. There is no hot reload: stop the app
and run it again after a change.

If the window says Electron is missing, your npm blocked its install script.
Fetch the binary once with `node node_modules/electron/install.js`.

On the home screen, **Open Chrome (test)** starts your installed Chrome in a
visible window at `about:blank`. It does not contact the college portal.

### Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build          # unpackaged build into desktop/out
npm run package:dir -w desktop   # unsigned app bundle into desktop/dist
```

CI runs the first four on `ubuntu-latest`, plus a gitleaks scan. macOS builds
never run on a push, because macOS minutes cost ten times as much while the
repository is private: they run only for a test build (below) or when you start
"Build macOS app" by hand.

## Test builds

Unsigned builds for trying the app (DESK-12), published as a pre-release on this
repository's
[Releases page](https://github.com/Nawaab-Labs/university-social-apps/releases).
A release has a `.dmg` and `.zip` for macOS (`arm64` for Apple silicon, `x64` for
Intel), an AppImage and a `.deb` for Linux, and `SHA256SUMS.txt`. The release
notes say how to open an unsigned app.

To cut one:

1. Set `version` in `desktop/package.json` (for example `0.1.0-test.2`) and
   commit it to `main`.
2. Tag that commit `desktop-v` plus the same version, and push the tag:

   ```bash
   git tag desktop-v0.1.0-test.2
   git push origin desktop-v0.1.0-test.2
   ```

The "Desktop test build" workflow checks that the tag and `package.json` agree
and that the tagged commit is on `main` (it fails if not), runs lint, typecheck and tests, builds on one macOS
and one Linux runner, then creates the pre-release. Allow about 15 minutes. It
runs only on a `desktop-v*` tag push; "Run workflow" in the Actions tab builds
everything without publishing, and keeps the files for 7 days as workflow
artifacts.

The macOS app is ad-hoc signed, not signed with an Apple certificate and not
notarized. After installing, either right-click it and choose **Open**, or run
`xattr -dr com.apple.quarantine "/Applications/Better University.app"`. Signed
and notarized builds and auto-update are DESK-10
([Nawaab-Labs/better-university#476](https://github.com/Nawaab-Labs/better-university/issues/476)).

Homebrew distribution is planned as DESK-13
([Nawaab-Labs/better-university#489](https://github.com/Nawaab-Labs/better-university/issues/489)),
after notarization and once this repository is public. There is no cask yet.

## How the desktop app is put together

- **Chrome, not Electron's browser.** The portal refuses bundled Chromium at
  login, so the main process drives the student's installed Google Chrome
  through `playwright-core` (`channel: 'chrome'`, visible). App windows only
  show our own local page.
- **Locked-down windows.** `contextIsolation`, `sandbox`, no Node in the page,
  a strict CSP, no network from any window, and a preload exposing a handful of
  named functions (`desktop/src/shared/ipc.ts`).
- **Secrets stay encrypted.** The portal USN and password, and scraped results,
  are written only after encryption with Electron `safeStorage`, whose key is in
  the OS keychain. On Linux, with no keyring, the app refuses to store them.
- **Scraper seam.** `desktop/src/main/scraper/` holds the library interface the
  app codes against. It is a stub with invented sample data until the
  `msrit-scraper` package replaces it (DESK-08).

No licence file yet: the owner decides that before the repository goes public.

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

CI runs the first four on `ubuntu-latest`, plus a gitleaks scan. The macOS
bundle is built by a manually started workflow, "Build macOS app", because
macOS minutes cost ten times as much while the repository is private.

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

# university-social-apps

Client apps for Better University, the MSRIT student app. This repository is
private until the first release build.

| Folder | What | State |
| --- | --- | --- |
| `desktop/` | Electron tray app that reads a student's portal records on their own computer, with their own Google Chrome | shell (DESK-07), fetch flow (DESK-08) |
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

### Fetching your records

1. The first time, the app asks for your USN, date of birth and the portal's
   second factor (father's or mother's mobile digits, or ABC ID). They are kept
   only in your operating system's keychain; **Forget my details** removes them.
2. **Fetch my records** opens your installed Google Chrome in a visible window
   and signs in to the college portal. You must be at the computer: the app
   never signs in in the background, and it will not start unless its window is
   showing.
3. When the portal shows its security code, the app shows the picture in its
   own window with a box. You type the code. The app never reads, guesses or
   solves it. A wrong code is asked for again (up to three times); no answer in
   three minutes ends the fetch.
4. It reads attendance and CIE marks per course and the exam history (SGPA and
   CGPA per semester), and optionally the fee profile if you tick it. The
   results are encrypted with the keychain and shown in the window with the time
   they were fetched. **Delete local data** removes them.

Nothing is sent to Better University yet (DESK-09). The "Send to Better
University" button is a disabled placeholder. Diagnostics are off unless you
turn them on in Settings; they save unencrypted copies of portal pages on your
computer, so leave them off unless asked.

**Open Chrome (test)** in Settings starts Chrome at `about:blank` and does not
contact the college portal.

### The scraping library

The app reads the portal with
[`msrit-scraper`](https://github.com/nawaab-code/MSRIT-scraper) (MIT). That
repository is private for now and the package is not on npm, so this repository
carries a packed copy: `desktop/vendor/msrit-scraper-0.1.0.tgz` (built with
`npm pack` at its `main`, commit `e3943c0`), and `desktop/package.json` depends
on it with `file:vendor/msrit-scraper-0.1.0.tgz`. When the package is published
to npm this switches to the npm version and the tarball is deleted (PUBLIC-07).
To refresh the copy, run `npm pack` in the library folder, copy the tarball into
`desktop/vendor/`, update the file name in `desktop/package.json`, then run
`npm install`.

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
- **Secrets stay encrypted.** The portal USN, date of birth and second factor,
  and scraped results, are written only after encryption with Electron
  `safeStorage`, whose key is in the OS keychain. On Linux, with no keyring, the
  app refuses to store them. Nothing logs them.
- **The student is present.** `desktop/src/main/scrapeController.ts` holds the
  rules the library does not: a fetch starts only from a click while the window
  shows, the Chrome window is always visible, one fetch at a time, the security
  code goes to the student and back, and nothing runs on a timer.
- **Scraper seam.** `desktop/src/main/scraper/` holds the library interface the
  app codes against (`types.ts`) and the plain-words message for each library
  error code (`errors.ts`). The library's own messages are never shown or
  logged.

No licence file yet: the owner decides that before the repository goes public.

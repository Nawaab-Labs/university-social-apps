# Better University desktop app

Better University is the MSRIT student app. This desktop app reads your
attendance, CIE marks and exam results from the college portal **on your own
computer**, with your own Google Chrome, and can send them to your Better
University account when you click **Send**.

> **Early test builds.** These are test releases for students who were asked to
> try them. They can change or break between versions. If something goes wrong,
> [open an issue](https://github.com/Nawaab-Labs/university-social-apps/issues).
> For a security problem, read [SECURITY.md](SECURITY.md).

## Download

All files are on the [Releases page](https://github.com/Nawaab-Labs/university-social-apps/releases).
Open the newest release ("Desktop test build") and pick the file that matches
your computer. Replace `<version>` with the version in the file names.

| Your computer | File to pick | Notes |
| --- | --- | --- |
| **macOS, Apple Silicon** (M1, M2, M3, M4) | `Better-University-<version>-mac-arm64.dmg` | Apple menu → **About This Mac** → **Chip** says "Apple M…" |
| **macOS, Intel** | `Better-University-<version>-mac-x64.dmg` | Same place: **Chip** (or **Processor**) says "Intel" |
| **Windows 10/11, x64** | `Better-University-<version>-win-x64.exe` | Not signed: Windows will warn you once |
| **Linux, any distro** | `Better-University-<version>-linux-x86_64.AppImage` | Updates itself |
| **Linux, Debian/Ubuntu** | `Better-University-<version>-linux-amd64.deb` | Updates by hand |
| **macOS with Homebrew** | `brew install --cask nawaab-labs/tap/better-university` | Picks the right Mac build for you |

You also need [Google Chrome](https://www.google.com/chrome/) installed: the app
drives it to sign in to the portal.

## Install

<details>
<summary><b>macOS</b></summary>

1. Download the `.dmg` for your Mac (see the table).
2. Open it and drag **Better University** onto **Applications**.
3. Open **Better University** from Applications. The app is signed by Nawaab Labs
   and notarized by Apple, so it opens normally.
4. macOS asks to let the app use its key in your keychain. Choose **Always
   Allow** so it does not ask again. If you click **Deny**, the app still works
   for that session, but keeps your details only until you quit; **Save my
   details** in Settings asks again.

✅ It worked if you see a small icon in the menu bar and the Better University
window opens.

</details>

<details>
<summary><b>Windows</b></summary>

1. Download the `-win-x64.exe` installer.
2. Run it. The build is **not signed**, so Windows shows "Windows protected your
   PC". Click **More info**, then **Run anyway**.
3. Follow the short wizard (no administrator password needed).
4. Open **Better University** from the Start menu.

✅ It worked if the Better University window opens and an icon appears in the
notification area (it may be behind the **^** arrow).

</details>

<details>
<summary><b>Linux</b></summary>

You need GNOME Keyring or KWallet running: the app keeps your details in the
system keyring and refuses to store them without one.

**AppImage**

```bash
chmod +x Better-University-*-linux-x86_64.AppImage
./Better-University-*-linux-x86_64.AppImage
```

**.deb (Debian, Ubuntu)**

```bash
sudo apt install ./Better-University-*-linux-amd64.deb
```

Then start **Better University** from your applications menu.

✅ It worked if the Better University window opens.

</details>

<details>
<summary><b>Verify your download</b></summary>

Each release has a `SHA256SUMS.txt`. Download it next to your file and compare:

```bash
# macOS
shasum -a 256 Better-University-*-mac-arm64.dmg
# Linux
sha256sum Better-University-*-linux-x86_64.AppImage
```

```powershell
# Windows (PowerShell)
Get-FileHash -Algorithm SHA256 .\Better-University-*-win-x64.exe
```

✅ It worked if the hash printed matches the line for your file in `SHA256SUMS.txt`.

</details>

<details>
<summary><b>Updates</b></summary>

- **macOS and Linux AppImage:** the app checks when it starts and once a day. If
  there is a newer version it tells you, and downloads and restarts only after
  you agree.
- **Linux `.deb` and Windows:** these do not update themselves. Download the new
  file from the Releases page and install it over the old one.
- **Homebrew:** `brew upgrade --greedy --cask nawaab-labs/tap/better-university`

</details>

<details>
<summary><b>Troubleshooting</b></summary>

- **"Chrome not found":** install Google Chrome. Microsoft Edge is not used.
- **macOS asks for the keychain every time:** you chose Deny, or Allow instead
  of Always Allow. Quit the app, reopen it and choose **Always Allow**.
- **Linux says it cannot store your details:** start GNOME Keyring or KWallet.
- **Windows warning won't show "Run anyway":** click **More info** first.
- **Anything else:** [open an issue](https://github.com/Nawaab-Labs/university-social-apps/issues).

</details>

## For developers

The desktop app sends only what you tick, after you sign in with your college
Google account and click **Send**, to the Better University API: attendance and
CIE marks, and exam history. The public, interactive API documentation is at
<https://api.university.nawaablabs.com/api/docs>.

The app reads the portal with
[`msrit-scraper`](https://github.com/nawaab-code/MSRIT-scraper).

| Folder | What |
| --- | --- |
| `desktop/` | Electron tray app |
| `packages/scraper-host/` | Runs compatible scrapers; [how to write one](packages/scraper-host/README.md) |
| `ios/`, `android/` | Mobile apps (later) |

The design is in the private `better-university` repository, so links to it do
not open for other readers; the sections below say what you need to run and
check the app.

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
   On a Mac, the first launch asks to let Better University use “Better
   University Safe Storage” in your keychain: choose **Always Allow**. **Allow**
   lasts only until you quit, so the question returns every time. If you choose
   **Deny**, the app still works for that run: you can sign in and fetch, but your
   details and records stay in memory only, are forgotten when you quit, and
   nothing secret is written to disk (diagnostics snapshots are switched off
   too). A notice on the home screen says so and has **Save my details**, which
   asks the keychain again and, if you now allow it, saves what the app is
   holding.
2. **Fetch my records** opens your installed Google Chrome in a visible window
   and signs in to the college portal. You must be at the computer: the app
   never signs in in the background, and it will not start unless its window is
   showing.
3. Allow **on-device OCR** when asked to enable the included offline service.
   When the portal shows its security code, **Automatic** mode (the default)
   recognizes only the security-code image using your selected provider. The app
   shows recognition progress and **Type it myself**, which switches the
   current picture to manual entry. If the service is unavailable, cannot read
   the picture confidently, or the portal rejects a code, the app shows an
   explanation and a picture with a text box. Type the code and press Enter or
   **Send code**. Choose **Manual** in Settings to always type it yourself,
   without sending a recognition request. The shared local service stays available
   to other apps while its permission remains enabled. A wrong code is asked for again (up to
   three attempts); no answer in three minutes ends the fetch.
4. It reads attendance and CIE marks per course and the exam history (SGPA and
   CGPA per semester), and optionally the fee profile if you tick it. The
   results are encrypted with the keychain and shown in the window with the time
   they were fetched. **Delete local data** removes them.

Fetching contacts the college portal using your saved portal details.
Automatic recognition processes security-code images with your selected OCR
provider; portal credentials, cookies and academic records are never included
in an OCR request. The default provider runs entirely on your computer using
the bundled runtime and models. An external provider receives these images,
so use only a service you trust. Academic
records are sent to Better University only after you sign in and click
**Send** (next section).

Diagnostics are off unless you turn them on in Settings; they save unencrypted
copies of portal pages on your computer, so leave them off unless asked.

**Open Chrome (test)** in Settings starts Chrome at `about:blank` and does not
contact the college portal.

### Choosing a college

MSRIT is built into the app and is the default, so an existing install works as
before, offline and with no new step. Its runs are unchanged: the app calls the
`msrit-scraper` library itself, because the host's MSRIT adapter has no fee
profile, no diagnostics and no on-device reader.

Other colleges are **Install**, **Installed**, **Update available** or **Not ready
yet**, and draft scrapers are marked. St. Stephen's and SRMIST have no release,
so both are not ready yet.

- **The catalogue** (`desktop/src/main/scraper/catalogue.ts`) is part of the app.
  It pins each college's repository, version, exact release URL, size and
  SHA-256. The app installs nothing else, so a new scraper version arrives with
  an app update. No setting or environment variable changes it.
- **Installing** happens in the main process, over HTTPS, following redirects
  only to GitHub's release hosts. Size and hash are checked before unpacking; the
  manifest must match the catalogue; the folder is then moved into
  `<user data>/scrapers/<id>` in one step. No install script runs. Before every
  run the files are compared with the release again.
- **Your own scraper** (**Add a scraper folder**) is not sandboxed. The app says
  so, names the folder and asks first, and asks again when any file in it changes
  (a top-level `.git` is not counted).
- Both run with the app itself in Node mode, so students need no Node. A folder
  scraper written in another language needs that language on `PATH`.
- Each scraper has its own encrypted details and records under
  `<user data>/scraper-data`. A person types every security code: these scrapers
  are not given the on-device reader. Their records can be viewed and exported,
  never sent. Only the built-in MSRIT scraper's records can be sent.
- The on-device reader's local address is open to any program on the computer
  while you allow it (see below), which includes a scraper folder you add.

To add a college, its repository publishes a release file
([how](packages/scraper-host/README.md#releasing-a-college-scraper)) and its
entry in the catalogue gets the URL, size and SHA-256.

### Security-code settings and the OCR service

Packaged desktop builds include the OCR runtime, Python dependencies and model
weights. No Python installation, model download or separate service setup is
needed on the student's computer. Recognition works offline; fetching records
still needs access to the college portal. Development runs need a locally staged
helper under Electron's resources directory, or can use **Manual** or **External**.

The first-launch permission card offers **Enable on-device OCR** and **Decline**,
even when Chrome is missing. Nothing starts until you allow it. The permission
can be changed in **Settings → Portal security code**. Permission starts a shared
loopback service at `http://127.0.0.1:8765/v1/ocr` while the app lives in the tray,
including when this app uses **Manual** or **External**. Other local scrapers can
use the same endpoint. It accepts code images only, does not store them, and
never binds a public network address. Closing the window keeps it running;
**Quit** stops the helper. Revoking permission also stops it.

Choose **On-device — bundled, offline** or **External OCR endpoint**, plus
**Automatic** or **Manual**. An external endpoint must use HTTPS, or HTTP on
`localhost`, `127.0.0.1` or `[::1]`; credentials, query strings and fragments
are refused. The app accepts a URL only and cannot configure authentication
headers. Never put tokens or other secrets in it. Mode, provider and endpoint
changes apply to your next fetch and cannot grant local service permission.
Existing Manual preferences remain Manual; older custom endpoints migrate to
External without granting permission.

Settings shows local service startup, readiness and failures. Startup is bounded
to 30 seconds. A service already using port 8765 is left running and is never
adopted or killed; stop it yourself or choose External. If startup fails, use
Manual or External, or disable and enable on-device OCR to retry. Unexpected
helper exits are shown and restarted at most twice per app session/permission
cycle. The app checks the helper's service protocol and unique instance identity
before sending an image to its managed endpoint.

**Type it myself** takes over only the current challenge. A late OCR answer
cannot replace your manual answer, and an answer to an older picture cannot
be used for a newer one. Cancelling the fetch disables code entry and ends the
pending recognition. Fetching always requires your click with the app window
showing, keeps Chrome visible, and never runs on a timer.

### Signing in and sending (DESK-09)

Sending is optional and is always your click. The design is
[DS-02 to DS-05 and DS-08](https://github.com/Nawaab-Labs/better-university/blob/main/docs/design/desktop-scraper.md)
(team only).

1. **Sign in with Google** opens your own browser (never a window of this app)
   on Google's page for your **college** account (`@msrit.edu`). The app listens
   on `http://127.0.0.1:<random port>` for Google's answer, uses authorization
   code with PKCE, and sends the resulting ID token once to
   `https://api.university.nawaablabs.com/api/v1/desktop/session`. You must
   already have signed up in the Better University mobile app. The session it
   returns is kept encrypted like your records, is good only for this app's
   `/api/v1/desktop/*` routes, and ends with **Sign out** (which also ends it at
   the server).
2. **Choose.** The send card lists the two data sets the server accepts,
   attendance and CIE marks and exam history, with what each holds. Nothing is
   ticked the first time, and afterwards your last choice. The fee profile, your
   name, USN, photo and timetable are never sent, and the app cannot be made to
   send them: the body is built field by field from what the server's schema
   has.
3. **Send** works only while the window is showing, needs a sign-in and at least
   one tick, and shows the server's answer: what was stored, what was not (with
   the reason), and any fields it ignored. The app also checks the server's
   limits itself (50 courses, 2000 attendance entries a course, 50 CIE marks,
   30 exam sessions, text lengths, number ranges): one bad value would get the
   whole send refused, so a row that cannot be made valid is left out and a
   single bad value is sent as unknown. It tells you how many, before and after
   sending, and keeps the count in the history. A rate limit (one send a minute, six
   an hour), a sign-in that has ended, and "sending is switched off" each get a
   plain message. Everything you send is your own report: the server shows it
   only to you, marked "From your computer".
4. **What you sent** keeps a local, encrypted list of each send: time, which
   data sets, how many courses were stored and how many were not. No marks or
   names. **Forget my details** removes your portal details, the sign-in and
   this list.

Both server switches (`desktop_signin`, `desktop_push`) can be off; the app then
says so. Sign-in needs the Google "Desktop app" client, which is put into a build
from two environment variables, `GOOGLE_DESKTOP_CLIENT_ID` and
`GOOGLE_DESKTOP_CLIENT_SECRET`. For local work copy `desktop/.env.example` to
`desktop/.env` (untracked) and fill them in; release builds read the GitHub
secrets of the same names (see "Test builds"). A desktop client's secret is not
confidential, and it still stays out of the repository and the logs. A build
made without them works as before and shows sign-in as unavailable.

### The scraping library

The app reads the portal with
[`msrit-scraper`](https://github.com/nawaab-code/MSRIT-scraper) (PolyForm Strict
1.0.0). The app installs the published
[`msrit-scraper` npm package](https://www.npmjs.com/package/msrit-scraper),
pinned to exactly `0.4.0` in `desktop/package.json`, with its resolved package
recorded in `package-lock.json`. To upgrade, install the new published version
with `npm install --save-exact msrit-scraper@VERSION -w desktop`, update
`LIBRARY_VERSION` in `desktop/src/main/scraper/version.ts`, and commit both
package files and the version constant together. The version contract test
checks the dependency pin and the installed package against that constant.

The controller receives `ScrapeFunction` and `OcrClientFactory` from
`desktop/src/main/scraper/types.ts`. To use a modified or different scraper,
adapt its exports in `desktop/src/main/scraper/index.ts` to these interfaces,
including cancellation, progress callbacks, dataset shapes and error codes.
The renderer calls only the app's IPC methods. An alternative OCR provider
can use any configured endpoint path with the same HTTP contract: a JSON POST
with `image` (base64) and `mime`, returning `{"code":"A0B23"}` or
`{"code":null}`. Endpoint selection applies when the next fetch starts.

### Checks

```bash
npm run lint
npm run typecheck
npm test
npm run build          # unpackaged build into desktop/out
npm run package:dir -w desktop   # unsigned app bundle into desktop/dist
```

CI runs the first four on `ubuntu-latest`, plus a gitleaks scan. macOS builds
never run on a push, because macOS runners are the slowest and dearest: they run
only for a test build (below) or when you start "Build macOS app" by hand.

## Test builds

Builds for trying the app (DESK-12), published as pre-releases on this
repository's
[Releases page](https://github.com/Nawaab-Labs/university-social-apps/releases).
They are for students who were asked to test; the app is not in any store yet,
and a pre-release can change or break between versions. The macOS app is signed
by Nawaab Labs and notarized by Apple (see "Signing and notarization" below);
the Linux and Windows files are not signed. A release has a `.dmg` and `.zip` for macOS
(`arm64` for Apple silicon, `x64` for Intel), an AppImage and a `.deb` for Linux,
an installer (`.exe`) and a `.zip` for Windows x64 (see [Windows](#windows)),
`SHA256SUMS.txt`, and the update files the app reads (see [Updates](#updates)). The release notes say how to install each file and how to
check its checksum.

To cut one:

1. Set `version` in `desktop/package.json` (for example `0.1.0-test.2`) and
   write what changed in `desktop/RELEASE_NOTES.md` (plain words for students: the
   app shows it as "What is new" when it offers the update). Commit both to `main`.
2. Tag that commit `desktop-v` plus the same version, and push the tag:

   ```bash
   git tag desktop-v0.1.0-test.2
   git push origin desktop-v0.1.0-test.2
   ```

The build steps get `GOOGLE_DESKTOP_CLIENT_ID` and
`GOOGLE_DESKTOP_CLIENT_SECRET` from the repository secrets so a test build can
sign in; without the secrets the build still works and has no sign-in. The same
two values end up inside every published build, which is why they are not
treated as confidential (see "Signing in and sending").

The "Desktop test build" workflow checks that the tag and `package.json` agree
and that the tagged commit is on `main` (it fails if not), runs lint, typecheck and tests, then builds the OCR runtime and app on two native
macOS runners (Apple Silicon and Intel), one Linux runner and one Windows
runner before creating the pre-release. Runtime freezing, signing and Apple
notarization can extend the build time. It
runs only on a `desktop-v*` tag push; "Run workflow" in the Actions tab builds
everything without publishing, and keeps the files for 7 days as workflow
artifacts.

### Signing and notarization (macOS)

A tag build signs the macOS app with Nawaab Labs' Developer ID Application
certificate and has Apple notarize it, then checks the result (`codesign`,
`stapler validate`, `spctl` must say `Notarized Developer ID`) before anything is
published. Students open it with no right-click or Terminal step. A tag build
with a missing secret fails; it never falls back to an unsigned app. A manual
"Run workflow" build is ad-hoc signed and never sees the secrets.

The five secrets are **environment secrets** of the `desktop-release`
environment (Settings, Environments), which only `desktop-v*` tags may use. The
signed macOS job is the only job that runs in it, so no other branch, pull
request or manual run can read them. Set one with
`gh secret set NAME --env desktop-release -R Nawaab-Labs/university-social-apps`.
If the environment's tag rule is ever removed, any branch the workflow runs on
could read them, so keep it.

| Secret | What it is |
| --- | --- |
| `MAC_CERT_P12` | The Developer ID Application certificate and its private key, exported as `.p12` and base64-encoded |
| `MAC_CERT_PASSWORD` | The password chosen when exporting the `.p12` |
| `APPLE_API_KEY_P8` | The App Store Connect API key file (`AuthKey_<id>.p8`), Developer role |
| `APPLE_API_KEY_ID` | That key's Key ID |
| `APPLE_API_ISSUER` | The Issuer ID shown above the key list in App Store Connect |

Locally, `npm run package:dir -w desktop` and `package:mac:adhoc` ignore any
certificate; `package:mac` signs and notarizes and needs `CSC_LINK`,
`CSC_KEY_PASSWORD`, `APPLE_API_KEY` (a path), `APPLE_API_KEY_ID` and
`APPLE_API_ISSUER`. The hardened runtime and its two entitlements (the ones
Electron's JavaScript engine needs) are in `desktop/build/entitlements.mac.plist`.

Windows has no signing yet; see [Windows](#windows). The app icon is
`desktop/build/icon.png`.

### Install with Homebrew

The same notarized macOS builds can be installed with
[Homebrew](https://brew.sh) from the Nawaab Labs tap
([`Nawaab-Labs/homebrew-tap`](https://github.com/Nawaab-Labs/homebrew-tap),
DESK-13):

```bash
brew install --cask nawaab-labs/tap/better-university
```

Homebrew picks the `.dmg` that matches your Mac (Apple silicon or Intel), checks
its SHA-256 against the one recorded in the cask, and puts
`Better University.app` in `/Applications`. It needs macOS 13 or newer. If your
Homebrew says the tap is not trusted, it prints the `brew trust` command to run
once (`brew trust nawaab-labs/tap` trusts the whole tap). From
`0.1.0-test.9` on, the app updates itself (it asks first, see DESK-14), so the
cask is marked `auto_updates` and a plain `brew upgrade` leaves the app alone;
`brew upgrade --greedy --cask nawaab-labs/tap/better-university` updates it
through Homebrew anyway. Fresh installs always get the newest release.
`brew uninstall --cask nawaab-labs/tap/better-university` removes the app; add
`--zap` to also delete its saved portal details, records and sign-in on this
computer. The cask follows the newest `desktop-v*` release, so while the builds
are test builds it installs a pre-release.

**How the cask stays current.** `.github/workflows/homebrew-cask.yml` runs when
"Desktop test build" finishes successfully on a `desktop-v*` tag. It reads that
release's `SHA256SUMS.txt`, checks both `.dmg` checksums against the digests
GitHub recorded for the uploaded files, rewrites the version and the two
checksums in `Casks/better-university.rb` and pushes the change to the tap's
`main` branch. It does nothing when the cask already has those values, and it
ignores a release that is not the newest `desktop-v*` one, so re-running an old
build cannot move the cask back. Nobody edits the cask by hand.

The push uses an SSH deploy key with write access to the tap repository only.
The private half is the `HOMEBREW_TAP_DEPLOY_KEY` secret of the `homebrew-tap`
environment (Settings, Environments), which only the `main` branch may use. To
rotate it, generate a new key with `ssh-keygen -t ed25519`, replace the deploy
key in the tap's settings with the new public half, set the new private half
with `gh secret set HOMEBREW_TAP_DEPLOY_KEY --env homebrew-tap -R Nawaab-Labs/university-social-apps`,
and delete the local copy of the key. No personal access token is involved.

## Windows

A Windows x64 build (DESK-15) is attached to each release as an **unsigned**
NSIS installer (`Better-University-<version>-win-x64.exe`) and a zip
(`Better-University-<version>-win-x64.zip`), with their lines in
`SHA256SUMS.txt`. The owner decided on 2026-12-02 to ship it unsigned for now;
whether to sign later (Azure Trusted Signing, a certificate, or the Microsoft
Store only) is still open, so no signing secret is configured for Windows.

**SmartScreen.** Because the build is not signed, Windows shows "Windows
protected your PC" the first time you open it. Choose **More info**, then
**Run anyway**. A browser may also say the download "isn't commonly downloaded";
keep it. Check the SHA-256 with `Get-FileHash -Algorithm SHA256 <file>` against
`SHA256SUMS.txt` if you want to be sure it is ours. The release notes say the
same.

- **Install.** The installer is a short wizard, for the current user only (no
  administrator password; it installs under
  `%LOCALAPPDATA%\Programs\Better University`), and adds Start-menu and desktop
  shortcuts and an entry in Settings, Apps. The zip needs no install: unzip it and run
  `Better University.exe`. Uninstalling keeps your data; **Forget my details** in
  the app removes it (it lives in `%APPDATA%\Better University`).
- **Chrome.** The app drives Google Chrome, found in the per-user install
  (`%LOCALAPPDATA%`) or `Program Files` (the places Playwright looks). Microsoft
  Edge is not used, and without Chrome the app shows its download link.
- **Keychain.** `safeStorage` uses Windows' data protection (DPAPI), tied to your
  Windows account, so the portal details and records are readable only when you
  are signed in to that account. There is no prompt.
- **Tray.** Closing the window keeps the app running in the notification area at
  the right end of the taskbar (Windows may hide the icon behind the **^**
  arrow). It says so once per run. Quit from the icon's menu. Opening the app
  again brings the window back.
- **Build.** `npm run package:win -w desktop` builds both files on a Windows
  machine. The "Desktop test build" workflow's `build-windows` job runs the unit
  tests on `windows-latest`, builds, checks the installer is unsigned, installs
  it silently, starts the app for ten seconds and uninstalls it, then uploads the
  two files. It has no environment and sees no signing secret, and it does not
  upload `latest.yml`.

What has not been checked: a real fetch from the college portal on a physical
Windows computer, the Chrome window and tray on a real desktop, and how
SmartScreen behaves for students. Treat the Windows build as a first test.

## Updates

The app updates itself from this repository's public GitHub releases (DESK-14).
No token is involved and none ships in the app.

**What the student sees.** A few seconds after start, and then once a day, the
app asks GitHub for this repository's release list. If a newer desktop release
exists, a card at the top of the window says so and shows the release's "What is
new" text. If the window is hidden (the app lives in the tray), a system
notification says so once per version. Nothing is downloaded until the student
clicks **Download the update**, and when the download is done the app asks again
(**Restart and update**) before it restarts. It refuses to restart while a
fetch, a send or a sign-in is open, and an update is never installed silently
when the app quits (`autoInstallOnAppQuit` is off). Settings has a **Check for
updates** button. The app asks GitHub at most once every five minutes, whoever
asked: a click inside that gap shows the last result and says so. It sends the
release list's ETag back, so an unchanged list costs nothing, and if GitHub
answers 403 or 429 it waits as long as GitHub asks (`Retry-After` or
`x-ratelimit-reset`, between a minute and a day, an hour when there is no hint),
quietly in the background, with one line in Settings. Only the main process talks to GitHub; the window can only ask
"check", "download", "restart" and "open the download page", with no arguments.

**Which releases count.** Never the same version or an older one
(`allowDowngrade` stays off, and the app checks the number itself first). A test
build (a version with a part like `-test.7`) is offered the next test build or a
final release. A final build is offered final releases only, never a pre-release,
even a higher one, so a stable build is offered nothing until a non-pre-release
exists. Our test builds are published as GitHub pre-releases, so this
rule is what makes them updatable. electron-updater's own GitHub provider (and
its `allowPrerelease` and channel settings) does not fit: it expects release tags
like `v1.2.3`, ours are `desktop-v1.2.3`, so it would skip every one. The app
therefore reads the release list itself (`desktop/src/main/updatePolicy.ts`, with
tests), picks the release by the rule above and points electron-updater at that
one release's download folder. electron-updater's `allowPrerelease` is set to
the same rule, but it is not what decides.

**What is checked before an update runs.**

- **macOS.** The release's `latest-mac.yml` lists the zip and its sha512, which
  electron-updater checks after the download. It then hands the zip to
  Squirrel.Mac, which only installs it if the new app's code signature is valid
  and satisfies the *designated requirement of the app that is running*
  (`SQRLCodeSignature` in Squirrel.Mac's source: the installed app's
  requirement, checked on the update with `SecStaticCodeCheckValidity`). For our
  Developer ID builds that requirement is Apple's certificate chain plus our
  bundle identifier and Team ID, so a zip signed by anyone else, or unsigned, is
  refused. This comes from reading Squirrel.Mac and electron-updater; it has not
  yet been seen working end to end. That is the test.9 to test.10 trial, still to
  come. A consequence: an ad-hoc build (a manual workflow run,
  `package:mac:adhoc`) cannot be updated.
- **Where the files come from.** Release files are served through GitHub's CDN
  (a redirect to `objects.githubusercontent.com`), which is expected. What makes
  a download trustworthy is not the address but the sha512 in the update file,
  the macOS signature, and a build-time check: the release workflow fails if any
  `url:` or `path:` in `latest-mac.yml` or `latest-linux.yml` is anything but a
  bare file name (`desktop/scripts/check-update-files.mjs`), because
  electron-updater would otherwise follow an absolute address there away from the
  release.
- **Linux AppImage.** The only check is the sha512 in `latest-linux.yml`, which
  electron-updater fetches over HTTPS from the same release as the file and
  compares with the download. That catches a damaged or truncated download. It is
  not a signature: whoever can change a release's files can change both. The
  protection is who may publish releases here (only admins can create
  `desktop-v*` tags, and the release workflow publishes them), not cryptography.
- **Linux `.deb`.** A `.deb` install cannot replace itself. The app still tells
  the student a new version exists, with its notes, and opens the release page;
  they install the new `.deb` as before.
- **Windows.** No updater yet. The app says nothing about updates there, and
  the release has no `latest.yml` or Windows `.blockmap`; download the new
  installer from the release page.

**What the build publishes.** electron-builder writes `latest-mac.yml`,
`latest-linux.yml` and the `.blockmap` files (they let a download fetch only what
changed) next to the installers (`publish` in `desktop/electron-builder.yml`,
with `channel: latest` so the file names do not change with the version). The
workflow uploads them to the release with the other files, and
`SHA256SUMS.txt` lists them too. The macOS zip is required: a Mac updates from the
zip, the dmg is only for the first install. A development run (`npm run dev`)
never checks for updates.

## How the desktop app is put together

- **Chrome, not Electron's browser.** The portal refuses bundled Chromium at
  login, so the main process drives the student's installed Google Chrome
  through `playwright-core` (`channel: 'chrome'`, visible). App windows only
  show our own local page.
- **Locked-down windows.** `contextIsolation`, `sandbox`, no Node in the page,
  a strict CSP, no network from any window, and a preload exposing a handful of
  named functions (`desktop/src/shared/ipc.ts`).
- **Secrets stay encrypted.** The portal USN, date of birth and second factor,
  the Better University session, the send history and the scraped results are
  written only after encryption with Electron `safeStorage`, whose key is in the
  OS keychain. On Linux, with no keyring, the app refuses to store them. If the
  keychain exists but refuses access (a macOS **Deny**), the same stores keep
  their contents in memory for that run only, never on disk, and a window notice
  offers **Save my details** to ask again (`desktop/src/main/secureStorage.ts`).
  Nothing logs them.
- **Requests come from the main process only.** The window cannot reach the
  network. Google, Better University and this repository's GitHub releases
  (updates) are called from `desktop/src/main` (`google/`, `desktop/`,
  `update*.ts`). The scraper calls the configured OCR endpoint with
  security-code images only; OCR requests never contain portal credentials,
  cookies or academic records. The only addresses opened in a browser are
  Google's sign-in page and, for a `.deb` install, a release page of this
  repository. No token, ID, USN or mark is logged.
- **The student is present.** `desktop/src/main/scrapeController.ts` holds the
  rules the library does not: a fetch starts only from a click while the window
  shows, the Chrome window is always visible, one fetch at a time, automatic
  security-code recognition has a manual takeover and fallback, and no fetch or
  send runs on a timer (only the update check does, and it only looks).
- **Scraper seam.** `desktop/src/main/scraper/` holds the library interface the
  app codes against (`types.ts`) and the plain-words message for each library
  error code (`errors.ts`). The library's own messages are never shown or
  logged.

## Licence

This project is licensed under the [PolyForm Strict License 1.0.0](LICENSE), a
source-available licence. In plain words:

- You may use it for personal, non-commercial purposes: study, research,
  experiments, hobby projects and personal use. Charities, schools,
  universities, public research bodies and government institutions may use it
  too.
- You may not use it commercially.
- You may not share it or changed versions of it, and you may not build a
  copy or a competing app from it.
- For any other use, contact the maintainers through GitHub.

Please read [LICENSE](LICENSE) for the exact terms; it is the legal text, and
this summary is not.

The installed `msrit-scraper` 0.4.0 package is under the same PolyForm Strict
licence; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

### Name and logo

The licence covers the code, not the "Better University" name or logo. Forks
and other projects may not use them.

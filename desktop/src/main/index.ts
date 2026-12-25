import { app, BrowserWindow, dialog, Notification, safeStorage, shell, type Tray } from 'electron'
import { autoUpdater } from 'electron-updater'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findChrome } from './chrome'
import { ChromeSession } from './chromeSession'
import { CredentialVault } from './credentials'
import { AccountController } from './desktop/account'
import { clientPlatform } from './desktop/api'
import { SendHistoryStore } from './desktop/historyStore'
import { PushController } from './desktop/push'
import { SessionStore } from './desktop/sessionStore'
import { createBrowserOpener } from './google/browser'
import { registerIpc, sendStateToWindow } from './ipc'
import { LocalOcrService } from './localOcr'
import { ResultStore } from './resultStore'
import { ScrapeController } from './scrapeController'
import { createOcrClient, scrape } from './scraper'
import { CATALOGUE } from './scraper/catalogue'
import { ScraperData } from './scraper/data'
import { ScraperHub } from './scraper/hub'
import { ScraperInstaller } from './scraper/install'
import { LIBRARY_VERSION } from './scraper/version'
import { createSafeStorageCipher } from './secureStorage'
import { SettingsStore } from './settings'
import { createTray } from './tray'
import { UpdateController } from './updateController'
import { updateMode } from './updatePolicy'
import { createMainWindow, lockDownSession } from './window'
import { DEFAULT_OCR_ENDPOINT, IPC } from '../shared/ipc'

// Fix the name before anything reads the user-data path from it.
app.setName('Better University')
// Windows groups the taskbar button and shows toasts under this id. It matches `appId` in electron-builder.yml,
// which the installer stamps on the Start-menu shortcut.
if (process.platform === 'win32') app.setAppUserModelId('com.nawaablabs.university.desktop')

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let chromeClosedForQuit = false
let trayBalloonShown = false

function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createMainWindow(onWindowClose)
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  if (process.platform === 'darwin') void app.dock?.show()
}

// Closing the window hides it; the app lives in the tray until Quit.
function onWindowClose(event: Electron.Event): void {
  if (quitting) return
  event.preventDefault()
  hideWindow()
}

function hideWindow(): void {
  mainWindow?.hide()
  if (process.platform === 'darwin') app.dock?.hide()
  // Windows keeps new tray icons in the overflow flyout, so a student who closes the window may think the
  // app quit. Say once per run where it went.
  if (process.platform === 'win32' && !trayBalloonShown && tray && !tray.isDestroyed()) {
    trayBalloonShown = true
    tray.displayBalloon({
      iconType: 'info',
      title: 'Better University is still running',
      content: 'It is in the notification area. Click its icon to open it again, or choose Quit there.',
    })
  }
}

function main(): void {
  // One instance only: a second launch just brings the first one forward.
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', showWindow)

  const cipher = createSafeStorageCipher(safeStorage)

  app
    .whenReady()
    .then(() => {
      lockDownSession()

      const userData = app.getPath('userData')
      const vault = new CredentialVault(cipher, join(userData, 'credentials.bin'))
      // The scrape flow saves results through this store.
      const store = new ResultStore({ cipher, filePath: join(userData, 'results.bin') })
      const settings = new SettingsStore(join(userData, 'settings.json'))
      const diagnosticsDir = join(userData, 'diagnostics')
      const sessions = new SessionStore(cipher, join(userData, 'desktop-session.bin'))
      const history = new SendHistoryStore(cipher, join(userData, 'send-history.bin'))

      const broadcast = (): void => {
        if (!mainWindow || mainWindow.isDestroyed()) return
        sendStateToWindow(deps, (state) => mainWindow?.webContents.send(IPC.stateChanged, state))
      }
      // The student must be looking at the app to start a fetch or a send.
      const isWindowVisible = (): boolean => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized())
      const chrome = new ChromeSession(undefined, broadcast)
      const localOcr = new LocalOcrService({ resourcesPath: process.resourcesPath, onChange: broadcast })
      const scrapeController = new ScrapeController({
        scrape,
        createOcrClient,
        recognizeLocal: async (request) => {
          await localOcr.ensureReady(request.signal)
          if (request.signal?.aborted) throw new Error('Recognition cancelled')
          return createOcrClient({ endpoint: DEFAULT_OCR_ENDPOINT })(request)
        },
        vault,
        store,
        settings,
        cipher,
        findChrome,
        isWindowVisible,
        diagnosticsDir,
        onChange: broadcast,
        // Manual entry needs the student's attention.
        onCodeNeeded: showWindow,
      })
      // A scraper's release file is downloaded only here, and only what the catalogue in the app names.
      const installer = new ScraperInstaller({ root: join(userData, 'scrapers'), catalogue: CATALOGUE, fetch: (url, init) => fetch(url, init) })
      const window = (): BrowserWindow => {
        showWindow()
        return mainWindow!
      }
      const scrapers = new ScraperHub({
        msrit: scrapeController,
        installer,
        catalogue: CATALOGUE,
        data: new ScraperData(cipher, join(userData, 'scraper-data')),
        cipher,
        filePath: join(userData, 'scraper-choice.json'),
        // Installed and attached scrapers run with this app in Node mode: the student needs no Node of their own.
        nodePath: process.execPath,
        isWindowVisible,
        onChange: broadcast,
        onCodeNeeded: showWindow,
        pickFolder: async () => {
          const picked = await dialog.showOpenDialog(window(), { title: 'Choose a scraper folder', properties: ['openDirectory'] })
          return picked.canceled ? null : (picked.filePaths[0] ?? null)
        },
        confirmFolder: async ({ name, path }) => {
          const answer = await dialog.showMessageBox(window(), {
            type: 'warning',
            title: 'Run this scraper?',
            message: `Allow “${name}” from this folder to run?\n\n${path}`,
            detail:
              'It is not sandboxed: it runs with your own rights on this computer, so it can read your files and use the network. It receives the details you enter for it, including any password. Better University has not checked it. You will be asked again if any file in the folder changes.',
            buttons: ['Cancel', 'Allow this scraper'],
            defaultId: 0,
            cancelId: 0,
          })
          return answer.response === 1
        },
        saveExport: async (fileName, text) => {
          const picked = await dialog.showSaveDialog(window(), { title: 'Export records', defaultPath: fileName, filters: [{ name: 'JSON', extensions: ['json'] }] })
          if (picked.canceled || !picked.filePath) return false
          await writeFile(picked.filePath, text, { mode: 0o600 })
          return true
        },
      })

      // Requests to Better University and Google are made here, in the main process; the window cannot reach the network.
      const request = (url: string, init: RequestInit): Promise<Response> => fetch(url, init)
      const account = new AccountController({
        // Set at build time; empty in a build made without the Google client (sign-in is then unavailable).
        google: { clientId: __GOOGLE_DESKTOP_CLIENT_ID__, clientSecret: __GOOGLE_DESKTOP_CLIENT_SECRET__ },
        fetch: request,
        openUrl: createBrowserOpener((url) => shell.openExternal(url)),
        sessions,
        cipher,
        appVersion: app.getVersion(),
        platform: clientPlatform(),
        onChange: broadcast,
      })
      const push = new PushController({
        account,
        store,
        settings,
        history,
        cipher,
        fetch: request,
        appVersion: app.getVersion(),
        platform: clientPlatform(),
        libraryVersion: LIBRARY_VERSION,
        isWindowVisible,
        scrapeRunning: () => scrapers.running,
        onChange: broadcast,
      })
      // Looks for a newer release on start and once a day; downloads and restarts only when the student clicks (DESK-14).
      const update = new UpdateController({
        mode: updateMode({ packaged: app.isPackaged, platform: process.platform, appImage: process.env.APPIMAGE }),
        currentVersion: app.getVersion(),
        updater: autoUpdater,
        fetch: request,
        // Restarting would cut off a fetch, a send, an open sign-in or the test Chrome.
        busy: () => scrapers.running || push.sending || account.signingIn || chrome.running,
        onChange: broadcast,
        // The app mostly sits in the tray: say so when a background check finds a new version and the window is hidden.
        notifyAvailable: (version) => {
          if (isWindowVisible() || !Notification.isSupported()) return
          const notification = new Notification({ title: 'Better University', body: `Version ${version} is available. Open the app to see what is new.` })
          notification.on('click', showWindow)
          notification.show()
        },
      })
      const deps = { appVersion: app.getVersion(), cipher, vault, store, chrome, scrapers, settings, diagnosticsDir, account, push, history, update, localOcr }
      registerIpc(deps, broadcast, () => mainWindow)

      let quitCleanup: Promise<unknown> | null = null
      app.on('before-quit', (event) => {
        quitting = true
        // No update check should start while the app waits for Chrome to close.
        update.stop()
        // An open sign-in stops listening on its local address.
        if (account.signingIn) account.cancelSignIn()
        if (!chromeClosedForQuit) {
          event.preventDefault()
          if (!quitCleanup) {
            // Stop our shared helper on every quit, including an approved updater restart.
            if (scrapers.running) scrapers.cancel()
            const timeout = new Promise<void>((resolve) => setTimeout(resolve, 5000))
            quitCleanup = Promise.all([localOcr.stop(), Promise.race([Promise.all([scrapers.whenIdle(), chrome.close()]), timeout])])
            const finishQuit = (): void => {
              chromeClosedForQuit = true
              app.quit()
            }
            void quitCleanup.then(finishQuit, finishQuit)
          }
        }
      })

      tray = createTray({ open: showWindow, quit: () => app.quit() })
      showWindow()
      update.start()
      void settings.get().then(({ ocr }) => localOcr.setConsent(ocr.localConsent))
      app.on('activate', showWindow)
    })
    .catch((error: unknown) => {
      console.error('startup failed:', error instanceof Error ? error.message : 'unknown')
      app.exit(1)
    })

  // Staying alive with no window is the point of a tray app.
  app.on('window-all-closed', () => undefined)
  app.on('will-quit', () => tray?.destroy())
}

main()

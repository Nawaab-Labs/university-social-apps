import { app, BrowserWindow, safeStorage, type Tray } from 'electron'
import { join } from 'node:path'
import { ChromeSession } from './chromeSession'
import { CredentialVault } from './credentials'
import { buildState, registerIpc } from './ipc'
import { ResultStore } from './resultStore'
import { createSafeStorageCipher } from './secureStorage'
import { createTray } from './tray'
import { createMainWindow, lockDownSession } from './window'
import { IPC } from '../shared/ipc'

// Fix the name before anything reads the user-data path from it.
app.setName('Better University')

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let chromeClosedForQuit = false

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
      // The scrape flow (DESK-08) saves results through this store.
      const store = new ResultStore({ cipher, filePath: join(userData, 'results.bin') })

      const broadcast = (): void => {
        if (!mainWindow || mainWindow.isDestroyed()) return
        void buildState(deps).then((state) => mainWindow?.webContents.send(IPC.stateChanged, state))
      }
      const chrome = new ChromeSession(undefined, broadcast)
      const deps = { appVersion: app.getVersion(), cipher, vault, store, chrome }
      registerIpc(deps, broadcast)

      app.on('before-quit', (event) => {
        quitting = true
        if (chrome.running && !chromeClosedForQuit) {
          event.preventDefault()
          chromeClosedForQuit = true
          void chrome.close().finally(() => app.quit())
        }
      })

      tray = createTray({ open: showWindow, quit: () => app.quit() })
      showWindow()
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

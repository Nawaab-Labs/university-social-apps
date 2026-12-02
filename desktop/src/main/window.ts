import { app, BrowserWindow, session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isSameLocalPage } from './platform'

/** The one page the app ever loads. */
export const RENDERER_URL = pathToFileURL(join(__dirname, '../renderer/index.html')).href

/** True only for the app's own page. Used to vet who may call the main process. */
export function isTrustedUrl(url: string | undefined): boolean {
  return isSameLocalPage(url, RENDERER_URL)
}

/** Deny everything a window could use to reach beyond the app. Call once, after `ready`. */
export function lockDownSession(): void {
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  // The app shows local files only. Nothing in a window may fetch from the network.
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) =>
    callback({ cancel: true }),
  )
}

export function createMainWindow(onClose: (event: Electron.Event) => void): BrowserWindow {
  const window = new BrowserWindow({
    width: 880,
    height: 640,
    minWidth: 560,
    minHeight: 420,
    show: false,
    title: 'Better University',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  })

  // Windows and Linux would show a File/Edit/View menu bar on the window. The page needs none of it
  // (copy and paste work without), and "Toggle Developer Tools" does not belong in front of a student.
  if (process.platform === 'win32') window.removeMenu()

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.once('ready-to-show', () => window.show())
  window.on('close', onClose)

  void window.loadURL(RENDERER_URL)
  return window
}

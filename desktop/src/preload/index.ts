import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AppState, type CredentialsInput, type DesktopApi } from '../shared/ipc'

// The only thing the page can reach. No generic `invoke`, no `ipcRenderer`.
const api: DesktopApi = {
  getState: () => ipcRenderer.invoke(IPC.getState),
  onStateChanged(listener) {
    const handler = (_event: Electron.IpcRendererEvent, state: AppState): void => listener(state)
    ipcRenderer.on(IPC.stateChanged, handler)
    return () => {
      ipcRenderer.removeListener(IPC.stateChanged, handler)
    }
  },
  openChromeDownload: () => ipcRenderer.invoke(IPC.openChromeDownload),
  chromeSmokeTest: () => ipcRenderer.invoke(IPC.chromeSmokeTest),
  saveCredentials: (input: CredentialsInput) =>
    // Pass plain strings only, whatever the page handed us.
    ipcRenderer.invoke(IPC.saveCredentials, { usn: String(input.usn), password: String(input.password) }),
  clearCredentials: () => ipcRenderer.invoke(IPC.clearCredentials),
}

contextBridge.exposeInMainWorld('desktop', api)

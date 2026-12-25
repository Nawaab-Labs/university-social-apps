import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AppState, type CredentialsInput, type DesktopApi, type OcrSettingsInput, type ScrapeRequest, type SendRequest } from '../shared/ipc'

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
    ipcRenderer.invoke(IPC.saveCredentials, {
      usn: String(input.usn),
      dob: { dd: String(input.dob.dd), mm: String(input.dob.mm), yyyy: String(input.dob.yyyy) },
      secondFactor: { type: String(input.secondFactor.type), value: String(input.secondFactor.value) },
    }),
  clearCredentials: () => ipcRenderer.invoke(IPC.clearCredentials),
  saveToKeychain: () => ipcRenderer.invoke(IPC.saveToKeychain),
  startScrape: (request: ScrapeRequest) => ipcRenderer.invoke(IPC.startScrape, { feeProfile: request.feeProfile === true }),
  cancelScrape: () => ipcRenderer.invoke(IPC.cancelScrape),
  useManualSecurityCode: (requestId: string) => ipcRenderer.invoke(IPC.useManualSecurityCode, requestId),
  submitSecurityCode: (code: string, requestId: string) => ipcRenderer.invoke(IPC.submitSecurityCode, code, requestId),
  getResults: () => ipcRenderer.invoke(IPC.getResults),
  deleteLocalData: () => ipcRenderer.invoke(IPC.deleteLocalData),
  selectScraper: (id: string) => ipcRenderer.invoke(IPC.selectScraper, String(id)),
  installScraper: (id: string) => ipcRenderer.invoke(IPC.installScraper, String(id)),
  cancelInstall: () => ipcRenderer.invoke(IPC.cancelInstall),
  removeScraper: (id: string) => ipcRenderer.invoke(IPC.removeScraper, String(id)),
  // No arguments: the main process picks the folder and asks for consent itself.
  attachFolder: () => ipcRenderer.invoke(IPC.attachFolder),
  approveFolder: () => ipcRenderer.invoke(IPC.approveFolder),
  detachFolder: () => ipcRenderer.invoke(IPC.detachFolder),
  saveScraperDetails: (id: string, values: Record<string, string>) =>
    ipcRenderer.invoke(IPC.saveScraperDetails, String(id), Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)]))),
  clearScraperDetails: () => ipcRenderer.invoke(IPC.clearScraperDetails),
  getScraperResults: () => ipcRenderer.invoke(IPC.getScraperResults),
  exportScraperResults: () => ipcRenderer.invoke(IPC.exportScraperResults),
  setDiagnostics: (on: boolean) => ipcRenderer.invoke(IPC.setDiagnostics, on === true),
  setOcrSettings: (options: OcrSettingsInput) => ipcRenderer.invoke(IPC.setOcrSettings, { mode: options?.mode, provider: options?.provider, endpoint: options?.endpoint }),
  setLocalOcrConsent: (allowed: boolean) => ipcRenderer.invoke(IPC.setLocalOcrConsent, allowed),
  signIn: () => ipcRenderer.invoke(IPC.signIn),
  cancelSignIn: () => ipcRenderer.invoke(IPC.cancelSignIn),
  signOut: () => ipcRenderer.invoke(IPC.signOut),
  // Only the names of the data sets leave the page; the main process decides what they mean.
  sendRecords: (request: SendRequest) => ipcRenderer.invoke(IPC.sendRecords, { datasets: Array.isArray(request.datasets) ? request.datasets.map(String) : [] }),
  getSendHistory: () => ipcRenderer.invoke(IPC.getSendHistory),
  // No arguments: the main process knows which release it offered.
  checkForUpdate: () => ipcRenderer.invoke(IPC.checkForUpdate),
  downloadUpdate: () => ipcRenderer.invoke(IPC.downloadUpdate),
  installUpdate: () => ipcRenderer.invoke(IPC.installUpdate),
  openUpdatePage: () => ipcRenderer.invoke(IPC.openUpdatePage),
}

contextBridge.exposeInMainWorld('desktop', api)

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { loadManifest, type ScraperManifest } from '@university-social/scraper-host'
import {
  FOLDER_ID,
  MSRIT_ID,
  type ActionResult,
  type CollegeOption,
  type ScrapeRequest,
  type ScraperResults,
  type ScraperState,
  type ScrapeStatus,
} from '../../shared/ipc'
import { replaceFile } from '../fsAtomic'
import type { ScrapeController } from '../scrapeController'
import type { Cipher } from '../secureStorage'
import { CustomRun, type CustomRunDeps } from './customRun'
import type { ScraperData } from './data'
import { FolderError, hashFolder, inspectFolder } from './folder'
import { InstallError, type InstallErrorCode, type InstallState, type ScraperInstaller } from './install'
import type { CatalogueEntry } from './catalogue'

/**
 * Which scraper "Fetch my records" uses, and everything done with scrapers
 * other than the bundled MSRIT one. MSRIT runs stay with `ScrapeController`,
 * exactly as before; this only routes to it.
 */

export interface FolderConsent {
  name: string
  path: string
}

export interface ScraperHubDeps extends Pick<CustomRunDeps, 'nodePath' | 'onCodeNeeded' | 'run' | 'codeTimeoutMs'> {
  msrit: ScrapeController
  installer: ScraperInstaller
  catalogue: readonly CatalogueEntry[]
  data: ScraperData
  cipher: Pick<Cipher, 'isAvailable'>
  /** Where the choice and the approved folder are remembered. */
  filePath: string
  isWindowVisible(): boolean
  /** Shows the system folder picker. Null when the student closed it. */
  pickFolder(): Promise<string | null>
  /** Shows the consent for running an attached folder; true only if the student allows it. */
  confirmFolder(consent: FolderConsent): Promise<boolean>
  /** Asks where to save an export and writes it. False when the student closed the dialog. */
  saveExport(fileName: string, text: string): Promise<boolean>
  onChange(): void
}

interface ApprovedFolder {
  path: string
  hash: string
  manifest: ScraperManifest
}

interface Choice {
  selected: string
  folder: ApprovedFolder | null
}

type Failure = Extract<ActionResult, { ok: false }>
const fail = (error: Failure['error'], message: string): Failure => ({ ok: false, error, message })

const INSTALL_MESSAGES: Record<InstallErrorCode, string> = {
  not_ready: 'This college’s scraper is not ready yet.',
  busy: 'Another install is running.',
  download: 'The scraper could not be downloaded. Check your internet connection and try again.',
  redirect: 'The download was sent somewhere unexpected, so it was stopped.',
  size: 'The download was not the expected size, so it was thrown away.',
  hash: 'The download did not match the expected file, so it was thrown away.',
  unsafe: 'The download was not a safe scraper file, so it was thrown away.',
  manifest: 'The download did not describe the expected scraper, so it was thrown away.',
  cancelled: 'The download was cancelled.',
  timeout: 'The download took too long and was stopped.',
  disk: 'The scraper could not be written to this computer. Check the free space and try again.',
}

const keyOfCollege = (id: string): string => `college-${id}`
const keyOfFolder = (path: string): string => `folder-${createHash('sha256').update(path).digest('hex').slice(0, 32)}`

interface Selected {
  id: string
  kind: 'college' | 'folder'
  key: string
  name: string
  draft: boolean
  manifest: ScraperManifest | null
  problem: string | null
}

export class ScraperHub {
  private choice: Choice | null = null
  private loading: Promise<Choice> | null = null
  private states: Map<string, { state: InstallState; removable: boolean }> | null = null
  private folderChanged = false
  private installing: { id: string; percent: number; abort: AbortController } | null = null
  /** Claimed synchronously, so a choice cannot change while a run is being started. */
  private starting = false
  private readonly custom: CustomRun
  private runKey = ''

  constructor(private readonly deps: ScraperHubDeps) {
    this.custom = new CustomRun({
      nodePath: deps.nodePath,
      run: deps.run,
      codeTimeoutMs: deps.codeTimeoutMs,
      onCodeNeeded: deps.onCodeNeeded,
      onChange: deps.onChange,
      save: (datasets) => deps.data.saveResults(this.runKey, datasets),
    })
  }

  // ----- the choice ---------------------------------------------------------

  private load(): Promise<Choice> {
    return (this.loading ??= this.read())
  }

  private async read(): Promise<Choice> {
    let choice: Choice = { selected: MSRIT_ID, folder: null }
    try {
      const saved = JSON.parse(await readFile(this.deps.filePath, 'utf8')) as Partial<Choice>
      const folder = saved.folder && typeof saved.folder.path === 'string' && typeof saved.folder.hash === 'string' ? saved.folder : null
      const known = saved.selected === FOLDER_ID ? folder !== null : this.deps.catalogue.some((entry) => entry.id === saved.selected)
      choice = { selected: known ? String(saved.selected) : MSRIT_ID, folder }
    } catch {
      // Nothing chosen yet: MSRIT, as before this existed.
    }
    this.choice = choice
    if (choice.folder) await this.checkFolder(choice.folder)
    return choice
  }

  private async write(change: Partial<Choice>): Promise<void> {
    const next = { ...(await this.load()), ...change }
    await mkdir(dirname(this.deps.filePath), { recursive: true })
    const temp = `${this.deps.filePath}.tmp`
    await writeFile(temp, JSON.stringify(next), { mode: 0o600 })
    await replaceFile(temp, this.deps.filePath)
    this.choice = next
    this.loading = Promise.resolve(next)
  }

  /** True when the bundled MSRIT scraper is chosen: the only one that may send records. */
  async msritSelected(): Promise<boolean> {
    return (await this.load()).selected === MSRIT_ID
  }

  async select(id: unknown): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
    const choice = await this.load()
    const known = id === MSRIT_ID || (id === FOLDER_ID && choice.folder !== null) || this.deps.catalogue.some((entry) => entry.id === id)
    if (typeof id !== 'string' || !known) return fail('invalid_input', 'Choose a college from the list.')
    if (id === FOLDER_ID && choice.folder) await this.checkFolder(choice.folder)
    else if (id !== MSRIT_ID && (await this.installState(id)) === 'not_ready') return fail('invalid_input', INSTALL_MESSAGES.not_ready)
    this.custom.reset()
    await this.write({ selected: id })
    this.deps.onChange()
    return { ok: true }
  }

  private async selected(): Promise<Selected | null> {
    const choice = await this.load()
    if (choice.selected === MSRIT_ID) return null
    if (choice.selected === FOLDER_ID && choice.folder) {
      const { path, manifest } = choice.folder
      return {
        id: FOLDER_ID,
        kind: 'folder',
        key: keyOfFolder(path),
        name: manifest.name,
        draft: manifest.status === 'draft',
        manifest,
        problem: this.folderChanged ? 'The folder has changed. Review it and allow it again.' : null,
      }
    }
    const entry = this.deps.catalogue.find((candidate) => candidate.id === choice.selected)
    if (!entry) return null
    const state = await this.installState(entry.id)
    const manifest = state === 'installed' ? await loadManifest(this.deps.installer.filesDir(entry.id)).catch(() => null) : null
    const problem = {
      not_ready: INSTALL_MESSAGES.not_ready,
      not_installed: 'Install this college’s scraper first.',
      update: 'Update this college’s scraper to go on.',
      installed: manifest ? null : 'The installed files are damaged. Repair the scraper.',
    }[state]
    return { id: entry.id, kind: 'college', key: keyOfCollege(entry.id), name: entry.name, draft: entry.status === 'draft', manifest, problem }
  }

  // ----- installed colleges -------------------------------------------------

  private async installStates(): Promise<Map<string, { state: InstallState; removable: boolean }>> {
    if (this.states) return this.states
    const states = new Map<string, { state: InstallState; removable: boolean }>()
    for (const { id } of this.deps.catalogue) {
      states.set(id, { state: await this.deps.installer.state(id), removable: await this.deps.installer.hasFiles(id) })
    }
    return (this.states = states)
  }

  private async installState(id: string): Promise<InstallState> {
    return (await this.installStates()).get(id)?.state ?? 'not_ready'
  }

  async install(id: unknown): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
    if (this.installing) return fail('scrape_running', INSTALL_MESSAGES.busy)
    if (typeof id !== 'string' || !this.deps.installer.entry(id)) return fail('invalid_input', 'Choose a college from the list.')
    const installing = { id, percent: 0, abort: new AbortController() }
    this.installing = installing
    this.deps.onChange()
    try {
      await this.deps.installer.install(id, {
        signal: installing.abort.signal,
        onProgress: (received, total) => {
          const percent = total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 0
          if (percent === installing.percent) return
          installing.percent = percent
          this.deps.onChange()
        },
      })
      this.states = null
      // A fetch started during the download keeps the screen it is on.
      if (!this.running) {
        this.custom.reset()
        await this.write({ selected: id })
      }
      return { ok: true }
    } catch (error) {
      if (error instanceof InstallError) return fail(error.code === 'cancelled' ? 'not_running' : 'failed', INSTALL_MESSAGES[error.code])
      console.error('installing a scraper failed:', error instanceof Error ? error.name : 'unknown')
      return fail('failed', 'The scraper could not be installed.')
    } finally {
      this.states = null
      this.installing = null
      this.deps.onChange()
    }
  }

  cancelInstall(): ActionResult {
    if (!this.installing) return fail('not_running', 'Nothing is being installed.')
    this.installing.abort.abort()
    return { ok: true }
  }

  /** Removes the scraper, its saved details and what it fetched. */
  async remove(id: unknown): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is running. Cancel it first.')
    if (this.installing) return fail('scrape_running', INSTALL_MESSAGES.busy)
    if (typeof id !== 'string' || !this.deps.installer.entry(id)) return fail('invalid_input', 'Choose a college from the list.')
    await this.deps.installer.remove(id)
    await this.forget(keyOfCollege(id))
    this.states = null
    if ((await this.load()).selected === id) await this.write({ selected: MSRIT_ID })
    this.custom.reset()
    this.deps.onChange()
    return { ok: true }
  }

  private async forget(key: string): Promise<void> {
    await this.deps.data.clearCredentials(key)
    await this.deps.data.clearResults(key)
  }

  // ----- an attached folder -------------------------------------------------

  private async checkFolder(folder: ApprovedFolder): Promise<boolean> {
    const hash = await hashFolder(folder.path).catch(() => null)
    this.folderChanged = hash !== folder.hash
    return !this.folderChanged
  }

  async attachFolder(): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
    const picked = await this.deps.pickFolder()
    if (picked === null) return { ok: true }
    return this.approve(picked)
  }

  async approveFolder(): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
    const { folder } = await this.load()
    if (!folder) return fail('invalid_input', 'No folder is attached.')
    return this.approve(folder.path)
  }

  private async approve(path: string): Promise<ActionResult> {
    let found
    try {
      found = await inspectFolder(path)
    } catch (error) {
      if (error instanceof FolderError) return fail('invalid_input', error.message)
      console.error('reading a scraper folder failed:', error instanceof Error ? error.name : 'unknown')
      return fail('failed', 'That folder could not be read.')
    }
    if (!(await this.deps.confirmFolder({ name: found.manifest.name, path: found.path }))) {
      return fail('not_running', 'Nothing was allowed to run.')
    }
    if (this.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
    const previous = (await this.load()).folder
    if (previous && previous.path !== found.path) await this.forget(keyOfFolder(previous.path))
    // Details typed for the earlier contents are not handed to the new ones.
    if (previous?.hash !== found.hash) await this.deps.data.clearCredentials(keyOfFolder(found.path))
    this.folderChanged = false
    this.custom.reset()
    await this.write({ selected: FOLDER_ID, folder: { path: found.path, hash: found.hash, manifest: found.manifest } })
    this.deps.onChange()
    return { ok: true }
  }

  async detachFolder(): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is running. Cancel it first.')
    const { folder, selected } = await this.load()
    if (!folder) return { ok: true }
    await this.forget(keyOfFolder(folder.path))
    this.custom.reset()
    await this.write({ folder: null, selected: selected === FOLDER_ID ? MSRIT_ID : selected })
    this.deps.onChange()
    return { ok: true }
  }

  // ----- details and results ------------------------------------------------

  async saveDetails(id: unknown, values: unknown): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is running. Wait for it to finish.')
    const selected = await this.selected()
    // The form names the scraper it was drawn for: details never follow a change of choice.
    if (!selected || selected.id !== id || !selected.manifest) return fail('invalid_input', 'Choose the college again.')
    if (!(await this.deps.cipher.isAvailable())) return fail('secure_storage_unavailable', 'This computer has no keychain to keep your details safely.')
    if (selected.kind === 'folder' && !(await this.checkFolder((await this.load()).folder!))) {
      this.deps.onChange()
      return fail('invalid_input', 'The folder has changed. Review it and allow it again.')
    }
    if (!(await this.deps.data.saveCredentials(selected.key, selected.manifest.credentials, values))) {
      return fail('invalid_input', 'Fill in every field.')
    }
    this.deps.onChange()
    return { ok: true }
  }

  async clearDetails(): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is running. Cancel it first.')
    const selected = await this.selected()
    if (selected) await this.deps.data.clearCredentials(selected.key)
    this.deps.onChange()
    return { ok: true }
  }

  /** "Forget my details": every other scraper's saved details. */
  forgetAllDetails(): Promise<void> {
    return this.deps.data.clearAllCredentials()
  }

  /** "Delete local data": everything other scrapers fetched. */
  deleteAllResults(): Promise<void> {
    this.custom.reset()
    return this.deps.data.clearAllResults()
  }

  async results(): Promise<ScraperResults | null> {
    const selected = await this.selected()
    if (!selected || !(await this.deps.cipher.isAvailable())) return null
    const sets = await this.deps.data.loadResults(selected.key)
    const pick = (name: string) => (Object.hasOwn(sets, name) ? { savedAt: sets[name]!.saved_at, value: sets[name]!.value as never } : null)
    return {
      academics: pick('academics'),
      academic_history: pick('academic_history'),
      other: Object.keys(sets).filter((name) => name !== 'academics' && name !== 'academic_history'),
    }
  }

  async exportResults(): Promise<ActionResult> {
    const selected = await this.selected()
    const sets = selected ? await this.deps.data.loadResults(selected.key) : {}
    if (!selected || Object.keys(sets).length === 0) return fail('nothing_to_send', 'There is nothing to export yet.')
    const name = `${selected.manifest?.id ?? selected.id}-records.json`
    try {
      const written = await this.deps.saveExport(name, `${JSON.stringify(sets, null, 2)}\n`)
      return written ? { ok: true } : fail('not_running', 'Nothing was exported.')
    } catch (error) {
      console.error('exporting failed:', error instanceof Error ? error.name : 'unknown')
      return fail('failed', 'The file could not be written.')
    }
  }

  // ----- running ------------------------------------------------------------

  get running(): boolean {
    return this.starting || this.deps.msrit.running || this.custom.running
  }

  whenIdle(): Promise<unknown> {
    return Promise.all([this.deps.msrit.whenIdle(), this.custom.whenIdle()])
  }

  get scrapeState(): ScrapeStatus {
    return this.choice && this.choice.selected !== MSRIT_ID ? this.custom.state : this.deps.msrit.state
  }

  async start(request: ScrapeRequest): Promise<ActionResult> {
    if (this.running) return fail('scrape_running', 'A fetch is already running.')
    this.starting = true
    try {
      if ((await this.load()).selected === MSRIT_ID) return await this.deps.msrit.start(request)
      return await this.startCustom()
    } catch (error) {
      console.error('could not start a fetch:', error instanceof Error ? error.name : 'unknown')
      return fail('failed', 'The fetch could not be started.')
    } finally {
      this.starting = false
    }
  }

  private async startCustom(): Promise<ActionResult> {
    if (!this.deps.isWindowVisible()) return fail('not_present', 'Open the app window to fetch your records.')
    if (this.installing) return fail('scrape_running', INSTALL_MESSAGES.busy)
    if (!(await this.deps.cipher.isAvailable())) return fail('secure_storage_unavailable', 'This computer has no keychain to keep your records safely.')
    const selected = await this.selected()
    if (!selected?.manifest || selected.problem) return fail('failed', selected?.problem ?? 'Choose a college first.')
    const credentials = await this.deps.data.credentials(selected.key, selected.manifest.credentials)
    if (!credentials) return fail('no_credentials', 'Save your details for this scraper first.')

    // The last thing before it runs: the files must still be the installed release, or the approved folder.
    let dir: string | null
    if (selected.kind === 'folder') {
      const folder = (await this.load()).folder!
      dir = (await this.checkFolder(folder)) ? folder.path : null
    } else {
      dir = await this.deps.installer.verify(selected.id)
    }
    if (dir === null) {
      this.deps.onChange()
      return fail('failed', selected.kind === 'folder' ? 'The folder has changed. Review it and allow it again.' : 'The installed files are damaged. Repair the scraper.')
    }
    this.runKey = selected.key
    return this.custom.start({ dir, manifest: selected.manifest, credentials })
  }

  cancel(): ActionResult {
    return this.custom.running ? this.custom.cancel() : this.deps.msrit.cancel()
  }

  useManualSecurityCode(requestId: unknown): ActionResult {
    return this.custom.running ? this.custom.useManualSecurityCode() : this.deps.msrit.useManualSecurityCode(requestId)
  }

  submitSecurityCode(code: unknown, requestId: unknown): ActionResult {
    return this.custom.running ? this.custom.submitSecurityCode(code, requestId) : this.deps.msrit.submitSecurityCode(code, requestId)
  }

  // ----- what the window sees -----------------------------------------------

  async state(): Promise<ScraperState> {
    const choice = await this.load()
    const states = await this.installStates()
    const colleges: CollegeOption[] = [
      { id: MSRIT_ID, name: 'MSRIT', status: 'built_in', draft: false, removable: false },
      ...this.deps.catalogue.map((entry) => ({
        id: entry.id,
        name: entry.name,
        status: states.get(entry.id)?.state ?? ('not_ready' as const),
        draft: entry.status === 'draft',
        removable: states.get(entry.id)?.removable ?? false,
      })),
    ]
    const selected = await this.selected()
    let detailsSaved = false
    let savedAt: string | null = null
    if (selected && (await this.deps.cipher.isAvailable())) {
      if (selected.manifest) detailsSaved = (await this.deps.data.credentials(selected.key, selected.manifest.credentials)) !== null
      const times = Object.values(await this.deps.data.loadResults(selected.key)).map((set) => set.saved_at)
      savedAt = times.sort().at(-1) ?? null
    }
    return {
      selected: selected
        ? { id: selected.id, kind: selected.kind, name: selected.name, draft: selected.draft, fields: selected.manifest?.credentials ?? [], detailsSaved, problem: selected.problem, savedAt }
        : { id: MSRIT_ID, kind: 'msrit', name: 'MSRIT', draft: false, fields: [], detailsSaved: false, problem: null, savedAt: null },
      colleges,
      folder: choice.folder
        ? { name: choice.folder.manifest.name, path: choice.folder.path, draft: choice.folder.manifest.status === 'draft', changed: this.folderChanged }
        : null,
      installing: this.installing ? { id: this.installing.id, percent: this.installing.percent } : null,
    }
  }
}

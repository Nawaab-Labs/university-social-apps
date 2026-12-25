import { cp, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScrapeController } from '../src/main/scrapeController'
import type { CatalogueEntry } from '../src/main/scraper/catalogue'
import { ScraperData } from '../src/main/scraper/data'
import { ScraperHub, type ScraperHubDeps } from '../src/main/scraper/hub'
import { ScraperInstaller } from '../src/main/scraper/install'
import { createHandlers, type IpcDeps } from '../src/main/ipc'
import { IPC } from '../src/shared/ipc'
import { aesCipher, useTempDir } from './helpers'
import { fakeGitHub, releaseUrl, SAMPLE_DIR, sampleEntry, sampleRelease } from './scraperHelpers'

vi.mock('electron', () => ({ ipcMain: {}, shell: {}, app: { isPackaged: false }, BrowserWindow: class {}, session: {} }))

const SECRET = 'invented-password-41'
const DETAILS = { username: 'invented-person', password: SECRET }

describe('scrapers other than the built-in one', () => {
  const tmp = useTempDir()
  let github: Awaited<ReturnType<typeof fakeGitHub>>
  let entry: CatalogueEntry
  let second: CatalogueEntry

  beforeEach(async () => {
    github = await fakeGitHub()
    const bytes = await sampleRelease(tmp.path())
    github.reply(releaseUrl('1.0.0'), { body: bytes })
    entry = sampleEntry(bytes)
    second = { ...entry, id: 'other-college', name: 'Other College' }
  })
  afterEach(() => github.close())

  function build(options: { catalogue?: CatalogueEntry[]; allow?: boolean; pick?: string | null } = {}) {
    const cipher = aesCipher()
    const catalogue = options.catalogue ?? [entry, second]
    const msritStart = vi.fn(async () => ({ ok: true as const }))
    const msrit = {
      running: false,
      state: { phase: 'idle', last: null },
      start: msritStart,
      cancel: vi.fn(),
      whenIdle: async () => undefined,
    } as unknown as ScrapeController
    const data = new ScraperData(cipher, join(tmp.path(), 'scraper-data'))
    const consent = { allow: options.allow ?? true, pick: options.pick ?? null }
    const confirmFolder = vi.fn(async () => consent.allow)
    const exported: { name: string; text: string }[] = []
    const deps: ScraperHubDeps = {
      msrit,
      installer: new ScraperInstaller({ root: join(tmp.path(), 'scrapers'), catalogue, fetch: github.fetch }),
      catalogue,
      data,
      cipher,
      filePath: join(tmp.path(), 'scraper-choice.json'),
      nodePath: process.execPath,
      isWindowVisible: () => true,
      pickFolder: async () => consent.pick,
      confirmFolder,
      saveExport: async (name, text) => {
        exported.push({ name, text })
        return true
      },
      onChange: () => undefined,
    }
    return { hub: new ScraperHub(deps), deps, data, msritStart, confirmFolder, consent, exported }
  }

  /** Run the sample to the end, answering its code prompt by hand. */
  async function fetchSample(hub: ScraperHub) {
    expect(await hub.start({ feeProfile: false })).toEqual({ ok: true })
    const prompt = await vi.waitFor(() => {
      const status = hub.scrapeState
      if (status.phase !== 'running' || !status.securityCode) throw new Error('no code prompt yet')
      return status.securityCode
    }, 10_000)
    // Only ever typed by a person: the on-device reader has no way in here.
    expect(prompt.mode).toBe('manual')
    expect(hub.submitSecurityCode('AB12C', prompt.requestId)).toEqual({ ok: true })
    await hub.whenIdle()
    return hub.scrapeState
  }

  const copySample = async (name: string) => {
    const dir = join(tmp.path(), name)
    await cp(SAMPLE_DIR, dir, { recursive: true })
    return dir
  }

  it('starts on MSRIT, and hands its runs to the existing controller unchanged', async () => {
    const t = build()
    expect((await t.hub.state()).selected).toMatchObject({ id: 'msrit', kind: 'msrit' })
    expect(await t.hub.msritSelected()).toBe(true)
    await t.hub.start({ feeProfile: true })
    expect(t.msritStart).toHaveBeenCalledWith({ feeProfile: true })
  })

  it('installs, runs, exports and removes a college’s scraper', async () => {
    const t = build()
    expect((await t.hub.state()).colleges.map((c) => [c.id, c.status])).toEqual([['msrit', 'built_in'], ['sample-node', 'not_installed'], ['other-college', 'not_installed']])
    expect(await t.hub.install('sample-node')).toEqual({ ok: true })
    let state = await t.hub.state()
    expect(state.selected).toMatchObject({ id: 'sample-node', draft: true, problem: null, detailsSaved: false })
    expect(state.selected.fields.map((f) => f.key)).toEqual(['username', 'password'])
    expect(await t.hub.start({ feeProfile: false })).toMatchObject({ ok: false, error: 'no_credentials' })

    expect(await t.hub.saveDetails('sample-node', DETAILS)).toEqual({ ok: true })
    expect(await fetchSample(t.hub)).toMatchObject({ phase: 'idle', last: { outcome: 'ok' } })
    const results = await t.hub.results()
    expect(results?.academics?.value.courses[0]?.course_code).toBe('XX101')
    expect(results?.academic_history?.value.cumulative.cgpa).toBe(9)
    expect(t.msritStart).not.toHaveBeenCalled()
    // Kept apart from the MSRIT records, which are the only ones ever sent.
    expect((await readdir(tmp.path())).includes('results.bin')).toBe(false)

    expect(await t.hub.exportResults()).toEqual({ ok: true })
    expect(t.exported[0]!.name).toBe('sample-node-records.json')
    expect(t.exported[0]!.text).toContain('XX101')
    expect(t.exported[0]!.text).not.toContain(SECRET)

    expect(await t.hub.remove('sample-node')).toEqual({ ok: true })
    state = await t.hub.state()
    expect(state.selected.id).toBe('msrit')
    expect(state.colleges[1]!.status).toBe('not_installed')
    expect(await t.data.credentials('college-sample-node', [{ key: 'username', label: 'u', type: 'text' }, { key: 'password', label: 'p', type: 'password' }])).toBeNull()
    expect(await t.data.loadResults('college-sample-node')).toEqual({})
  })

  it('offers an update when the app names a newer version, and runs only after it', async () => {
    const first = build()
    await first.hub.install('sample-node')
    await first.hub.saveDetails('sample-node', DETAILS)

    const next = await sampleRelease(tmp.path(), '1.1.0')
    github.reply(releaseUrl('1.1.0'), { body: next })
    const t = build({ catalogue: [sampleEntry(next, '1.1.0')] })
    const state = await t.hub.state()
    expect(state.colleges[1]!.status).toBe('update')
    expect(state.selected.problem).toMatch(/Update/)
    expect(await t.hub.start({ feeProfile: false })).toMatchObject({ ok: false, message: expect.stringMatching(/Update/) })

    expect(await t.hub.install('sample-node')).toEqual({ ok: true })
    expect((await t.hub.state()).colleges[1]!.status).toBe('installed')
  })

  it('does not move away from an MSRIT fetch started while a scraper was downloading', async () => {
    const t = build()
    const install = t.hub.install('sample-node')
    ;(t.deps.msrit as { running: boolean }).running = true
    expect(await install).toEqual({ ok: true })
    expect((await t.hub.state()).selected.id).toBe('msrit')
  })

  it('will not run installed files that were changed', async () => {
    const t = build()
    await t.hub.install('sample-node')
    await t.hub.saveDetails('sample-node', DETAILS)
    await writeFile(join(tmp.path(), 'scrapers', 'sample-node', 'files', 'scraper.mjs'), 'process.exit(0)')
    expect(await t.hub.start({ feeProfile: false })).toMatchObject({ ok: false, message: expect.stringMatching(/Repair/) })
  })

  it('never offers one scraper the details saved for another', async () => {
    const t = build()
    await t.hub.install('sample-node')
    await t.hub.saveDetails('sample-node', DETAILS)
    await t.hub.install('other-college').catch(() => undefined)
    // The second college's release names another id, so install it by hand from the same files.
    await cp(join(tmp.path(), 'scrapers', 'sample-node'), join(tmp.path(), 'scrapers', 'other-college'), { recursive: true })
    const other = build()
    await other.hub.select('other-college')
    expect((await other.hub.state()).selected).toMatchObject({ id: 'other-college', detailsSaved: false })
    // A form drawn for the first college cannot save into the second.
    expect(await other.hub.saveDetails('sample-node', DETAILS)).toMatchObject({ ok: false })
    // Even a copied details file is refused: it says whose it is.
    await cp(join(tmp.path(), 'scraper-data', 'college-sample-node'), join(tmp.path(), 'scraper-data', 'college-other-college'), { recursive: true })
    expect((await other.hub.state()).selected.detailsSaved).toBe(false)
  })

  it('takes only exactly the fields the manifest asks for', async () => {
    const t = build()
    await t.hub.install('sample-node')
    for (const values of [{ username: 'a' }, { ...DETAILS, extra: 'x' }, { username: '', password: 'p' }, { username: 'a\nb', password: 'p' }, null]) {
      expect(await t.hub.saveDetails('sample-node', values)).toMatchObject({ ok: false, error: 'invalid_input' })
    }
  })

  it('runs an attached folder only after consent naming it', async () => {
    const folder = await copySample('my-scraper')
    const t = build({ pick: folder, allow: false })
    expect(await t.hub.attachFolder()).toMatchObject({ ok: false })
    expect(t.confirmFolder).toHaveBeenCalledWith({ name: 'Sample (invented data)', path: expect.stringMatching(/my-scraper$/) })
    expect((await t.hub.state()).folder).toBeNull()
    expect(await t.hub.select('folder')).toMatchObject({ ok: false })

    t.consent.allow = true
    expect(await t.hub.attachFolder()).toEqual({ ok: true })
    expect((await t.hub.state()).selected).toMatchObject({ id: 'folder', problem: null })
    await t.hub.saveDetails('folder', DETAILS)
    expect(await fetchSample(t.hub)).toMatchObject({ last: { outcome: 'ok' } })
    // Running it wrote nothing into the folder, so it is still the one that was allowed.
    expect((await t.hub.state()).folder?.changed).toBe(false)
  })

  it('refuses a folder that changed until it is allowed again, and then asks for the details again', async () => {
    const folder = await copySample('my-scraper')
    const t = build({ pick: folder })
    await t.hub.attachFolder()
    await t.hub.saveDetails('folder', DETAILS)
    await writeFile(join(folder, 'added.mjs'), '// new')

    expect(await t.hub.start({ feeProfile: false })).toMatchObject({ ok: false, message: expect.stringMatching(/changed/) })
    expect((await t.hub.state()).folder?.changed).toBe(true)
    expect(await t.hub.saveDetails('folder', DETAILS)).toMatchObject({ ok: false })

    t.consent.allow = false
    await t.hub.approveFolder()
    expect(await t.hub.start({ feeProfile: false })).toMatchObject({ ok: false })

    t.consent.allow = true
    expect(await t.hub.approveFolder()).toEqual({ ok: true })
    expect((await t.hub.state()).selected).toMatchObject({ problem: null, detailsSaved: false })
  })

  it('notices a change made while the app was closed', async () => {
    const folder = await copySample('my-scraper')
    const first = build({ pick: folder })
    await first.hub.attachFolder()
    await writeFile(join(folder, 'scraper.mjs'), 'process.exit(0)')
    expect((await build().hub.state()).folder?.changed).toBe(true)
  })

  it('forgets a detached folder’s details and records', async () => {
    const t = build({ pick: await copySample('my-scraper') })
    await t.hub.attachFolder()
    await t.hub.saveDetails('folder', DETAILS)
    await fetchSample(t.hub)
    expect(await t.hub.detachFolder()).toEqual({ ok: true })
    expect((await t.hub.state()).selected.id).toBe('msrit')
    const dirs = await readdir(join(tmp.path(), 'scraper-data'))
    for (const dir of dirs) expect(await readdir(join(tmp.path(), 'scraper-data', dir))).toEqual([])
  })

  it('keeps no detail in plain text', async () => {
    const t = build()
    await t.hub.install('sample-node')
    await t.hub.saveDetails('sample-node', DETAILS)
    const file = await readFile(join(tmp.path(), 'scraper-data', 'college-sample-node', 'credentials.bin'))
    expect(file.toString('latin1')).not.toContain(SECRET)
  })

  it('refuses to send while another scraper is chosen', async () => {
    const t = build()
    const send = vi.fn(async () => ({ ok: true }))
    const handlers = createHandlers({ scrapers: t.hub, push: { send } } as unknown as IpcDeps, () => undefined)
    await t.hub.install('sample-node')
    expect(await handlers[IPC.sendRecords]!({ datasets: ['academics'] })).toMatchObject({ ok: false, error: 'refused' })
    expect(send).not.toHaveBeenCalled()
    await t.hub.select('msrit')
    await handlers[IPC.sendRecords]!({ datasets: ['academics'] })
    expect(send).toHaveBeenCalledOnce()
  })

  it('gives the other-scraper run no way to the security-code reader', async () => {
    const source = await readFile(new URL('../src/main/scraper/customRun.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/localOcr|createOcrClient|recognizeLocal|DEFAULT_OCR_ENDPOINT|8765/)
  })
})

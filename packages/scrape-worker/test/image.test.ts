/** The image's build scripts, run on copies: no Docker needed. */
import { execFile } from 'node:child_process'
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const run = promisify(execFile)
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const installed = path.join(path.dirname(require.resolve('msrit-scraper')), '..')
const prune = path.join(root, 'docker', 'prune-ocr.mjs')

let dir: string
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'worker-image-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('code reader removal', () => {
  it('leaves a library with every reader and no code reader', async () => {
    const copy = path.join(dir, 'msrit-scraper')
    await cp(installed, copy, { recursive: true, filter: (source) => path.basename(source) !== 'node_modules' })
    await run(process.execPath, [prune, copy])

    const names = await readdir(copy, { recursive: true })
    expect(names.filter((name) => /ocr/i.test(name))).toEqual([])
    expect(await readFile(path.join(copy, 'package.json'), 'utf8')).not.toMatch(/ocr|msrit-scrape\.js/i)
    const probe = 'const m = require(process.argv[1]); console.log(JSON.stringify([typeof m.createSession, Object.keys(m.readers).length, "createOcrClient" in m, "DEFAULT_OCR_ENDPOINT" in m]))'
    // The copy has no dependencies of its own: they are found where the original's are.
    const { stdout } = await run(process.execPath, ['-e', probe, path.join(copy, 'src', 'index.js')], {
      env: { ...process.env, NODE_PATH: require.resolve.paths('playwright')!.join(path.delimiter) },
    })
    expect(JSON.parse(stdout)).toEqual(['function', 7, false, false])
  })

  it('fails the build when the library is wired differently', async () => {
    await mkdir(path.join(dir, 'src'))
    await writeFile(path.join(dir, 'src', 'index.js'), 'module.exports = {}\n')
    await expect(run(process.execPath, [prune, dir])).rejects.toThrow(/msrit-scraper changed/)
  })
})

describe('Cloud Run entry paths', () => {
  it('refuses to run without a job', async () => {
    await mkdir(path.join(dir, 'scraper'))
    await mkdir(path.join(dir, 'packages', 'scrape-worker'), { recursive: true })
    await symlink(path.join(root, 'dist'), path.join(dir, 'packages', 'scrape-worker', 'dist'), 'junction')
    const shim = path.join(dir, 'scraper', 'run_stage.mjs')
    await copyFile(path.join(root, 'docker', 'compat.mjs'), shim)
    await expect(run(process.execPath, [shim], { env: {} })).rejects.toThrow(/Set SCRAPE_KIND or SCRAPE_STAGES/)
    // With a job it reaches the worker, which then asks for an identity.
    await expect(run(process.execPath, [shim], { env: { SCRAPE_KIND: 'timetable', WORKER_API_BASE: 'http://127.0.0.1:1' } })).rejects.toThrow(/No worker identity/)
    expect(await readFile(shim, 'utf8')).toContain("'managed'")
  })
})

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LineDecoder, loadManifest, parseManifest, parseScraperMessage } from '../src/index.js'

const good = {
  protocol: 1,
  id: 'x',
  name: 'X',
  version: '1.0.0',
  command: ['node', 'adapter.js'],
  status: 'stable',
  credentials: [{ key: 'usn', label: 'USN', type: 'text' }],
  stages: ['academics'],
  uploads: ['academics'],
}

describe('scraper.json', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'manifest-'))
    await mkdir(path.join(root, 'scraper'))
    await writeFile(path.join(root, 'outside.js'), '')
  })
  afterAll(() => rm(root, { recursive: true, force: true }))

  const load = async (command: string[]) => {
    const folder = path.join(root, 'scraper')
    await writeFile(path.join(folder, 'scraper.json'), JSON.stringify({ ...good, command }))
    return loadManifest(folder)
  }

  it('accepts the contract example and paths inside the folder', async () => {
    expect(parseManifest(good)).toEqual(good)
    await expect(load(['./bin/run', '--config=conf/x.json', 'a/../b'])).resolves.toBeDefined()
  })

  it.each([
    [{ protocol: 2 }],
    [{ protocol: '1' }],
    [{ extra: true }],
    [{ status: 'beta' }],
    [{ command: [] }],
    [{ command: 'node adapter.js' }],
    [{ id: '../x' }],
    [{ uploads: ['fee_profile'] }],
    [{ stages: ['academics', 'academics'] }],
    [{ credentials: [{ key: 'usn', label: 'USN', type: 'file' }] }],
    [{ credentials: [{ key: '__proto__', label: 'x', type: 'text' }] }],
  ])('refuses %j', (change) => {
    expect(() => parseManifest({ ...good, ...change })).toThrow('Invalid scraper.json')
  })

  it.each([
    [['../outside.js']],
    [['node', '../outside.js']],
    [['node', 'a/../../outside.js']],
    [['node', '..\\outside.js']],
    [['node', '/etc/passwd']],
    [['node', 'C:\\x.js']],
    [['node', '\\\\server\\share']],
    [['node', '--require=../outside.js']],
    [['/usr/bin/env']],
    [['node', '..']],
  ])('refuses the command %j', async (command) => {
    await expect(load(command)).rejects.toThrow('outside the scraper folder')
  })

  it.skipIf(process.platform === 'win32')('refuses a link that leaves the folder', async () => {
    await symlink(path.join(root, 'outside.js'), path.join(root, 'scraper', 'linked.js'))
    await expect(load(['node', 'linked.js'])).rejects.toThrow('outside the scraper folder')
  })
})

describe('the line codec', () => {
  const lines = (chunks: Buffer[]) => {
    const decoder = new LineDecoder()
    const found: string[] = []
    for (const chunk of chunks) decoder.push(chunk, (line) => void found.push(line))
    return found
  }

  it('joins lines split anywhere, also inside a character', () => {
    const bytes = Buffer.from('{"a":"é"}\r\n\n{"b":2}\n{"c"')
    expect(lines([...bytes].map((byte) => Buffer.from([byte])))).toEqual(['{"a":"é"}', '{"b":2}'])
  })

  it('refuses bytes that are not UTF-8', () => {
    expect(() => lines([Buffer.from([0xff, 0x0a])])).toThrow('Malformed')
  })

  it.each(['[1]', '"x"', '{}', '{"type":1}', '{"type":"result","result":{"schema_version":2,"errors":[]}}'])(
    'calls %s malformed',
    (line) => {
      expect(() => parseScraperMessage(line)).toThrow('Malformed')
    },
  )
})

// Separate native macOS builders each emit latest-mac.yml. Preserve both sets
// of URLs instead of letting artifact download overwrite one architecture.
import { createReadStream, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { problems } from './check-update-files.mjs'

const builderRequire = createRequire(import.meta.url)
const yaml = builderRequire(builderRequire.resolve('js-yaml', { paths: [dirname(builderRequire.resolve('app-builder-lib'))] }))

export function mergeMacUpdates(inputs) {
  if (inputs.length !== 2) throw new Error('Expected exactly two macOS update files (arm64 and x64).')
  const docs = inputs.map(({ text, name }) => {
    const errors = problems(text)
    if (errors.length) throw new Error(`${name}: ${errors.join('; ')}`)
    return yaml.load(text)
  })
  if (!docs[0]?.version || docs.some((doc) => doc.version !== docs[0].version)) throw new Error('macOS update versions do not match.')
  const files = docs.flatMap((doc) => {
    if (!Array.isArray(doc.files) || !doc.files.length) throw new Error('macOS update files list is empty.')
    return doc.files
  })
  if (new Set(files.map((file) => file.url)).size !== files.length) throw new Error('Duplicate macOS update artifact URL.')
  for (const arch of ['arm64', 'x64']) {
    if (!files.some((file) => file.url.endsWith(`-mac-${arch}.zip`) && typeof file.sha512 === 'string' && typeof file.size === 'number')) {
      throw new Error(`Missing ${arch} macOS zip and its checksum/size.`)
    }
  }
  return yaml.dump({ ...docs[0], files }, { lineWidth: -1 })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory] = process.argv.slice(2)
  if (!directory) throw new Error('Usage: node merge-mac-update-files.mjs <artifact-directory>')
  const inputs = ['arm64', 'x64'].map((arch) => {
    const name = join(directory, `latest-mac-${arch}.yml`)
    return { name, text: readFileSync(name, 'utf8') }
  })
  const merged = mergeMacUpdates(inputs)
  const doc = yaml.load(merged)
  for (const file of doc.files) {
    const archive = join(directory, file.url)
    const name = basename(file.url)
    if (!existsSync(archive)) throw new Error(`Update artifact is missing: ${name}`)
    if (!Number.isSafeInteger(file.size) || file.size < 0 || typeof file.sha512 !== 'string') {
      throw new Error(`Update artifact integrity metadata is invalid: ${name}`)
    }
    const hash = createHash('sha512')
    let size = 0
    for await (const chunk of createReadStream(archive)) {
      size += chunk.length
      hash.update(chunk)
    }
    if (size !== file.size) throw new Error(`Update artifact size mismatch: ${name}`)
    if (hash.digest('base64') !== file.sha512) throw new Error(`Update artifact checksum mismatch: ${name}`)
  }
  writeFileSync(join(directory, 'latest-mac.yml'), merged)
  for (const input of inputs) rmSync(input.name)
  process.stdout.write('latest-mac.yml includes both native Mac architectures.\n')
}

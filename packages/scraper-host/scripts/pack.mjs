// Packs a scraper folder into a release file: node scripts/pack.mjs <scraper-folder> [output-folder]
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { encodeBundle, packScraper } from '../dist/bundle.js'
import { loadManifest } from '../dist/manifest.js'

try {
  const [folder, outputFolder = '.'] = process.argv.slice(2)
  if (!folder) throw new Error('usage: node scripts/pack.mjs <scraper-folder> [output-folder]')
  const manifest = await loadManifest(folder)
  const bytes = encodeBundle(await packScraper(folder))
  await mkdir(outputFolder, { recursive: true })
  const file = path.resolve(outputFolder, `${manifest.id}-${manifest.version}.scraper.gz`)
  await writeFile(file, bytes)
  process.stdout.write(`${file}\nsize: ${bytes.length}\nsha256: ${createHash('sha256').update(bytes).digest('hex')}\n`)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}

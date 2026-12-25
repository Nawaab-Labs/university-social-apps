// The image has no automatic security code reader (scrape-worker.md SW-08).
// msrit-scraper ships one as an option: remove it, and fail the build if the
// package's layout is not the one this knows.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const root = process.argv[2]
if (!root || !existsSync(path.join(root, 'src', 'index.js'))) throw new Error('msrit-scraper was not found.')

for (const entry of ['ocr_service', 'scripts', 'bin', 'tools', 'src/cli', 'src/ocr.js', 'README.md', 'requirements-ocr.txt', 'requirements-ocr-build.txt']) {
  rmSync(path.join(root, entry), { recursive: true, force: true })
}

const index = path.join(root, 'src', 'index.js')
const lines = readFileSync(index, 'utf8').split('\n')
const kept = lines.filter((line) => !/OcrClient|OCR_ENDPOINT|require\('\.\/ocr'\)/.test(line))
if (lines.length - kept.length !== 3) throw new Error('msrit-scraper changed: check how its code reader is wired in.')
writeFileSync(index, kept.join('\n'))

// Its manifest still names what was just removed, the command line included.
const manifest = path.join(root, 'package.json')
const described = JSON.parse(readFileSync(manifest, 'utf8'))
delete described.exports?.['./ocr']
delete described.bin
delete described.files
writeFileSync(manifest, `${JSON.stringify(described, null, 2)}\n`)
rmSync(path.join(root, '..', '.bin', 'msrit-scrape'), { force: true })

const left = readdirSync(root, { recursive: true }).filter((name) => /ocr/i.test(name))
if (left.length) throw new Error(`Code reader files remain: ${left.join(', ')}`)

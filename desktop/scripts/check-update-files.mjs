// Fails when an update file (latest-mac.yml, latest-linux.yml) names anything but a bare file name
// in a `url:` or `path:` entry (DESK-14). electron-updater joins these onto the release's download
// folder with `new URL(name, base)`, so an absolute address or a `/` or `..` in one would send the
// download somewhere else. Run by the release workflow after each build:
//   node desktop/scripts/check-update-files.mjs desktop/dist/latest*.yml
import { readFileSync } from 'node:fs'

/** The problems in one file's text, as short messages. Empty means the file is fine. */
export function problems(text) {
  const found = []
  let entries = 0
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:-\s+)?(url|path):\s*(.*?)\s*$/.exec(line)
    if (!match) continue
    entries += 1
    const value = match[2].replace(/^(['"])(.*)\1$/, '$2')
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(value) || value.includes('..')) found.push(`${match[1]}: ${JSON.stringify(value)} is not a bare file name`)
  }
  if (entries === 0) found.push('no url or path entry found')
  return found
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('check-update-files.mjs')) {
  const files = process.argv.slice(2)
  let failed = files.length === 0
  for (const file of files) {
    let found
    try {
      found = problems(readFileSync(file, 'utf8'))
    } catch {
      found = ['cannot be read']
    }
    for (const message of found) console.error(`::error file=${file}::${message}`)
    if (found.length > 0) failed = true
    else process.stdout.write(`${file}: every url and path is a bare file name\n`)
  }
  if (files.length === 0) console.error('::error::No update files were given.')
  process.exit(failed ? 1 : 0)
}

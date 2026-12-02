// Verifies every embedded native image, including .so modules in Resources
// which the outer app's deep verification may treat as ordinary sealed data.
import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'
import { machoFiles } from './ocr-runtime.mjs'
const [app, mode] = process.argv.slice(2)
if (!app || !['developer-id', 'adhoc'].includes(mode)) throw new Error('Usage: check-ocr-signatures.mjs <app> <developer-id|adhoc>')
// codesign writes its display output to stderr even when it succeeds.
const display = (file) => {
  const result = spawnSync('codesign', ['-dvv', file], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`Cannot inspect code signature: ${file}`)
  return result.stderr
}
const outer = display(app)
const team = /^TeamIdentifier=(.+)$/m.exec(outer)?.[1]
const root = path.join(app, 'Contents', 'Resources', 'ocr')
const native = machoFiles(root)
if (!native.length) throw new Error('Bundled OCR runtime has no native code.')
for (const file of native) {
  execFileSync('codesign', ['--verify', '--strict', '--verbose=2', file], { stdio: 'inherit' })
  const signed = display(file)
  if (mode === 'developer-id') {
    if (!team || team === 'not set' || !signed.includes(`TeamIdentifier=${team}\n`) || !signed.includes('Authority=Developer ID Application: ') || !/flags=.*runtime/.test(signed)) {
      throw new Error(`OCR binary does not have the app's hardened Developer ID signature: ${file}`)
    }
  } else if (!signed.includes('Signature=adhoc')) throw new Error(`OCR binary is not ad-hoc signed: ${file}`)
}
process.stdout.write(`Verified ${native.length} bundled OCR native code signatures.\n`)

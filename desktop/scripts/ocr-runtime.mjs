// electron-builder hooks for the self-contained CPU OCR runtime. Source/UI builds
// do not run these hooks; every installer must include a complete native runtime.
import { accessSync, closeSync, constants, lstatSync, openSync, readSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const archName = (arch) => ({ 1: 'x64', 3: 'arm64' })[arch]
const executable = (platform) => platform === 'win32' ? 'msrit-ocr.exe' : 'msrit-ocr'

export function assertRuntime(root, platform) {
  try {
    accessSync(path.join(root, executable(platform)), platform === 'win32' ? constants.F_OK : constants.X_OK)
    if (!lstatSync(path.join(root, '_internal')).isDirectory()) throw new Error('missing _internal')
    for (const model of ['common.onnx', 'common_old.onnx']) accessSync(path.join(root, '_internal', 'ddddocr', model), constants.R_OK)
    accessSync(path.join(root, 'THIRD_PARTY_NOTICES.txt'), constants.R_OK)
  } catch (cause) {
    throw new Error(`Bundled OCR runtime is missing or incomplete at ${root}. Build and smoke-test msrit-scraper/scripts/build_ocr_runtime.py for this native architecture before packaging.`, { cause })
  }
}

export const beforePack = async ({ arch, packager, electronPlatformName }) => {
  const name = archName(arch)
  if (!name) throw new Error('Bundled OCR packaging supports native x64 and arm64 builds only.')
  assertRuntime(path.join(packager.projectDir, 'build', 'ocr', name, 'msrit-ocr'), electronPlatformName)
}

export function machoFiles(root) {
  const found = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name)
    // PyInstaller framework symlinks refer to files already traversed; signing a
    // real file once avoids framework aliases changing signed resources later.
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      found.push(...machoFiles(file))
      if (entry.name.endsWith('.framework')) found.push(file)
    }
    else if (entry.isFile()) {
      const descriptor = openSync(file, 'r')
      const header = Buffer.alloc(4)
      try { readSync(descriptor, header, 0, 4, 0) } finally { closeSync(descriptor) }
      const magic = header.toString('hex')
      if (['feedface', 'cefaedfe', 'feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(magic)) found.push(file)
    }
  }
  return found
}

export const sign = async (options, packager) => {
  const adhoc = packager.platformSpecificBuildOptions.identity === '-'
  if (!adhoc && !options.identity) throw new Error('A release requires a resolved Developer ID identity; refusing to sign ad-hoc.')
  const root = path.join(options.app, 'Contents', 'Resources', 'ocr')
  assertRuntime(root, 'darwin')
  const binaries = machoFiles(root)
  if (!binaries.includes(path.join(root, 'msrit-ocr'))) throw new Error('Bundled OCR executable is not a native Mach-O binary.')
  const native = new Set(binaries)
  const ignored = options.ignore == null ? [] : Array.isArray(options.ignore) ? options.ignore : [options.ignore]
  // Use the same resolved Developer ID/keychain, hardened runtime, entitlements,
  // timestamp and verification options as electron-builder's normal app signing.
  // Explicitly include every native extension/dylib; model/data files are sealed
  // resources rather than executable code and must not be passed to codesign.
  const builderRequire = createRequire(require.resolve('app-builder-lib'))
  const { signAsync } = builderRequire('@electron/osx-sign')
  await signAsync({
    ...options,
    identity: adhoc ? '-' : options.identity,
    identityValidation: false,
    binaries: [...new Set([...(options.binaries || []), ...binaries])],
    ignore: (file) => (file.startsWith(root + path.sep) && !native.has(file)) || ignored.some((rule) => typeof rule === 'function' ? rule(file) : new RegExp(rule).test(file)),
  })
}


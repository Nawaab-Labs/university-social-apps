import { readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { loadManifest, msritScraperDir, type ScraperManifest } from '@university-social/scraper-host'

export interface Scraper {
  /** How the page and the command line name it: the manifest id, or `mounted:<folder>`. */
  key: string
  dir: string
  builtin: boolean
  manifest: ScraperManifest
}

/** The built-in scraper, then every folder with a `scraper.json` at or directly under `mounted`. */
export async function listScrapers(mounted: string | undefined, warn: (line: string) => void = () => {}): Promise<Scraper[]> {
  const found: Scraper[] = [{ key: 'msrit', dir: msritScraperDir, builtin: true, manifest: await loadManifest(msritScraperDir) }]
  if (!mounted || !existsSync(mounted)) return found
  const folders = existsSync(path.join(mounted, 'scraper.json'))
    ? [mounted]
    : (await readdir(mounted, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => path.join(mounted, entry.name)).sort()
  for (const dir of folders) {
    if (!existsSync(path.join(dir, 'scraper.json'))) continue
    try {
      found.push({ key: `mounted:${path.basename(dir)}`, dir, builtin: false, manifest: await loadManifest(dir) })
    } catch (error) {
      warn(`Skipping the scraper in ${dir}: ${(error as Error).message}`)
    }
  }
  return found
}

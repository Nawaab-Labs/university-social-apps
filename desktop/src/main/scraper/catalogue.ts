/** A pinned release file: the app downloads exactly this url and checks its size and sha256. */
export interface CatalogueRelease {
  version: string
  url: string
  size: number
  sha256: string
}

export interface CatalogueEntry {
  id: string
  name: string
  repository: string
  status: 'stable' | 'draft'
  release: CatalogueRelease | null
}

/**
 * The colleges whose scrapers can be installed. This list ships inside the app
 * and the app installs nothing else. MSRIT is bundled with the app, so it is
 * not listed here.
 */
export const CATALOGUE: readonly CatalogueEntry[] = [
  {
    id: 'ststephens',
    name: "St. Stephen's College",
    repository: 'nawaab-code/StStephens-scraper',
    status: 'draft',
    release: null,
  },
  {
    id: 'srmist',
    name: 'SRM Institute of Science and Technology',
    repository: 'nawaab-code/SRMIST-scraper',
    status: 'draft',
    release: null,
  },
]

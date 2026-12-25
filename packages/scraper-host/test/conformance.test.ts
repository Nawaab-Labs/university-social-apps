import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { loadManifest, msritScraperDir, runScraper } from '../src/index.js'
import { describeConformance, executables } from './conformance.js'

const folder = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url))

describeConformance('the Python sample', {
  manifestDir: folder('../examples/sample-python'),
  credentials: { username: 'invented-person', password: 'invented-password-41' },
})

describeConformance('the Node sample', {
  manifestDir: folder('../examples/sample-node'),
  credentials: { username: 'invented-person', password: 'invented-password-41' },
})

describeConformance('the MSRIT adapter (library faked)', {
  manifestDir: folder('./fixtures/fake-msrit'),
  credentials: { usn: '1MS00XX000', dob: '01-01-2000', second_factor_type: 'father_mobile', second_factor_value: '9999900000' },
})

it('ships the MSRIT manifest the adapter tests stand in for, at the pinned library version', async () => {
  const real = await loadManifest(msritScraperDir)
  const fake = await loadManifest(folder('./fixtures/fake-msrit'))
  expect({ ...fake, command: real.command }).toEqual(real)
  const { dependencies } = (await import('../package.json', { with: { type: 'json' } })).default
  const desktop = (await import('../../../desktop/package.json', { with: { type: 'json' } })).default
  expect(dependencies['msrit-scraper']).toBe(desktop.dependencies['msrit-scraper'])
  expect(real.version).toBe(dependencies['msrit-scraper'])
})

it('starts the built MSRIT adapter, which refuses badly formed details without opening a browser', async () => {
  const outcome = await runScraper({
    manifestDir: folder('../dist/msrit'),
    executables,
    credentials: { usn: '1MS00XX000', dob: 'not a date', second_factor_type: 'father_mobile', second_factor_value: '0' },
  })
  expect(outcome).toMatchObject({ status: 'completed', uploads: [], result: { errors: [{ code: 'invalid_details' }] } })
})

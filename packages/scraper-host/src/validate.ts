import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormatsModule from 'ajv-formats'
import { UPLOAD_SETS, type UploadSet } from './manifest.js'
import type { ScrapeResultDocument } from './protocol/messages.js'

const require = createRequire(import.meta.url)
// ajv-formats is CommonJS: its function is the module itself, its types say `default`.
const addFormats = addFormatsModule as unknown as typeof addFormatsModule.default

const SCHEMA_FILES: Record<UploadSet, string> = { academics: 'academics', academic_history: 'academic-history' }

let validators: Record<UploadSet, ValidateFunction> | null = null

function schema(name: string): { $id: string } {
  return JSON.parse(readFileSync(require.resolve(`msrit-scraper/schema/${name}.schema.json`), 'utf8')) as { $id: string }
}

/** Compiled from the schemas in the pinned `msrit-scraper` package. */
function load(): Record<UploadSet, ValidateFunction> {
  const ajv = new Ajv2020({ strict: false })
  addFormats(ajv)
  ajv.addSchema(schema('common'))
  return { academics: ajv.compile(schema(SCHEMA_FILES.academics)), academic_history: ajv.compile(schema(SCHEMA_FILES.academic_history)) }
}

/**
 * Drops each upload data set that does not match its schema, adding one error
 * entry for it, and keeps the rest. The entry says nothing about the data.
 */
export function validateResult(result: ScrapeResultDocument): ScrapeResultDocument {
  validators ??= load()
  const checked: ScrapeResultDocument = { ...result, errors: [...result.errors] }
  for (const set of UPLOAD_SETS) {
    if (checked[set] === undefined || validators[set](checked[set])) continue
    delete checked[set]
    checked.errors.push({ stage: set, code: 'invalid_data', message: `The ${set} data did not match its schema and was left out.` })
  }
  return checked
}

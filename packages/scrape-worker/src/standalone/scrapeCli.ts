/**
 * The one-shot command line. Details are asked for on a terminal, or read as
 * one JSON object from the first line of stdin; a security code is the next
 * line a person types. The result goes to stdout or `--out`.
 */
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { runScraper, type CodeRequest } from '@university-social/scraper-host'
import type { Env } from '../managed/credentials.js'
import { listScrapers } from './scrapers.js'

export interface CliStreams {
  input: NodeJS.ReadableStream & { isTTY?: boolean }
  output: NodeJS.WritableStream
  /** Prompts and progress, so that stdout holds only the result. */
  status: NodeJS.WritableStream
}

export async function runScrapeCli(argv: string[], env: Env, { input, output, status }: CliStreams): Promise<number> {
  const { values: flags } = parseArgs({
    args: argv,
    options: {
      scraper: { type: 'string', default: 'msrit' },
      out: { type: 'string' },
      'code-image': { type: 'string' },
      trust: { type: 'boolean', default: false },
    },
  })
  const say = (line: string): void => { status.write(`${line}\n`) }
  const scrapers = await listScrapers(env.SCRAPERS_DIR ?? '/scrapers', say)
  const scraper = scrapers.find((candidate) => candidate.key === flags.scraper)
  if (!scraper) {
    say(`No scraper "${flags.scraper}". Available: ${scrapers.map((candidate) => candidate.key).join(', ')}`)
    return 2
  }
  if (!scraper.builtin && !flags.trust) {
    say('This scraper is not built in: it runs with your rights and receives your details. Add --trust to run it.')
    return 2
  }

  let hidden = false
  const echo = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) status.write(chunk)
      done()
    },
  })
  const terminal = Boolean(input.isTTY)
  const lines = createInterface({ input, output: echo, terminal })
  const iterator = lines[Symbol.asyncIterator]()
  const read = async (): Promise<string> => {
    const next = await iterator.next()
    if (next.done) throw new Error('The input ended.')
    return next.value
  }

  const image = flags['code-image'] ?? path.join(tmpdir(), 'scrape-code.png')
  try {
    let credentials: Record<string, string> = {}
    if (terminal) {
      for (const field of scraper.manifest.credentials) {
        status.write(`${field.label}: `)
        hidden = field.type === 'password'
        credentials[field.key] = (await read()).trim()
        if (hidden) status.write('\n')
        hidden = false
      }
    } else {
      try {
        credentials = JSON.parse(await read()) as Record<string, string>
      } catch {
        say('Give the details as one JSON object on the first line of input.')
        return 2
      }
    }

    const askForCode = async ({ image: base64 }: CodeRequest): Promise<string> => {
      try {
        await writeFile(image, Buffer.from(base64, 'base64'), { mode: 0o600 })
      } catch (error) {
        say(`Cannot write the security code image to ${image}. Is that folder writable by this user?`)
        throw error
      }
      say(`Open the security code image at ${image}, then type the code:`)
      return read()
    }
    const outcome = await runScraper({
      manifestDir: scraper.dir,
      credentials,
      headless: env.SCRAPE_WORKER_HEADLESS !== 'false',
      onStage: (stage) => say(`Stage: ${stage}`),
      onProgress: ({ stage, done, total }) => say(`${stage}: ${done}/${total}`),
      onCodeRequest: askForCode,
    })
    if (outcome.status !== 'completed') {
      say(`The run did not finish: ${outcome.reason}`)
      return 1
    }
    const text = `${JSON.stringify(outcome.result, null, 2)}\n`
    if (!flags.out) output.write(text)
    else {
      try {
        await writeFile(flags.out, text, { mode: 0o600 })
      } catch {
        // The records are already here: losing them would mean another login.
        say(`Cannot write ${flags.out}. Is that folder writable by this user? The result is on stdout instead.`)
        output.write(text)
        return 2
      }
    }
    return outcome.result.errors.length ? 1 : 0
  } catch (error) {
    say(error instanceof TypeError ? error.message : 'The run failed.')
    return 2
  } finally {
    lines.close()
    await rm(image, { force: true })
  }
}

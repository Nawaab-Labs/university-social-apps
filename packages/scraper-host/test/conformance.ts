/**
 * What every compatible scraper must do. Run it against a folder with a
 * scraper that answers from invented data: it must ask for one security code.
 */
import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { encodeMessage, LineDecoder, loadManifest, parseScraperMessage, runScraper, validateResult } from '../src/index.js'
import type { RunOptions, ScraperMessage } from '../src/index.js'

export interface Subject {
  manifestDir: string
  /** Invented values. They must not appear in anything the scraper writes. */
  credentials: Record<string, string>
}

export const executables: Record<string, string> = {
  node: process.execPath,
  ...(process.platform === 'win32' ? { python3: 'python' } : {}),
}

export function describeConformance(name: string, subject: Subject): void {
  const options = (extra: Partial<RunOptions> = {}): RunOptions => ({
    ...subject,
    executables,
    graceMs: 2000,
    onCodeRequest: async () => 'AB12C',
    ...extra,
  })

  /** Talk to the scraper directly, without the host runner's forgiveness. */
  async function converse(react: (message: ScraperMessage, write: (line: string) => void, end: () => void) => void) {
    const manifest = await loadManifest(subject.manifestDir)
    const [program = '', ...args] = manifest.command
    const child = spawn(executables[program] ?? program, args, { cwd: subject.manifestDir })
    const messages: ScraperMessage[] = []
    const decoder = new LineDecoder()
    let written = ''
    const write = (line: string) => child.stdin.write(line)
    child.stderr.on('data', (chunk: Buffer) => (written += chunk.toString()))
    child.stdout.on('data', (chunk: Buffer) => {
      written += chunk.toString()
      decoder.push(chunk, (line) => {
        const message = parseScraperMessage(line)
        if (!message) return
        messages.push(message)
        react(message, write, () => child.stdin.end())
      })
    })
    write(encodeMessage({ type: 'start', protocol: 1, credentials: subject.credentials, stages: manifest.stages, headless: true }))
    const exitCode = await new Promise<number | null>((resolve) => child.once('close', resolve))
    return { messages, written, exitCode }
  }

  describe(`scraper contract: ${name}`, () => {
    it('has a valid manifest', async () => {
      await expect(loadManifest(subject.manifestDir)).resolves.toMatchObject({ protocol: 1 })
    })

    it('asks for the code and returns data sets that match their schemas', async () => {
      const manifest = await loadManifest(subject.manifestDir)
      const stages: string[] = []
      let asked = 0
      const outcome = await runScraper(
        options({
          onStage: (stage) => stages.push(stage),
          onCodeRequest: async (request) => {
            asked++
            expect(request).toMatchObject({ mime: 'image/png', attempt: 1 })
            return 'AB12C'
          },
        }),
      )
      expect(outcome.status).toBe('completed')
      if (outcome.status !== 'completed') return
      expect(asked).toBe(1)
      expect(stages).toEqual(expect.arrayContaining(manifest.stages))
      expect(outcome.uploads).toEqual(manifest.uploads)
      expect(validateResult(outcome.result).errors).toEqual([])
    })

    it('reads only the stages it was asked for', async () => {
      const outcome = await runScraper(options({ stages: ['academics'] }))
      expect(outcome).toMatchObject({ status: 'completed', uploads: ['academics'] })
    })

    it('stops when cancelled while waiting for the code', async () => {
      const abort = new AbortController()
      let promptSignal: AbortSignal | undefined
      const outcome = await runScraper(
        options({
          signal: abort.signal,
          onCodeRequest: (_request, signal) => {
            promptSignal = signal
            setImmediate(() => abort.abort())
            return new Promise(() => {})
          },
        }),
      )
      expect(outcome).toEqual({ status: 'failed', reason: 'cancelled' })
      expect(promptSignal?.aborted).toBe(true)
    })

    it('ignores a message type it does not know, and writes no credential anywhere', async () => {
      const run = await converse((message, write) => {
        if (message.type !== 'code_request') return
        write('{"type":"from_a_later_version"}\n')
        write(encodeMessage({ type: 'code', request_id: message.request_id, code: 'AB12C' }))
      })
      expect(run.messages.filter((message) => message.type === 'result')).toHaveLength(1)
      expect(run.messages.at(-1)?.type).toBe('result')
      for (const value of Object.values(subject.credentials)) expect(run.written).not.toContain(value)
    })

    it('exits on "cancel"', async () => {
      const run = await converse((message, write) => {
        if (message.type === 'code_request') write(encodeMessage({ type: 'cancel' }))
      })
      expect(run.messages.some((message) => message.type === 'result')).toBe(false)
    })

    it('exits when the host goes away', async () => {
      const run = await converse((message, _write, end) => {
        if (message.type === 'code_request') end()
      })
      expect(run.messages.some((message) => message.type === 'result')).toBe(false)
    })
  })
}

import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ProcessTree } from '@university-social/scraper-host'
import type { Env } from './credentials.js'
import type { StageSignal } from './types.js'

export interface StageHandle {
  /** The exit code, or null when the process was killed. */
  done: Promise<number | null>
  /** Ends the stage and the browser it started. */
  kill(): Promise<void>
}

export type SpawnStage = (env: Env, onSignal: (signal: StageSignal) => void) => StageHandle

export const spawnStage: SpawnStage = (env, onSignal) => {
  // A group of its own: a signal to the worker does not reach a stage mid-write.
  const child = fork(fileURLToPath(new URL('./stageChild.js', import.meta.url)), [], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    detached: process.platform !== 'win32',
  })
  const tree = child.pid === undefined ? null : new ProcessTree(child.pid)
  const done = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      tree?.sweep()
      resolve(code)
    })
    child.once('error', () => resolve(1))
  })
  child.on('message', (message: { signal?: StageSignal }) => {
    if (message.signal) onSignal(message.signal)
    // The browser is in a group of its own; note it while its parent is alive.
    void tree?.remember()
  })
  child.send({ env }, () => {})
  return {
    done,
    async kill() {
      await tree?.kill('SIGKILL')
    },
  }
}

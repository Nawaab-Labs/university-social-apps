import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** [pid, parent pid] of every process. Linux reads /proc, so a small container image needs no `ps`. */
async function processTable(): Promise<[number, number][]> {
  if (process.platform === 'linux') {
    const names = (await readdir('/proc')).filter((name) => /^\d+$/.test(name))
    const rows = await Promise.all(
      names.map(async (name): Promise<[number, number] | null> => {
        const stat = await readFile(`/proc/${name}/stat`, 'utf8').catch(() => null)
        // "pid (command) state ppid ...": the command can hold spaces and brackets.
        const ppid = stat?.slice(stat.lastIndexOf(')') + 2).split(' ')[1]
        return ppid ? [Number(name), Number(ppid)] : null
      }),
    )
    return rows.filter((row) => row !== null)
  }
  const { stdout } = await run('/bin/ps', ['-A', '-o', 'pid=,ppid='], { maxBuffer: 8 * 1024 * 1024 })
  return stdout.split('\n').flatMap((line): [number, number][] => {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    return pid && ppid !== undefined ? [[pid, ppid]] : []
  })
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name)
  } catch {
    // Already gone.
  }
}

/**
 * The scraper and everything it started. On macOS and Linux the scraper leads
 * its own process group; descendants are also listed, because a browser driver
 * starts Chrome in a group of its own. A descendant in another group can only
 * be found while its parents are alive, so call `remember` before asking the
 * scraper to stop.
 */
export class ProcessTree {
  private readonly seen = new Set<number>()

  constructor(private readonly root: number) {}

  async remember(): Promise<void> {
    if (process.platform === 'win32') return
    const table = await processTable().catch(() => [])
    const parents = [this.root, ...this.seen]
    for (let next = parents.pop(); next !== undefined; next = parents.pop()) {
      for (const [pid, ppid] of table) {
        if (ppid !== next || this.seen.has(pid)) continue
        this.seen.add(pid)
        parents.push(pid)
      }
    }
  }

  async kill(name: 'SIGTERM' | 'SIGKILL'): Promise<void> {
    if (process.platform === 'win32') {
      // Windows has no gentle signal for a console program; the "cancel" message was the polite request.
      const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
      await run(taskkill, ['/pid', String(this.root), '/T', '/F'], { windowsHide: true }).catch(() => {})
      return
    }
    await this.remember()
    signal(-this.root, name)
    for (const pid of this.seen) signal(pid, name)
  }

  /** After the scraper exited: end whatever it left behind. */
  sweep(): void {
    if (process.platform === 'win32') return
    signal(-this.root, 'SIGKILL')
    for (const pid of this.seen) signal(pid, 'SIGKILL')
  }
}

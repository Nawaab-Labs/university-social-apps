import { vi } from 'vitest'
import type { UpdaterLike } from '../src/main/updateController'

/** A stand-in for electron-updater that records what the app asked of it. */
export function fakeUpdater(version = '0.1.0-test.9') {
  const listeners: { progress: ((p: { percent: number }) => void)[]; error: ((e: Error) => void)[] } = { progress: [], error: [] }
  const updater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: true,
    allowPrerelease: false,
    logger: console as unknown as UpdaterLike['logger'],
    setFeedURL: vi.fn<UpdaterLike['setFeedURL']>(),
    checkForUpdates: vi.fn<UpdaterLike['checkForUpdates']>(async () => ({ isUpdateAvailable: true, updateInfo: { version } })),
    downloadUpdate: vi.fn<UpdaterLike['downloadUpdate']>(async () => ['/cache/update.zip']),
    quitAndInstall: vi.fn<UpdaterLike['quitAndInstall']>(),
    on: ((event: 'download-progress' | 'error', listener: never) => {
      if (event === 'download-progress') listeners.progress.push(listener)
      else listeners.error.push(listener)
    }) as UpdaterLike['on'],
  }
  return { updater: updater as UpdaterLike & typeof updater, progress: (percent: number) => listeners.progress.forEach((l) => l({ percent })), error: (e: Error) => listeners.error.forEach((l) => l(e)) }
}

/** GitHub's release list, as the app reads it. */
export function releaseList(...tags: { tag: string; prerelease?: boolean; draft?: boolean; body?: string | null }[]) {
  return tags.map((t) => ({ tag_name: t.tag, prerelease: t.prerelease ?? true, draft: t.draft ?? false, body: t.body === undefined ? "## What is new\n\n- Something new.\n" : t.body }))
}

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

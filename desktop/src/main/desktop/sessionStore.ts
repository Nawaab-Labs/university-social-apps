import { readEncryptedFile, removeFile, SecureStorageDecryptError, writeEncryptedFile, type Cipher } from '../secureStorage'

/**
 * The desktop session token the server gave us (DS-04), and the college email
 * it was issued for, kept encrypted like the portal details and the results.
 * The token is push-only and expires on its own (30 days idle, 90 at most).
 * The window is never given the token, only who is signed in.
 */

const FORMAT_VERSION = 1

export interface StoredSession {
  token: string
  /** ISO time the server says the session ends. */
  expiresAt: string
  /** Shown as "signed in as"; from the Google sign-in, not trusted for anything else. */
  email: string
}

export interface SignedInUser {
  email: string
  expiresAt: string
}

interface SessionFile extends StoredSession {
  v: number
}

export class SessionStore {
  constructor(
    private readonly cipher: Cipher,
    private readonly filePath: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async save(session: StoredSession): Promise<void> {
    const file: SessionFile = { v: FORMAT_VERSION, token: session.token, expiresAt: session.expiresAt, email: session.email }
    await writeEncryptedFile(this.cipher, this.filePath, JSON.stringify(file))
  }

  /** The live session, or null: none saved, unreadable, or past its end (which also removes it). */
  async load(): Promise<StoredSession | null> {
    let text: string | null
    try {
      text = await readEncryptedFile(this.cipher, this.filePath)
    } catch (error) {
      // Written under another keychain or damaged: it cannot be used, so it is the same as signed out.
      if (error instanceof SecureStorageDecryptError) return null
      throw error
    }
    if (text === null) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return null
    }
    if (!isSessionFile(parsed)) return null
    if (new Date(parsed.expiresAt).getTime() <= this.now().getTime()) {
      await this.clear()
      return null
    }
    return { token: parsed.token, expiresAt: parsed.expiresAt, email: parsed.email }
  }

  /** Who is signed in, without the token. */
  async user(): Promise<SignedInUser | null> {
    const session = await this.load()
    return session ? { email: session.email, expiresAt: session.expiresAt } : null
  }

  clear(): Promise<void> {
    return removeFile(this.filePath)
  }
}

function isSessionFile(value: unknown): value is SessionFile {
  if (typeof value !== 'object' || value === null) return false
  const file = value as Partial<SessionFile>
  return (
    file.v === FORMAT_VERSION &&
    typeof file.token === 'string' &&
    file.token.length > 0 &&
    typeof file.email === 'string' &&
    typeof file.expiresAt === 'string' &&
    !Number.isNaN(new Date(file.expiresAt).getTime())
  )
}

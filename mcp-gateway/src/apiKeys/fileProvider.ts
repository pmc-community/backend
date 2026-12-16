import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type { ApiKeyRecord, ManageableApiKeyProvider, StoredApiKey } from './types'

const RecordSchema = z.object({
  clientId: z.string().min(1),
  createdAt: z.string(),
  expiresAt: z.iso.datetime().optional(),
})

const HASH = /^[0-9a-f]{64}$/

/**
 * One file per key: <dir>/<sha256>.json
 * Nothing is cached, so adding or removing a file applies to the next request.
 */
export class FileApiKeyProvider implements ManageableApiKeyProvider {
  readonly name = 'file'
  private readonly dir: string

  constructor(dir: string) {
    this.dir = resolve(dir)
  }

  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const count = (await this.list()).length // also surfaces bad files and permissions at boot
    console.log(`api keys: ${count} in ${this.dir}`)
  }

  async findByHash(sha256: string): Promise<ApiKeyRecord | undefined> {
    if (!HASH.test(sha256)) return undefined // never build a path from anything else
    let raw: string
    try {
      raw = await readFile(this.path(sha256), 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw err
    }
    return RecordSchema.parse(JSON.parse(raw))
  }

  async add({ sha256, ...record }: StoredApiKey) {
    if (!HASH.test(sha256)) throw new Error('sha256 must be 64 lowercase hex characters')
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    // 'wx' fails if the key already exists, so it cannot be silently reassigned
    await writeFile(this.path(sha256), JSON.stringify(RecordSchema.parse(record), null, 2), {
      flag: 'wx',
      mode: 0o600,
    })
  }

  async list(): Promise<StoredApiKey[]> {
    const keys: StoredApiKey[] = []
    for (const file of await readdir(this.dir)) {
      const sha256 = file.replace(/\.json$/, '')
      if (!file.endsWith('.json') || !HASH.test(sha256)) continue
      try {
        const record = await this.findByHash(sha256)
        if (record) keys.push({ sha256, ...record })
      } catch (err) {
        console.warn(`api keys: ignoring unreadable ${file}: ${(err as Error).message}`)
      }
    }
    return keys
  }

  async remove(sha256: string) {
    if (!HASH.test(sha256)) throw new Error('invalid sha256')
    await rm(this.path(sha256), { force: true })
  }

  private path(sha256: string) {
    return join(this.dir, `${sha256}.json`)
  }
}
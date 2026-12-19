import { constants } from 'node:fs'
import { open, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ResourcePage, ResourceProvider } from '../../types/types'
import {
  MAX_BYTES, PAGE_SIZE, invalid, mimeFromName, notFound, readLimited, toContents, tooLarge,
} from '../../helpers/utilities'

const MAX_ENTRIES = parseInt(process.env.MAX_ENTRIES ?? '5000', 10)

/** Read-only access to files under allow-listed root directories. Dotfiles are never exposed. */
export class FileProvider implements ResourceProvider {
  readonly name = 'file'
  readonly schemes = ['file']
  readonly templates = [
    {
      uriTemplate: 'file:///{+path}',
      name: 'Local file',
      description: 'A file inside one of the server’s allowed directories',
    },
  ]

  constructor(private readonly roots: string[]) {}

  async list(cursor?: string): Promise<ResourcePage> {
    const offset = Number(cursor ?? 0)
    if (!Number.isInteger(offset) || offset < 0) throw invalid('Invalid cursor')

    const files: { file: string; label: string }[] = []
    for (const configured of this.roots) {
      const root = await realpath(configured)
      const queue = [root]
      while (queue.length && files.length < MAX_ENTRIES) {
        const dir = queue.shift()!
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
          const file = path.join(dir, entry.name)
          // Symlinks are neither file nor directory here, so they are not listed.
          if (entry.isDirectory()) queue.push(file)
          else if (entry.isFile() && files.length < MAX_ENTRIES) {
            files.push({ file, label: path.relative(root, file) })
          }
        }
      }
    }

    const end = offset + PAGE_SIZE
    return {
      resources: files.slice(offset, end).map(({ file, label }) => ({
        uri: pathToFileURL(file).href,
        name: label,
        mimeType: mimeFromName(file),
      })),
      nextCursor: end < files.length ? String(end) : undefined,
    }
  }

  async read(uri: string) {
    const file = await this.resolve(uri)
    // O_NOFOLLOW guards against a symlink swap; O_NONBLOCK against hanging on a FIFO.
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    const handle = await open(file, flags)
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) throw notFound(uri)
      if (stat.size > MAX_BYTES) throw tooLarge()
      const bytes = await readLimited(handle.createReadStream({ autoClose: false }))
      return toContents(uri, bytes, mimeFromName(file))
    } finally {
      await handle.close()
    }
  }

  /** Resolves symlinks first, then checks the real location against each root. */
  private async resolve(uri: string): Promise<string> {
    let requested: string
    try {
      requested = fileURLToPath(uri)
    } catch {
      throw invalid(`Invalid file URI: ${uri}`)
    }
    const real = await realpath(requested).catch(() => {
      throw notFound(uri)
    })
    for (const configured of this.roots) {
      const relative = path.relative(await realpath(configured), real)
      const inside = relative !== '' && !path.isAbsolute(relative)
      const hidden = relative.split(path.sep).some((part) => part.startsWith('.'))
      if (inside && !hidden) return real
    }
    // Same error as a missing file, so callers cannot probe the filesystem.
    throw notFound(uri)
  }
}
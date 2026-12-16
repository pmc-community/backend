import { McpError } from '@modelcontextprotocol/sdk/types.js'
import type { ResourcePage, ResourceProvider } from '../types/types'
import { invalid } from '../helpers/utilities'

/** Routes URIs to providers and chains their pagination into one cursor. */
export class ResourceRegistry {
  constructor(private readonly providers: ResourceProvider[]) {}

  templates() {
    return this.providers.flatMap((p) => p.templates)
  }

  async list(cursor?: string): Promise<ResourcePage> {
    let { index, inner } = decodeCursor(cursor)

    for (; index < this.providers.length; index++, inner = undefined) {
      const provider = this.providers[index]!
      try {
        const page = await provider.list(inner)
        const next = page.nextCursor
          ? encodeCursor(index, page.nextCursor)
          : index + 1 < this.providers.length
            ? encodeCursor(index + 1)
            : undefined
        if (page.resources.length || next) {
          return { resources: page.resources, nextCursor: next }
        }
      } catch (error) {
        // One broken backend must not hide the others.
        console.error(`[resources] ${provider.name} list failed`, error)
      }
    }
    return { resources: [] }
  }

  async read(uri: string) {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1]?.toLowerCase()
    const provider = this.providers.find((p) => scheme && p.schemes.includes(scheme))
    if (!provider) throw invalid(`Unsupported resource URI: ${uri}`)
    try {
      return await provider.read(uri)
    } catch (error) {
      if (error instanceof McpError) throw error
      // Keep paths, bucket details and credentials out of client-facing errors.
      console.error(`[resources] ${provider.name} read failed`, error)
      throw new McpError(-32603, `Failed to read resource: ${uri}`)
    }
  }
}

const encodeCursor = (index: number, inner?: string) =>
  Buffer.from(JSON.stringify({ index, inner })).toString('base64url')

function decodeCursor(cursor?: string): { index: number; inner?: string } {
  if (!cursor) return { index: 0 }
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString())
    if (Number.isInteger(value.index) && value.index >= 0) return value
  } catch {
    // handled below
  }
  throw invalid('Invalid cursor')
}
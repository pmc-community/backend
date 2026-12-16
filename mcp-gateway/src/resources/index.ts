
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

import { FileProvider } from './providers/file'
import { GoogleDriveProvider } from './providers/gdrive'
import { HttpProvider } from './providers/http'
import { S3Provider } from './providers/s3'
import { ResourceRegistry } from './registry'

import type { ResourceProvider } from '../types/types'

const csv = (value?: string): string[] =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

/**
 * Every backend is opt-in.
 * Nothing is exposed unless it is configured.
 */
export function createResourceRegistry(
  env = process.env,
): ResourceRegistry {
  const providers: ResourceProvider[] = []

  // Local filesystem
  const roots = csv(env.FILE_ROOTS)

  if (roots.length) {
    providers.push(new FileProvider(roots))
  }

  // Amazon S3
  const locations = csv(env.S3_BUCKETS).map((entry) => {
    const [bucket, ...rest] = entry.split('/')

    if (!bucket) {
      throw new Error(`Invalid S3 location: ${entry}`)
    }

    return {
      bucket,
      prefix: rest.join('/'),
    }
  })

  if (locations.length) {
    providers.push(new S3Provider(locations))
  }

  // Google Drive
  if (env.GDRIVE_ENABLED === 'true') {
    providers.push(
      new GoogleDriveProvider(csv(env.GDRIVE_FOLDER_IDS)),
    )
  }

  // Public HTTP resources
  if (env.HTTP_ENABLED === 'true') {
    providers.push(
      new HttpProvider({
        allowedHosts: csv(env.HTTP_ALLOWED_HOSTS).map((host) =>
          host.toLowerCase(),
        ),
        pinned: csv(env.HTTP_RESOURCES),
      }),
    )
  }

  return new ResourceRegistry(providers)
}

let shared: ResourceRegistry | undefined

/**
 * One resource registry per process.
 * Provider clients and token caches survive across requests.
 */
export const getResourceRegistry = (): ResourceRegistry =>
  (shared ??= createResourceRegistry())

/**
 * Register native MCP resource handlers.
 *
 * The resources capability must be declared before calling this function.
 */
export function registerResources(
  server: McpServer,
  registry: ResourceRegistry,
): void {
  // resources/list
  server.server.setRequestHandler(
    ListResourcesRequestSchema,
    async (req) => {
      const page = await registry.list(req.params?.cursor)
      return {
        resources: page.resources,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      }
    },
  )

  // resources/templates/list
  server.server.setRequestHandler(
    ListResourceTemplatesRequestSchema,
    async () => ({
      resourceTemplates: registry.templates(),
    }),
  )

  // resources/read
  server.server.setRequestHandler(
    ReadResourceRequestSchema,
    async (req) => ({
      contents: await registry.read(req.params.uri),
    }),
  )
}

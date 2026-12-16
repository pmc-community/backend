
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'

import {
  CallToolRequestSchema,
  type CallToolResult,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'

import type { ToolRegistry } from '../registry'
import type { ResourceRegistry } from '../resources/registry'

import {
  buildCatalog,
  namespaces,
  searchCatalog,
} from './catalog'

import { runInSandbox } from './sandbox'

const configuredMax = Number.parseInt(
  process.env.MAX_OUTPUT_CHARS ?? '24000',
  10,
)

const MAX_OUTPUT_CHARS =
  Number.isSafeInteger(configuredMax) && configuredMax > 0
    ? configuredMax
    : 24000

const RESOURCE_READER = 'readResource'

type RegisteredResource = Awaited<
  ReturnType<ResourceRegistry['list']>
>['resources'][number]

/**
 * The whole MCP tool surface remains constant.
 *
 * Resources are discovered through search and read through execute.
 */
function toolDefinitions(spaces: string[]): Tool[] {
  const hint = spaces.length
    ? ` Namespaces: ${spaces.join(', ')}.`
    : ''

  return [
    {
      name: 'search',
      description:
        'Search upstream API tools and gateway-owned documentation resources. ' +
        'Returns TypeScript signatures for tools and resource identifiers for documents. ' +
        'Use "execute" to invoke tools or read documents.' +
        hint,

      inputSchema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Search for an API operation or documentation.',
          },
          detail: {
            type: 'boolean',
            description: 'Include full documentation details.',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
          },
        },
        required: ['query'],
      },

      annotations: {
        readOnlyHint: true,
      },
    },

    {
      name: 'execute',

      description:
        'Run JavaScript (body of an async function) that calls tools found with "search". ' +
        'Example: `return await codemode.<name>({ key: "value" })`. ' +
        'A call needs parentheses. Chain, filter and aggregate results in code. ' +
        'Use `await codemode.readResource({ uri: "..." })` to retrieve a registered ' +
        'documentation resource found with "search". ' +
        'No unrestricted network, filesystem or imports.',

      inputSchema: {
        type: 'object',
        properties: {
          code: {
            type: 'string',
          },
        },
        required: ['code'],
      },

      annotations: {
        destructiveHint: true,
        openWorldHint: true,
      },
    },
  ]
}

/**
 * Register Code Mode.
 *
 * ToolRegistry:
 *   Executes upstream API tools.
 *
 * ResourceRegistry:
 *   Discovers and reads gateway-owned documentation.
 */
export function registerCodeMode(
  server: Server,
  registry: ToolRegistry,
  resources: ResourceRegistry,
): void {
  server.setRequestHandler(
    ListToolsRequestSchema,
    async () => ({
      tools: toolDefinitions(
        namespaces(registry.list().map((t) => t.name)),
      ),
    }),
  )

  server.setRequestHandler(
    CallToolRequestSchema,
    async (req): Promise<CallToolResult> => {
      const {
        name,
        arguments: args = {},
      } = req.params

      if (name === 'search') {
        if (typeof args.query !== 'string') {
          return failure('"query" must be a string')
        }

        const limit =
          typeof args.limit === 'number'
            ? Math.min(20, Math.max(1, args.limit))
            : undefined

        const detail = args.detail === true
        const query = args.query

        const catalog = buildCatalog(registry.list())

        const toolResults = searchCatalog(
          catalog,
          query,
          { limit, detail },
        )

        const resourceResults = await searchResources(
          resources,
          query,
          { limit, detail },
        )

        return text(
          [
            '=== API TOOLS ===',
            toolResults,
            '',
            '=== DOCUMENTATION RESOURCES ===',
            resourceResults,
          ].join('\n'),
        )
      }

      if (name === 'execute') {
        if (typeof args.code !== 'string') {
          return failure('"code" must be a string')
        }

        return execute(
          registry,
          resources,
          args.code,
        )
      }

      throw new McpError(
        ErrorCode.InvalidParams,
        `Unknown tool: ${name}`,
      )
    },
  )
}

/**
 * Read all registered resource metadata.
 *
 * Follows ResourceRegistry pagination rather than assuming
 * that all resources fit into the first page.
 */
async function listAllResources(
  resources: ResourceRegistry,
): Promise<RegisteredResource[]> {
  const result: RegisteredResource[] = []
  const seenCursors = new Set<string>()

  let cursor: string | undefined

  // Protect against broken pagination implementations.
  const MAX_PAGES = 100

  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber++) {
    const page = await resources.list(cursor)

    result.push(...page.resources)

    const nextCursor = page.nextCursor

    if (!nextCursor) {
      break
    }

    if (seenCursors.has(nextCursor)) {
      throw new Error(
        'Resource pagination returned a repeated cursor',
      )
    }

    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  return result
}

/**
 * Search gateway-owned resources by name, URI and description.
 *
 * Resource content is deliberately NOT loaded during search.
 */
async function searchResources(
  resources: ResourceRegistry,
  query: string,
  options: {
    limit?: number
    detail?: boolean
  } = {},
): Promise<string> {
  const all = await listAllResources(resources)

  const normalizedQuery = query.toLowerCase().trim()

  if (!normalizedQuery) {
    return 'No search query provided.'
  }

  const terms = normalizedQuery
    .split(/\s+/)
    .filter(Boolean)

  const matches = all
    .map((resource) => {
      const searchable = [
        resource.name,
        resource.uri,
        resource.description ?? '',
        resource.mimeType ?? '',
      ]
        .join(' ')
        .toLowerCase()

      const score = terms.reduce(
        (total, term) =>
          total + (searchable.includes(term) ? 1 : 0),
        0,
      )

      return {
        resource,
        score,
      }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)

  const limit = options.limit ?? 10

  const selected = matches.slice(0, limit)

  if (!selected.length) {
    return `No documentation resources matched "${query}".`
  }

  return selected
    .map(({ resource }, index) => {
      const lines = [
        `${index + 1}. ${resource.name}`,
        `   Type: resource`,
        `   URI: ${resource.uri}`,
        `   MIME type: ${resource.mimeType ?? 'unknown'}`,
      ]

      if (options.detail && resource.description) {
        lines.push(
          `   Description: ${resource.description}`,
        )
      }

      lines.push(
        `   Read using: await codemode.${RESOURCE_READER}({ uri: ${JSON.stringify(resource.uri)} })`,
      )

      return lines.join('\n')
    })
    .join('\n\n')
}

/**
 * Execute JavaScript inside the existing sandbox.
 *
 * The sandbox only receives controlled host callbacks.
 * It never receives direct filesystem access.
 */
async function execute(
  registry: ToolRegistry,
  resources: ResourceRegistry,
  code: string,
): Promise<CallToolResult> {
  const byAlias = new Map(
    buildCatalog(registry.list()).map(
      (tool) => [tool.alias, tool.name],
    ),
  )

  // Reserve the resource-reading alias.
  if (byAlias.has(RESOURCE_READER)) {
    return failure(
      `Tool alias "${RESOURCE_READER}" is reserved for resource reading.`,
    )
  }

  const sent: string[] = []

  const run = await runInSandbox(
    code,
    async (alias, input) => {

      // Resource-reading host function.
      if (alias === RESOURCE_READER) {
        if (
          typeof input !== 'object' ||
          input === null ||
          Array.isArray(input)
        ) {
          throw new Error(
            'codemode.readResource expects an object argument.',
          )
        }

        const uri = (input as Record<string, unknown>).uri

        if (typeof uri !== 'string' || !uri.trim()) {
          throw new Error(
            'codemode.readResource requires a valid URI.',
          )
        }

        // Only allow resources registered in the ResourceRegistry.
        const registered = await listAllResources(resources)

        const exists = registered.some(
          (resource) => resource.uri === uri,
        )

        if (!exists) {
          throw new Error(
            `Unknown resource URI: ${uri}. Use search to discover resources.`,
          )
        }

        const contents = await resources.read(uri)

        return {
          uri,
          contents,
        }
      }

      // Normal upstream tool execution.
      const toolName = byAlias.get(alias)

      if (!toolName) {
        throw new Error(
          `Unknown tool codemode.${alias}. Use "search" to find tools.`,
        )
      }

      if (
        typeof input !== 'object' ||
        input === null ||
        Array.isArray(input)
      ) {
        throw new Error(
          `codemode.${alias} expects an object argument`,
        )
      }

      sent.push(alias)

      const result = await registry.call(
        toolName,
        input as Record<string, unknown>,
      )

      if (!result) {
        throw new Error(`Unknown tool: ${toolName}`)
      }

      return unwrap(result as CallToolResult)
    },
  )

  const logs = run.logs.length
    ? `\n--- logs ---\n${run.logs.join('\n')}`
    : ''

  if (run.error !== undefined) {
    const done = sent.length
      ? `\nCalls already sent (may have taken effect): ${sent.join(', ')}`
      : ''

    return failure(
      truncate(`${run.error}${done}${logs}`),
    )
  }

  if (
    !sent.length &&
    run.result === null &&
    !logs
  ) {
    return failure(
      'No tool or resource was called and nothing was returned. ' +
      'Use return await codemode.<name>({ ... }) or ' +
      'return await codemode.readResource({ uri: "..." }).',
    )
  }

  const body =
    typeof run.result === 'string'
      ? run.result
      : JSON.stringify(run.result)

  return text(
    truncate(`${body ?? 'null'}${logs}`),
  )
}

/**
 * MCP result -> plain value.
 *
 * Scripts can chain calls without parsing MCP envelopes.
 */
function unwrap(result: CallToolResult): unknown {
  const content = result.content ?? []

  const joined = content.every(
    (item) => item.type === 'text',
  )
    ? content
        .map((item) =>
          item.type === 'text' ? item.text : '',
        )
        .join('\n')
    : undefined

  if (result.isError) {
    throw new Error(
      joined || JSON.stringify(content),
    )
  }

  if (result.structuredContent !== undefined) {
    return result.structuredContent
  }

  if (joined === undefined) {
    return content
  }

  if (/^\s*[[{]/.test(joined)) {
    try {
      return JSON.parse(joined)
    } catch {
      // Not JSON. Return the original text.
    }
  }

  return joined
}

/**
 * Limit model-visible output.
 */
function truncate(value: string): string {
  if (value.length <= MAX_OUTPUT_CHARS) {
    return value
  }

  const omitted = value.length - MAX_OUTPUT_CHARS

  return (
    `${value.slice(0, MAX_OUTPUT_CHARS)}\n` +
    `[truncated ${omitted} chars: filter, map or slice in your code]`
  )
}

const text = (value: string): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: value,
    },
  ],
})

const failure = (message: string): CallToolResult => ({
  ...text(`Error: ${message}`),
  isError: true,
})

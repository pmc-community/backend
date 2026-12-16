
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

import { z } from 'zod'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const PROMPTS_FILE = resolve(
  process.cwd(),
  'data/prompts/prompts.json',
)

const POLL_INTERVAL = Math.max(
  1000,
  Number.parseInt(process.env.PROMPTS_POLL_INTERVAL ?? '60000', 10) || 60000,
)

// -----------------------------------------------------------------------------
// JSON definitions
// -----------------------------------------------------------------------------

const argumentSchema = z.object({
  type: z.literal('string').default('string'),
  description: z.string().optional(),
  required: z.boolean().default(true),
})

const messageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().min(1),
})

const promptSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  description: z.string().min(1),
  arguments: z.record(z.string(), argumentSchema).optional(),
  messages: z.array(messageSchema).min(1),
})

const promptsSchema = z.array(promptSchema)

type PromptDefinition = z.infer<typeof promptSchema>

// -----------------------------------------------------------------------------
// State
// -----------------------------------------------------------------------------

const prompts = new Map<string, PromptDefinition>()

let pollTimer: ReturnType<typeof setInterval> | undefined
let refreshInProgress = false

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function renderMessage(
  template: string,
  args: Record<string, unknown>,
): string {
  return template.replace(
    /\{\{(\w+)\}\}/g,
    (match, name: string) => {
      const value = args[name]

      return value === undefined || value === null
        ? match
        : String(value)
    },
  )
}

function buildPromptMessages(
  definition: PromptDefinition,
  args: Record<string, unknown>,
) {
  return definition.messages.map(message => ({
    role: message.role,
    content: {
      type: 'text' as const,
      text: renderMessage(message.text, args),
    },
  }))
}

// -----------------------------------------------------------------------------
// File loading
// -----------------------------------------------------------------------------

async function loadPrompts(): Promise<PromptDefinition[]> {
  const content = await readFile(PROMPTS_FILE, 'utf8')
  const json: unknown = JSON.parse(content)

  const definitions = promptsSchema.parse(json)

  const names = definitions.map(prompt => prompt.name)

  if (new Set(names).size !== names.length) {
    throw new Error('Duplicate prompt names found in prompts.json')
  }

  return definitions
}

// -----------------------------------------------------------------------------
// Refresh
// -----------------------------------------------------------------------------

async function refreshPrompts(): Promise<void> {
  if (refreshInProgress) return

  refreshInProgress = true

  try {
    const definitions = await loadPrompts()

    // Build the new collection before replacing the current one.
    const updated = new Map<string, PromptDefinition>()

    for (const definition of definitions) {
      updated.set(definition.name, definition)
    }

    prompts.clear()

    for (const [name, definition] of updated) {
      prompts.set(name, definition)
    }

    //console.info(`[prompts] Refreshed ${prompts.size} prompts`)
  } catch (error) {
        console.error('[prompts] Refresh failed:', error)
  } finally {
    refreshInProgress = false
  }
}

// -----------------------------------------------------------------------------
// Public API
// -----------------------------------------------------------------------------

export async function registerPrompts(
  server: McpServer,
): Promise<() => void> {

  // Initial load before transport connection.
  await refreshPrompts()

  // Register one dynamic list handler.
  server.server.setRequestHandler(
    z.object({
      method: z.literal('prompts/list'),
      params: z.object({}).passthrough().optional(),
    }),
    async () => ({
      prompts: Array.from(prompts.values()).map(definition => ({
        name: definition.name,
        description: definition.description,
        ...(definition.arguments
          ? {
              arguments: Object.entries(definition.arguments).map(
                ([name, argument]) => ({
                  name,
                  description: argument.description,
                  required: argument.required,
                }),
              ),
            }
          : {}),
      })),
    }),
  )

  // Register one dynamic get handler.
  server.server.setRequestHandler(
    z.object({
      method: z.literal('prompts/get'),
      params: z.object({
        name: z.string(),
        arguments: z.record(z.string(), z.unknown()).optional(),
      }),
    }),
    async request => {
      const { name, arguments: args = {} } = request.params

      const definition = prompts.get(name)

      if (!definition) {
        throw new Error(`Unknown prompt: ${name}`)
      }

      // Validate supplied arguments.
      const argumentDefinitions = definition.arguments ?? {}

      for (const [argName, argument] of Object.entries(argumentDefinitions)) {
        const value = args[argName]

        if (argument.required && value === undefined) {
          throw new Error(`Missing required argument: ${argName}`)
        }

        if (value !== undefined && typeof value !== 'string') {
          throw new Error(`Invalid argument: ${argName}`)
        }
      }

      // Reject unexpected arguments.
      for (const argName of Object.keys(args)) {
        if (!(argName in argumentDefinitions)) {
          throw new Error(`Unknown argument: ${argName}`)
        }
      }

      return {
        description: definition.description,
        messages: buildPromptMessages(definition, args),
      }
    },
  )

  // Start polling after handlers are registered.
  pollTimer = setInterval(() => {
    void refreshPrompts()
  }, POLL_INTERVAL)

  pollTimer.unref()

  console.info(
    `[prompts] Dynamic prompt loading enabled (${POLL_INTERVAL / 1000}s)`,
  )

  // Cleanup.
  return () => {
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }

    prompts.clear()

    console.info('[prompts] Polling stopped')
  }
}

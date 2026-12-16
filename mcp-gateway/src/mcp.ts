import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ToolRegistry } from './registry'
import { registerCodeMode } from './codemode/index.js'
import { registerPrompts } from './prompts.js'
import { getResourceRegistry, registerResources } from './resources/index.js'

/** Builds an MCP server bound to the live registry (one per request: stateless transport). */
export async function createMcpServer(
  registry: ToolRegistry,
  resources = getResourceRegistry(),
) {
  const server = new McpServer(
    { name: process.env.SERVER_NAME ?? 'mcp-gateway', version: '1.0.0' },
    {
      capabilities: {
        prompts: { listChanged: true },
        tools: {},
        resources: {},
      },
    },
  )
  const stopPrompts = await registerPrompts(server)
  registerResources(server, resources)

  // McpServer turns listChanged on for declared capabilities. Switch it off after
  // construction: a stateless transport cannot push notifications.
  server.server.registerCapabilities({
    tools: { listChanged: false },
    resources: { listChanged: false },
  })

  // Code mode: clients only see `search` and `execute`. Upstream schemas stay
  // on the server until the model asks for them.
  registerCodeMode(
    server.server,
    registry,
    resources,
  )

  return {
    server,
    stopPrompts,
  }
}
// Local "LLM in the loop" test: Claude is given the gateway's tools and decides when to call them.
// This script is the MCP client; it reaches the gateway at MCP_URL (base URL, /mcp is appended).
//
//   npm i -D @anthropic-ai/sdk
//
//   node --env-file=.env --env-file=.env.test test/llm-client.mjs "get customer 42 from billing"
//
// .env.test (untracked):
//   MCP_URL=http://localhost:4000
//   MCP_API_KEY=mcpk_...          <- the REAL key (the gateway's .env holds only its hash)
//   ANTHROPIC_API_KEY=sk-ant-...
//
// Optional env: MODEL (default claude-sonnet-5-5)
import Anthropic from '@anthropic-ai/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.env.MCP_URL ?? 'http://localhost:4000').replace(/\/+$/, '')
const url = base.endsWith('/mcp') ? base : `${base}/mcp`
const model = process.env.MODEL ?? 'claude-sonnet-5-5'
const prompt = process.argv.slice(2).join(' ') || 'What tools do you have? Use one to show me it works.'

const apiKey = process.env.MCP_API_KEY?.trim()
if (!apiKey) {
  console.error('Missing MCP_API_KEY: set it to the real mcpk_... key (not the SHA-256 hash).')
  process.exit(1)
}

// 1. Connect to the gateway like any MCP client and fetch the tool list
const mcp = new Client({ name: 'llm-test-client', version: '1.0.0' })
await mcp.connect(
  new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { 'Authorization':`Bearer ${apiKey}` } },
  }),
)
const { tools } = await mcp.listTools()
console.log(`Connected to ${url}. ${tools.length} tools: ${tools.map((t) => t.name).join(', ')}\n`)

// 2. Hand those tools to the model
const anthropic = new Anthropic()
const claudeTools = tools.map((t) => ({
  name: t.name,
  description: t.description ?? '',
  input_schema: t.inputSchema,
}))
const messages = [{ role: 'user', content: prompt }]

// 3. Loop: model answers or asks for a tool -> we call the gateway -> feed the result back
for (let turn = 0; turn < 10; turn++) {
  const res = await anthropic.messages.create({ model, max_tokens: 1024, tools: claudeTools, messages, cache_control: { type: 'ephemeral' } })
  messages.push({ role: 'assistant', content: res.content })
  for (const b of res.content) if (b.type === 'text') console.log(`Claude: ${b.text}`)
  if (res.stop_reason !== 'tool_use') break

  const results = []
  for (const b of res.content.filter((b) => b.type === 'tool_use')) {
    console.log(`\n-> tool call: ${b.name} ${JSON.stringify(b.input)}`)
    const r = await mcp.callTool({ name: b.name, arguments: b.input })
    const text = r.content.map((c) => (c.type === 'text' ? c.text : JSON.stringify(c))).join('\n')
    console.log(`<- ${text.slice(0, 500)}\n`)
    results.push({ type: 'tool_result', tool_use_id: b.id, content: text, is_error: !!r.isError })
  }
  messages.push({ role: 'user', content: results })
}
await mcp.close()
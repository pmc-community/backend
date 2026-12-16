// Local "LLM in the loop" test with OpenAI: the model is given the gateway's tools and decides when to call them.
// This script is the MCP client; it reaches the gateway at MCP_URL (base URL, /mcp is appended).
//
//   npm i -D openai
//
//   node --env-file=.env --env-file=.env.test test/llm-client-openai.mjs "get customer 42 from billing"
//
// .env.test (untracked):
//   MCP_URL=http://localhost:4000
//   MCP_API_KEY=mcpk_...          <- the REAL key (the gateway's .env holds only its hash)
//   OPENAI_API_KEY=sk-...
//
// Optional env: MODEL (default gpt-6-astra, the model used in OpenAI's current docs examples;
// set MODEL to any model your account can use with tool calling)
import OpenAI from 'openai'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const base = (process.env.MCP_URL ?? 'http://localhost:4000').replace(/\/+$/, '')
const url = base.endsWith('/mcp') ? base : `${base}/mcp`
const model = process.env.MODEL ?? 'gpt-6-astra'
const prompt = process.argv.slice(2).join(' ') || 'What tools do you have? Use one to show me it works.'

const apiKey = process.env.MCP_API_KEY?.trim()
if (!apiKey) {
  console.error('Missing MCP_API_KEY: set it to the real mcpk_... key (not the SHA-256 hash).')
  process.exit(1)
}

// 1. Connect to the gateway like any MCP client and fetch the tool list
const mcp = new Client({ name: 'llm-test-client-openai', version: '1.0.0' })
await mcp.connect(
  new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { 'Authorization':`Bearer ${apiKey}` } },
  }),
)
const { tools } = await mcp.listTools()
console.log(`Connected to ${url}. ${tools.length} tools: ${tools.map((t) => t.name).join(', ')}\n`)

// 2. Hand those tools to the model as function tools (Responses API)
const openai = new OpenAI()
const fnTools = tools.map((t) => ({
  type: 'function',
  name: t.name,
  description: t.description ?? '',
  parameters: t.inputSchema,
}))

let response = await openai.responses.create({ model, tools: fnTools, input: prompt })

// 3. Loop: the model asks for a tool -> we call the gateway -> feed the result back
for (let turn = 0; turn < 10; turn++) {
  const calls = response.output.filter((item) => item.type === 'function_call')
  if (calls.length === 0) break

  const outputs = []
  for (const call of calls) {
    const args = JSON.parse(call.arguments || '{}')
    console.log(`-> tool call: ${call.name} ${JSON.stringify(args)}`)
    const r = await mcp.callTool({ name: call.name, arguments: args })
    const text = r.content.map((c) => (c.type === 'text' ? c.text : JSON.stringify(c))).join('\n')
    console.log(`<- ${text.slice(0, 500)}\n`)
    outputs.push({ type: 'function_call_output', call_id: call.call_id, output: r.isError ? `Error: ${text}` : text })
  }
  response = await openai.responses.create({ model, tools: fnTools, previous_response_id: response.id, input: outputs })
}

console.log(`GPT: ${response.output_text}`)
await mcp.close()
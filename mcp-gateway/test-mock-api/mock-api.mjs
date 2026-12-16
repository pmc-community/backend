// Mock upstream API for gateway tests. Requires the same X-Api-Key the gateway sends
// from servers[].headers (API_A_KEY / API_B_KEY in the gateway's .env).
//
//   MOCK_API_KEY=<value of API_A_KEY> node test/mock-api.mjs crm 4001
//   MOCK_API_KEY=<value of API_B_KEY> node test/mock-api.mjs billing 4002
//
// Without MOCK_API_KEY the key check is skipped (as in the original script).
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

const [name = 'crm', port = '4001'] = process.argv.slice(2)
const expectedKey = process.env.MOCK_API_KEY?.trim()

const tools = [
  {
    name: 'get_customer',
    description: 'Fetch a customer by id',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    endpoint: { method: 'GET', path: '/customers/{id}' },
  },
  {
    name: 'create_customer',
    description: 'Create a customer',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    endpoint: { method: 'POST', path: '/customers' },
  },
]

createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const requestId = req.headers['x-request-id'] ?? randomUUID()
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    // Never log the key itself, only whether it was accepted
    const authorized = !expectedKey || req.headers['x-api-key'] === expectedKey
    console.log(`[${name}] ${req.method} ${url.pathname}${url.search} ${body} auth=${authorized ? 'ok' : 'DENIED'}`)

    res.setHeader('content-type', 'application/json')
    res.setHeader('x-request-id', requestId) // Node adds the Date header automatically

    if (!authorized) {
      res.statusCode = 401
      return res.end(JSON.stringify({ error: 'invalid or missing X-Api-Key' }))
    }

    if (req.method === 'GET' && url.pathname === '/mcp/tools') return res.end(JSON.stringify({ tools }))

    let parsed = null
    if (body) {
      try {
        parsed = JSON.parse(body)
      } catch {
        res.statusCode = 400
        return res.end(JSON.stringify({ error: 'invalid JSON body' }))
      }
    }
    res.end(JSON.stringify({ handledBy: name, method: req.method, path: url.pathname, body: parsed }))
  })
}).listen(Number(port), () => console.log(`[${name}] mock API on :${port}${expectedKey ? ' (X-Api-Key required)' : ''}`))
import { serve } from '@hono/node-server'
import { StreamableHTTPTransport } from '@hono/mcp'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import type { Context } from 'hono'
import { inspect } from 'node:util'

import { createAuth, loadAuthConfig } from './auth'
import { loadConfig } from './config'
import { createMcpServer } from './mcp'
import { ToolRegistry } from './registry'
import { errHandler } from './helpers/errHandler'
import { registerHooks } from './hooks/hooks-def'

// ------- middlewares -------
import { requestId } from 'hono/request-id'
// import { logger } from 'hono/logger'

import { getServerIdentity, getClientIP } from './helpers/utilities'
import { logSuspiciousRequest, logConcurrentRequests } from './helpers/serverLog'

import { auditLogger } from './middleware/auditLogger'
import { suspiciousRequestDetector } from './middleware/suspiciousRequestDetector'
import { queryParameterLimiter } from './middleware/queryParameterLimiter'
import { timeoutLimiter } from './middleware/timeoutLimiter'
import { mcpRequestValidator } from './middleware/mcpRequestValidator'
import { concurrencyLimiter } from './middleware/concurrencyLimiter'
import { rateLimiter } from './middleware/rateLimiter'
import { duplicateHeaderProtection } from './middleware/duplicateHeaderProtection'
import { headerSizeLimiter } from './middleware/headerSizeLimiter'
import { contentTypeLimiter } from './middleware/contentTypeLimiter'
import { ipCustomLimiter } from './middleware/ipCustomLimiter' // blocks http requests
import { ipSocketGuard } from './middleware/ipSocketGuard' // blocks everything from denied IPs because MCP does not usually use http requests

import { httpApiKeyAuth, isApiKeyAuth } from './middleware/httpApiKeyAuth'
import { createApiKeyProvider } from './apiKeys/index'

import { httpOAuthAuth } from './middleware/httpOAuthAuth'
import { httpOAuthAuth as httpOAuthKeycloak } from './middleware/httpOauthKeycloak'

import { httpOAuthAuth as googleHttpAuth } from './middleware/httpOAuthGoogle'
// ------- end middlewares -------

inspect.defaultOptions.depth = null // unlimited depth (or a number, e.g. 6)
inspect.defaultOptions.breakLength = 120 // optional: fewer line breaks

const config = loadConfig()
//console.log(config)
const auth = createAuth(loadAuthConfig()) // throws at boot if AUTH_METHOD / its vars are wrong
//console.log(`client auth: ${auth.method}`)

const registry = new ToolRegistry(config.servers, Number(config.pollIntervalMs))
await registry.start()

const app = new Hono()

const serverIdentity = await getServerIdentity({ name: process.env.SERVER_NAME ?? 'mcp-gateway' })

const httpKeyProvider = isApiKeyAuth(config.auth?.method) ? createApiKeyProvider() : undefined
await httpKeyProvider?.init()

app.use(
  '*',
  requestId(),
  //logger(),
  auditLogger({
    serverIdentity,
    authMethod: config.auth?.method,
    logMcpArguments: true,
    resolveTool: (name) => registry.describe(name),
  }),

  ipCustomLimiter,

  cors({
    origin: '*',
    allowHeaders: ['content-type', 'authorization', 'mcp-session-id', 'mcp-protocol-version'],
    exposeHeaders: ['mcp-session-id', 'www-authenticate'],
  }),

  httpApiKeyAuth({ authMethod: config.auth?.method, provider: httpKeyProvider }),

  httpOAuthAuth({
    authMethod: config.auth?.method,
    issuer: config.auth?.auth0?.issuer,
    jwksUri: config.auth?.auth0?.jwksUri,
    audience: config.auth?.auth0?.audience,
  }),

  httpOAuthKeycloak({
    authMethod: config.auth?.method,
    issuer: config.auth?.keycloak?.issuer,
    jwksUri: config.auth?.keycloak?.jwksUri,
    audience: config.auth?.keycloak?.audience,
  }),

  googleHttpAuth({
    authMethod: config.auth?.method,
    skipPaths: config.auth?.skipPaths,
    issuer: config.auth?.google?.issuer,
    jwksUri: config.auth?.google?.jwksUri,
    clientId: config.auth?.google?.clientId,
    allowedDomains: config.auth?.google?.allowedDomains,
    allowedEmails: config.auth?.google?.allowedEmails,
  }),
  
  suspiciousRequestDetector({
    threshold: parseInt(process.env.SRD_THRESHOLD ?? '5', 10),
    block: process.env.SRD_BLOCK_SUSPICIOUS_REQUESTS === 'true',
    onDetect: (event) => logSuspiciousRequest(event),
  }),

  duplicateHeaderProtection(),
  headerSizeLimiter(),
  contentTypeLimiter(),
  queryParameterLimiter(),
  rateLimiter(parseInt(process.env.maxRqPerMin ?? '100', 10)),
  timeoutLimiter(parseInt(process.env.defaultTimeout ?? '30', 10)),
)

// 2) CORS first (so preflight and 401s carry CORS headers), then auth
app.use(
  '/mcp',
  cors({
    origin: '*',
    allowHeaders: ['content-type', 'authorization', 'mcp-session-id', 'mcp-protocol-version'],
    exposeHeaders: ['mcp-session-id', 'www-authenticate'],
  }),
  auth.middleware,
)

// 3) now c.get('client') is populated, so this finally keys on client:<id>
app.use(
  '*',
  concurrencyLimiter({
    maxConcurrent: parseInt(process.env.CO_MAX_ALLOWED ?? '10', 10),

    key: (c) => {
      const client = c.get('client')

      // Authenticated API client
      if (client?.id) {
        return `client:${client.id}`
      }

      // Unauthenticated request
      return `ip:${getClientIP(c)}`
    },

    onReject: (event) => logConcurrentRequests(event),
  }),
)

// 4) body validation (assuming the env value is in KB; drop "* 1024" if it's bytes)
const MCPR_MAX_BODY_BYTES = parseInt(process.env.MCPR_DEFAULT_MAX_BODY_SIZE ?? '1024', 10) * 1024
app.use('/mcp', mcpRequestValidator({ maxBodySize: MCPR_MAX_BODY_BYTES }))

app.get('/health', (c) => c.json({ ok: true, tools: registry.list().length }))

// OAuth discovery only exists for auth0/keycloak. It lets MCP clients
// (Claude, ChatGPT...) discover which authorization server to use.
const metadata = auth.metadata
if (metadata) {
  const protectedResource = (c: Context) => c.json(metadata)
  app.get('/.well-known/oauth-protected-resource', protectedResource)
  app.get('/.well-known/oauth-protected-resource/mcp', protectedResource)
}

// MCP Streamable HTTP endpoint (stateless: fresh server + transport per request)
app.all('/mcp', async (c) => {
  const transport = new StreamableHTTPTransport({ sessionIdGenerator: undefined })
  const { server } = await createMcpServer(registry)
  await server.connect(transport)
  return transport.handleRequest(c)
})

const http = serve({ fetch: app.fetch, port: Math.trunc(Number(config.port)) }, (i) =>
  console.log(`MCP gateway listening on :${i.port}  ->  /mcp`),
)
ipSocketGuard(http as import('node:net').Server)

app.onError((err, c) => errHandler(err, c))

registerHooks() // --> register hooks for after function(s) execution

const shutdown = () => {
  registry.stop()
  http.close(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

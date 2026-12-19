import { createHash } from 'node:crypto'
import { createMiddleware } from 'hono/factory'
import type { MiddlewareHandler } from 'hono'
import type { ApiKeyProvider, ApiKeyRecord } from '../apiKeys/index'
// Importing from '../auth' also pulls in its `ContextVariableMap` augmentation,
// so c.set('client', ...) is typed.
import type { AuthClient } from '../auth'

import { setAuditError } from '../helpers/errHandler'

export interface HttpApiKeyAuthOptions {
  /**
   * Auth method as read from config.json (`auth.method`, i.e. ${AUTH_METHOD}).
   * The middleware is active only when this is 'apikey'; for anything else
   * it is a pass-through no-op.
   */
  authMethod?: string
  /** Required when authMethod is 'apikey'. */
  provider?: ApiKeyProvider
  /**
   * Paths that skip this middleware.
   * Default: '/mcp' (MCP traffic has its own auth, set up by auth.middleware) and the
   * OAuth discovery document (MCP clients must be able to fetch it unauthenticated).
   * A trailing '*' means "starts with".
   */
  skipPaths?: string[]
  /** Also accept the key in this header (in addition to `Authorization: Bearer`). Default: 'x-api-key'. Pass '' to disable. */
  apiKeyHeader?: string
}

const DEFAULT_SKIP = ['/mcp', '/.well-known/oauth-protected-resource']

/** True when the config's auth method is 'apikey' (trimmed, case-insensitive). */
export const isApiKeyAuth = (method?: string) => (method ?? '').trim().toLowerCase() === 'apikey'

const bearerToken = (header?: string) => /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1]

const matches = (path: string, patterns: string[]) =>
  patterns.some((p) => (p.endsWith('*') ? path.startsWith(p.slice(0, -1)) : path === p))

/**
 * API-key authentication for the gateway's plain HTTP routes (/health, etc.),
 * applied only when config.json's auth.method is 'apikey'. MCP traffic
 * (/mcp) is left to auth.middleware.
 */
export function httpApiKeyAuth(opts: HttpApiKeyAuthOptions): MiddlewareHandler {
  // Not apikey mode: do nothing.
  if (!isApiKeyAuth(opts.authMethod)) {
    return createMiddleware(async (_c, next) => {
      await next()
    })
  }

  const { provider } = opts
  if (!provider) {
    throw new Error('httpApiKeyAuth: a provider is required when auth.method is "apikey"')
  }

  const skip = opts.skipPaths ?? DEFAULT_SKIP
  const keyHeader = (opts.apiKeyHeader ?? 'x-api-key').toLowerCase()

  return createMiddleware(async (c, next) => {
    // CORS preflight never carries credentials; let it through.
    if (c.req.method === 'OPTIONS' || matches(c.req.path, skip)) return next()

    const token =
      bearerToken(c.req.header('authorization')) ??
      (keyHeader ? c.req.header(keyHeader)?.trim() || undefined : undefined)

    if (!token) {
      setAuditError(c, {
        name: 'Error',
        message: 'Unauthorized (ApiKey)',
        code: 'NO_API_KEY',
        status: 401,
      })
      return c.json({ error: 'Unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' })
    }

    // Same scheme as auth.ts: providers look up by SHA-256 digest, never by plaintext.
    const digest = createHash('sha256').update(token).digest('hex')

    let record: ApiKeyRecord | undefined
    try {
      record = await provider.findByHash(digest)
    } catch (err) {
      console.error(`http api key lookup failed (${provider.name}):`, err)
      setAuditError(c, {
        name: 'Error',
        message: `Auth unavailable (ApiKey provider: ${provider.name})`,
        code: 'AUTH_UNAVAILABLE',
        status: 503,
      })
      return c.json({ error: 'auth_unavailable' }, 503) // fail closed
    }

    if (!record || (record.expiresAt && Date.parse(record.expiresAt) <= Date.now())) {
      const expired = !!record
      setAuditError(c, {
        name: 'Error',
        message: expired ? 'Expired API key (ApiKey)' : 'Invalid API key (ApiKey)',
        code: expired ? 'EXPIRED_API_KEY' : 'INVALID_API_KEY',
        status: 401,
      })
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    const client: AuthClient = { id: record.clientId, method: 'apikey' }
    c.set('client', client)
    await next()
  })
}
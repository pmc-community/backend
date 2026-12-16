import { createHash } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose'
import { createApiKeyProvider, type ApiKeyProvider, type ApiKeyRecord } from './apiKeys/index'

export type AuthMethod = 'apikey' | 'auth0' | 'keycloak'

export interface AuthClient {
  id: string
  method: AuthMethod
  claims?: JWTPayload
}

// Drop this if you already declare `client` in a ContextVariableMap elsewhere.
declare module 'hono' {
  interface ContextVariableMap {
    client: AuthClient
  }
}

type JwtConfig = {
  method: 'auth0' | 'keycloak'
  issuer: string
  jwksUri: string
  audience: string
  /** Public base URL of this gateway (MCP_URL), no trailing slash */
  resource: string
}

export type AuthConfig =
  | { method: 'apikey'; provider: ApiKeyProvider }
  | JwtConfig

export interface Auth {
  method: AuthMethod
  /** Call once at boot */
  init(): Promise<void>
  middleware: MiddlewareHandler
  /** OAuth protected-resource metadata; only for JWT methods */
  metadata?: Record<string, unknown>
}

// ---------- config (from env) ----------

const env = (name: string) => process.env[name]?.trim() || undefined

function required(name: string): string {
  const v = env(name)
  if (!v) throw new Error(`${name} is required for AUTH_METHOD=${env('AUTH_METHOD')}`)
  return v
}

export function loadAuthConfig(): AuthConfig {
  const method = (env('AUTH_METHOD') ?? '').toLowerCase()
  switch (method) {
    case 'apikey':
      return { method, provider: createApiKeyProvider() }
    case 'auth0':
    case 'keycloak': {
      const p = method.toUpperCase()
      const resource = required('MCP_URL').replace(/\/$/, '')
      return {
        method,
        issuer: required(`${p}_ISSUER`),
        jwksUri: required(`${p}_JWKS_URI`),
        audience: env(`${p}_AUDIENCE`) ?? resource,
        resource,
      }
    }
    default:
      throw new Error(`AUTH_METHOD must be apikey | auth0 | keycloak (got "${method}")`)
  }
}

// ---------- middlewares ----------

const bearerToken = (header?: string) => /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1]

function apiKeyAuth(provider: ApiKeyProvider): MiddlewareHandler {
  return createMiddleware(async (c, next) => {
    const token = bearerToken(c.req.header('authorization'))
    if (!token) {
      return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' })
    }

    // Keys are high-entropy random strings, so a plain SHA-256 digest is enough.
    // Providers look up by digest, so the plaintext key never reaches storage.
    const digest = createHash('sha256').update(token).digest('hex')
    let record: ApiKeyRecord | undefined
    try {
      record = await provider.findByHash(digest)
    } catch (err) {
      console.error(`api key lookup failed (${provider.name}):`, err)
      return c.json({ error: 'auth_unavailable' }, 503) // fail closed
    }
    if (!record || (record.expiresAt && Date.parse(record.expiresAt) <= Date.now())) {
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    c.set('client', { id: record.clientId, method: 'apikey' })
    await next()
  })
}

function jwtAuth(cfg: JwtConfig): MiddlewareHandler {
  const jwks = createRemoteJWKSet(new URL(cfg.jwksUri))
  const metadata = `${cfg.resource}/.well-known/oauth-protected-resource`

  return createMiddleware(async (c, next) => {
    const token = bearerToken(c.req.header('authorization'))
    if (!token) {
      return c.json({ error: 'unauthorized' }, 401, {
        'WWW-Authenticate': `Bearer resource_metadata="${metadata}"`,
      })
    }
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: cfg.issuer,
        audience: cfg.audience,
      })
      c.set('client', {
        id: String(payload.sub ?? payload.azp ?? 'unknown'),
        method: cfg.method,
        claims: payload,
      })
    } catch {
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${metadata}"`,
      })
    }
    await next()
  })
}

export function createAuth(cfg: AuthConfig): Auth {
  if (cfg.method === 'apikey') {
    return {
      method: 'apikey',
      init: () => cfg.provider.init(),
      middleware: apiKeyAuth(cfg.provider),
    }
  }
  return {
    method: cfg.method,
    init: async () => {},
    middleware: jwtAuth(cfg),
    metadata: {
      resource: cfg.resource,
      authorization_servers: [cfg.issuer],
      bearer_methods_supported: ['header'],
    },
  }
}

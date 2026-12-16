import { createHash, timingSafeEqual } from 'node:crypto'
import type { MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose'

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

interface ApiKeyEntry { id: string; hash: Buffer }

type JwtConfig = {
  method: 'auth0' | 'keycloak'
  issuer: string
  jwksUri: string
  audience: string
  /** Public base URL of this gateway (MCP_URL), no trailing slash */
  resource: string
}

export type AuthConfig =
  | { method: 'apikey'; keys: ApiKeyEntry[] }
  | JwtConfig

export interface Auth {
  method: AuthMethod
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

function loadApiKeys(): ApiKeyEntry[] {
  const keys: ApiKeyEntry[] = []
  for (const [name, value] of Object.entries(process.env)) {
    const m = /^MCP_APIKEY_(.+)_SHA256$/.exec(name)
    if (!m || !value?.trim()) continue
    const hex = value.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(hex)) {
      throw new Error(`${name} must be a 64-character hex SHA-256 digest`)
    }
    keys.push({ id: m[1].toLowerCase(), hash: Buffer.from(hex, 'hex') })
  }
  if (keys.length === 0) {
    throw new Error('AUTH_METHOD=apikey requires at least one MCP_APIKEY_<CLIENT>_SHA256')
  }
  return keys
}

export function loadAuthConfig(): AuthConfig {
  const method = (env('AUTH_METHOD') ?? '').toLowerCase()
  switch (method) {
    case 'apikey':
      return { method, keys: loadApiKeys() }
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

function apiKeyAuth(keys: ApiKeyEntry[]): MiddlewareHandler {
  return createMiddleware(async (c, next) => {
    const token = bearerToken(c.req.header('authorization'))
    if (!token) {
      return c.json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' })
    }

    // Keys are high-entropy random strings, so a plain SHA-256 digest is enough.
    // Compare against every entry in constant time (no early exit).
    const digest = createHash('sha256').update(token).digest()
    let matched: ApiKeyEntry | undefined
    for (const k of keys) {
      if (timingSafeEqual(digest, k.hash)) matched = k
    }
    if (!matched) {
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    c.set('client', { id: matched.id, method: 'apikey' })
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
    return { method: 'apikey', middleware: apiKeyAuth(cfg.keys) }
  }
  return {
    method: cfg.method,
    middleware: jwtAuth(cfg),
    metadata: {
      resource: cfg.resource,
      authorization_servers: [cfg.issuer],
      bearer_methods_supported: ['header'],
    },
  }
}
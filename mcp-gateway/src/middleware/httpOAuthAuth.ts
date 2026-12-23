import { createMiddleware } from 'hono/factory'
import type { MiddlewareHandler } from 'hono'
import { createRemoteJWKSet, jwtVerify, errors } from 'jose'
import type { JWTPayload } from 'jose'
// Importing from '../auth' also pulls in its `ContextVariableMap` augmentation,
// so c.set('client', ...) is typed.
// NOTE: AuthClient['method'] must accept 'auth0' (e.g. 'apikey' | 'auth0').
import type { AuthClient } from '../auth'

import { setAuditError } from '../helpers/errHandler'

export interface HttpOAuthAuthOptions {
  /**
   * Auth method as read from config.json (`auth.method`, i.e. ${AUTH_METHOD}).
   * The middleware is active only when this is 'auth0'; for anything else
   * it is a pass-through no-op.
   */
  authMethod?: string
  /**
   * Required when authMethod is 'auth0'. Expected token issuer (`iss` claim),
   * exactly as Auth0 emits it, including the trailing slash
   * (config.json `auth.auth0.issuer`, e.g. 'https://my-tenant.eu.auth0.com/').
   */
  issuer?: string
  /**
   * JWKS endpoint (config.json `auth.auth0.jwksUri`).
   * Default: `${issuer}.well-known/jwks.json`.
   */
  jwksUri?: string
  /** Required when authMethod is 'auth0'. Expected token `aud` claim (config.json `auth.auth0.audience`). */
  audience?: string
  /**
   * Paths that skip this middleware.
   * Default: '/mcp' (MCP traffic has its own auth, set up by auth.middleware) and the
   * OAuth discovery document (MCP clients must be able to fetch it unauthenticated).
   * A trailing '*' means "starts with".
   */
  skipPaths?: string[]
  /** Optional scopes the token must carry (space-separated `scope` claim). All are required. */
  requiredScopes?: string[]
  /** Allowed clock skew in seconds when checking exp/nbf. Default: 5. */
  clockToleranceSec?: number
}

const DEFAULT_SKIP = ['/mcp', '/.well-known/oauth-protected-resource']

/** True when the config's auth method is 'auth0' (trimmed, case-insensitive). */
export const isAuth0Auth = (method?: string) => (method ?? '').trim().toLowerCase() === 'auth0'

const bearerToken = (header?: string) => /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1]

const matches = (path: string, patterns: string[]) =>
  patterns.some((p) => (p.endsWith('*') ? path.startsWith(p.slice(0, -1)) : path === p))

/**
 * Errors that mean "we could not verify" (JWKS unreachable/timeout, network failure),
 * as opposed to "the token is bad". These fail closed with 503, not 401.
 */
const isVerifierUnavailable = (err: unknown) =>
  !(err instanceof errors.JOSEError) ||
  err instanceof errors.JWKSTimeout ||
  err.code === 'ERR_JOSE_GENERIC' // jose raises this for a non-200 JWKS response

/**
 * OAuth (Auth0) bearer-token authentication for the gateway's plain HTTP routes
 * (/health, etc.), applied only when config.json's auth.method is 'auth0'.
 * MCP traffic (/mcp) is left to auth.middleware.
 *
 * Tokens are RS256 JWTs verified against the tenant's JWKS
 * (https://<domain>/.well-known/jwks.json), with issuer and audience checks.
 */
export function httpOAuthAuth(opts: HttpOAuthAuthOptions): MiddlewareHandler {
  // Not auth0 mode: do nothing.
  if (!isAuth0Auth(opts.authMethod)) {
    return createMiddleware(async (_c, next) => {
      await next()
    })
  }

  const missing = [!opts.issuer && 'issuer', !opts.audience && 'audience'].filter(Boolean)
  if (!opts.issuer || !opts.audience) {
    throw new Error(
      `httpOAuthAuth: missing ${missing.join(' and ')} (required when auth.method is "auth0")`,
    )
  }

  const issuer = opts.issuer.trim()
  const audience = opts.audience.trim()
  const jwksUri = opts.jwksUri?.trim() || `${issuer.replace(/\/+$/, '')}/.well-known/jwks.json`
  const skip = opts.skipPaths ?? DEFAULT_SKIP
  const requiredScopes = opts.requiredScopes ?? []
  const clockTolerance = opts.clockToleranceSec ?? 5

  // jose caches keys and refetches on rotation (unknown `kid`), with cooldown.
  const jwks = createRemoteJWKSet(new URL(jwksUri))

  return createMiddleware(async (c, next) => {
    // CORS preflight never carries credentials; let it through.
    if (c.req.method === 'OPTIONS' || matches(c.req.path, skip)) return next()

    const token = bearerToken(c.req.header('authorization'))

    if (!token) {
      setAuditError(c, {
        name: 'Error',
        message: 'Unauthorized (OAuth)',
        code: 'NO_BEARER_TOKEN',
        status: 401,
      })
      return c.json({ error: 'Unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' })
    }

    let payload: JWTPayload
    try {
      ;({ payload } = await jwtVerify(token, jwks, {
        issuer,
        audience,
        algorithms: ['RS256'],
        clockTolerance,
      }))
    } catch (err) {
      if (isVerifierUnavailable(err)) {
        console.error(`http oauth verification failed (auth0: ${issuer}):`, err)
        setAuditError(c, {
          name: 'Error',
          message: `Auth unavailable (OAuth provider: auth0: ${issuer})`,
          code: 'AUTH_UNAVAILABLE',
          status: 503,
        })
        return c.json({ error: 'auth_unavailable' }, 503) // fail closed
      }

      const expired = err instanceof errors.JWTExpired
      setAuditError(c, {
        name: 'Error',
        message: expired ? 'Expired token (OAuth)' : 'Invalid token Auth0 (OAuth)',
        code: expired ? 'EXPIRED_TOKEN' : 'INVALID_TOKEN',
        status: 401,
      })
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    if (requiredScopes.length) {
      const granted = new Set(
        (typeof payload.scope === 'string' ? payload.scope : '').split(/\s+/).filter(Boolean),
      )
      const missing = requiredScopes.filter((s) => !granted.has(s))
      if (missing.length) {
        setAuditError(c, {
          name: 'Error',
          message: `Insufficient scope (OAuth): missing ${missing.join(' ')}`,
          code: 'INSUFFICIENT_SCOPE',
          status: 403,
        })
        return c.json({ error: 'insufficient_scope' }, 403, {
          'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${requiredScopes.join(' ')}"`,
        })
      }
    }

    // Auth0 M2M tokens carry the app's client id in `azp`; user tokens use `sub`.
    const id =
      (typeof payload.azp === 'string' && payload.azp) ||
      (typeof payload.client_id === 'string' && payload.client_id) ||
      payload.sub

    if (!id) {
      setAuditError(c, {
        name: 'Error',
        message: 'Invalid token Auth0 (OAuth): no client identifier',
        code: 'INVALID_TOKEN',
        status: 401,
      })
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    const client: AuthClient = { id, method: 'auth0' }
    c.set('client', client)
    await next()
  })
}
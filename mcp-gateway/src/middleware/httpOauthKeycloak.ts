import { createMiddleware } from 'hono/factory'
import type { MiddlewareHandler } from 'hono'
import { createRemoteJWKSet, jwtVerify, errors } from 'jose'
import type { JWTPayload } from 'jose'
// Importing from '../auth' also pulls in its `ContextVariableMap` augmentation,
// so c.set('client', ...) is typed.
// NOTE: AuthClient['method'] must accept 'keycloak' (e.g. 'apikey' | 'auth0' | 'keycloak').
import type { AuthClient } from '../auth'

import { setAuditError } from '../helpers/errHandler'

export interface HttpOAuthAuthOptions {
  /**
   * Auth method as read from config.json (`auth.method`, i.e. ${AUTH_METHOD}).
   * The middleware is active only when this is 'keycloak'; for anything else
   * it is a pass-through no-op.
   */
  authMethod?: string
  /**
   * Required when authMethod is 'keycloak'. Expected `iss` claim, exactly as
   * Keycloak emits it: the realm URL WITHOUT a trailing slash
   * (${KEYCLOAK_ISSUER}, e.g. 'https://kc.example.com/realms/my-realm').
   */
  issuer?: string
  /**
   * JWKS endpoint (${KEYCLOAK_JWKS_URI}).
   * Default: `${issuer}/protocol/openid-connect/certs`.
   */
  jwksUri?: string
  /**
   * Expected `aud` claim (${KEYCLOAK_AUDIENCE}). Strongly recommended: without it,
   * an access token issued to ANY client in the realm is accepted.
   * Keycloak only puts your API in `aud` if an "Audience" protocol mapper is configured.
   */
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

/** True when the config's auth method is 'keycloak' (trimmed, case-insensitive). */
export const isKeycloakAuth = (method?: string) =>
  (method ?? '').trim().toLowerCase() === 'keycloak'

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
 * OAuth (Keycloak) bearer-token authentication for the gateway's plain HTTP routes
 * (/health, etc.), applied only when config.json's auth.method is 'keycloak'.
 * MCP traffic (/mcp) is left to auth.middleware.
 *
 * Access tokens are RS256 JWTs verified against the realm's JWKS
 * (<issuer>/protocol/openid-connect/certs), with issuer, token type and
 * (if configured) audience checks.
 */
export function httpOAuthAuth(opts: HttpOAuthAuthOptions): MiddlewareHandler {
  // Not keycloak mode: do nothing.
  if (!isKeycloakAuth(opts.authMethod)) {
    return createMiddleware(async (_c, next) => {
      await next()
    })
  }

  const issuer = opts.issuer?.trim()
  if (!issuer) {
    throw new Error('httpOAuthAuth: missing issuer (required when auth.method is "keycloak")')
  }

  const audience = opts.audience?.trim() || undefined
  if (!audience) {
    console.warn(
      'httpOAuthAuth: no audience configured; tokens from any client in the realm will be accepted',
    )
  }

  const jwksUri =
    opts.jwksUri?.trim() || `${issuer.replace(/\/+$/, '')}/protocol/openid-connect/certs`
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
        audience, // undefined = not checked
        algorithms: ['RS256'],
        clockTolerance,
        requiredClaims: ['exp'],
      }))
    } catch (err) {
      if (isVerifierUnavailable(err)) {
        console.error(`http oauth verification failed (keycloak: ${issuer}):`, err)
        setAuditError(c, {
          name: 'Error',
          message: `Auth unavailable (OAuth provider: keycloak: ${issuer})`,
          code: 'AUTH_UNAVAILABLE',
          status: 503,
        })
        return c.json({ error: 'auth_unavailable' }, 503) // fail closed
      }

      const expired = err instanceof errors.JWTExpired
      setAuditError(c, {
        name: 'Error',
        message: expired ? 'Expired token (OAuth)' : 'Keycloack (OAuth)',
        code: expired ? 'EXPIRED_TOKEN' : 'INVALID_TOKEN',
        status: 401,
      })
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    // Keycloak signs ID tokens with the same realm key and issuer as access tokens.
    // The `typ` claim tells them apart: access = 'Bearer', ID = 'ID'.
    if (payload.typ !== 'Bearer') {
      setAuditError(c, {
        name: 'Error',
        message: 'Invalid token Keycloack (OAuth): not an access token',
        code: 'INVALID_TOKEN',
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

    // Keycloak puts the requesting client's id in `azp` (user and service-account tokens).
    const id =
      (typeof payload.azp === 'string' && payload.azp) ||
      (typeof payload.client_id === 'string' && payload.client_id) ||
      payload.sub

    if (!id) {
      setAuditError(c, {
        name: 'Error',
        message: 'Invalid token Keycloack (OAuth): no client identifier',
        code: 'INVALID_TOKEN',
        status: 401,
      })
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    const client: AuthClient = { id, method: 'keycloak' }
    c.set('client', client)
    await next()
  })
}
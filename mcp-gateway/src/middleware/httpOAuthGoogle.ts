import { createMiddleware } from 'hono/factory'
import type { MiddlewareHandler } from 'hono'
import { createRemoteJWKSet, jwtVerify, errors } from 'jose'
import type { JWTPayload } from 'jose'
// Importing from '../auth' also pulls in its `ContextVariableMap` augmentation,
// so c.set('client', ...) is typed.
// NOTE: AuthClient['method'] must accept 'google'.
import type { AuthClient, AuthMethod } from '../auth' // AuthMethod must be exported there

import { setAuditError } from '../helpers/errHandler'

export interface HttpOAuthAuthOptions {
  /** config.json `auth.method`. The middleware is active only when this is 'google'. */
  authMethod?: string
  /** OAuth client ID(s), comma-separated. The ID token's `aud` must be one of them. Required. */
  clientId?: string
  /** Comma-separated Google Workspace domains, matched against the `hd` claim. */
  allowedDomains?: string
  /** Comma-separated email addresses that are allowed. */
  allowedEmails?: string
  /** Accepted `iss` value(s), comma-separated (${GOOGLE_ISSUER}). Required. */
  issuer?: string
  /** Google's certificate endpoint (${GOOGLE_JWKS_URI}). Required. */
  jwksUri?: string
  /** Paths that skip this middleware, comma-separated (${AUTH_SKIP_PATHS}). Trailing '*' = "starts with". Required. */
  skipPaths?: string
  /** Allowed clock skew in seconds when checking exp/nbf. Default: 5. */
  clockToleranceSec?: number
}

export const isGoogleAuth = (method?: string) => (method ?? '').trim().toLowerCase() === 'google'

const bearerToken = (header?: string) => /^Bearer\s+(\S+)$/i.exec(header ?? '')?.[1]

const matches = (path: string, patterns: string[]) =>
  patterns.some((p) => (p.endsWith('*') ? path.startsWith(p.slice(0, -1)) : path === p))

/** Splits a comma-separated value; drops empty items and unresolved ${ENV} placeholders. */
const list = (value?: string) =>
  (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v && !/^\$\{.*\}$/.test(v))

const isVerifierUnavailable = (err: unknown) =>
  !(err instanceof errors.JOSEError) ||
  err instanceof errors.JWKSTimeout ||
  err.code === 'ERR_JOSE_GENERIC'

/**
 * "Sign in with Google" authentication for the gateway's plain HTTP routes.
 * Expects a Google ID token as the bearer token. MCP traffic (/mcp) is left to auth.middleware.
 */
export function httpOAuthAuth(opts: HttpOAuthAuthOptions): MiddlewareHandler {
  if (!isGoogleAuth(opts.authMethod)) {
    return createMiddleware(async (_c, next) => {
      await next()
    })
  }

  const clientIds = list(opts.clientId)
  if (!clientIds.length) {
    throw new Error('httpOAuthAuth: missing clientId (required when auth.method is "google")')
  }

  const domains = list(opts.allowedDomains).map((d) => d.toLowerCase())
  const emails = list(opts.allowedEmails).map((e) => e.toLowerCase())
  const issuers = list(opts.issuer)
  const jwksUri = list(opts.jwksUri)[0]
  const skip = list(opts.skipPaths)
  if (!issuers.length || !jwksUri || !skip.length) {
    throw new Error('httpOAuthAuth: issuer, jwksUri and skipPaths are required for "google" auth')
  }
  const method = opts.authMethod!.trim().toLowerCase() as AuthMethod

  // Without a restriction, anyone with a Google account could get in.
  if (!domains.length && !emails.length) {
    throw new Error('httpOAuthAuth: set allowedDomains and/or allowedEmails for "google" auth')
  }

  const jwks = createRemoteJWKSet(new URL(jwksUri))
  const clockTolerance = opts.clockToleranceSec ?? 5

  return createMiddleware(async (c, next) => {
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
        issuer: issuers,
        audience: clientIds,
        algorithms: ['RS256'],
        clockTolerance,
        requiredClaims: ['exp', 'sub'],
      }))
    } catch (err) {
      if (isVerifierUnavailable(err)) {
        console.error('http oauth verification failed (google):', err)
        setAuditError(c, {
          name: 'Error',
          message: 'Auth unavailable (OAuth provider: google)',
          code: 'AUTH_UNAVAILABLE',
          status: 503,
        })
        return c.json({ error: 'auth_unavailable' }, 503) // fail closed
      }

      const expired = err instanceof errors.JWTExpired
      setAuditError(c, {
        name: 'Error',
        message: expired ? 'Expired token (OAuth)' : 'Invalid token (Google OAuth)',
        code: expired ? 'EXPIRED_TOKEN' : 'INVALID_TOKEN',
        status: 401,
      })
      return c.json({ error: 'invalid_token' }, 401, {
        'WWW-Authenticate': 'Bearer error="invalid_token"',
      })
    }

    const email =
      payload.email_verified === true && typeof payload.email === 'string'
        ? payload.email.toLowerCase()
        : undefined
    const domain = typeof payload.hd === 'string' ? payload.hd.toLowerCase() : undefined

    const allowed =
      !!email && (emails.includes(email) || (!!domain && domains.includes(domain)))

    if (!allowed) {
      setAuditError(c, {
        name: 'Error',
        message: `Forbidden (OAuth): account not allowed ${email ?? payload.sub}`,
        code: 'ACCOUNT_NOT_ALLOWED',
        status: 403,
      })
      return c.json({ error: 'forbidden' }, 403)
    }

    const client: AuthClient = { id: email, method }
    c.set('client', client)
    await next()
  })
}
import { readFileSync } from 'node:fs'
import { z } from 'zod'

const ServerSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]+$/, 'letters, digits, _ and - only'),
  url: z.url(),
  headers: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().positive().default(10_000),
})

// Per-provider settings. looseObject keeps any extra keys instead of stripping them.
const ProviderSchema = z.looseObject({
  issuer: z.string().optional(),
  jwksUri: z.string().optional(),
  audience: z.string().optional(),
  domain: z.string().optional(),
  clientId: z.string().optional(),
  allowedDomains: z.string().optional(),
  allowedEmails: z.string().optional(),
})

// The whole "auth" block from config.json is returned: method, resource, auth0, keycloak,
// plus any other keys you add later (looseObject does not strip unknown keys).
const AuthSchema = z.looseObject({
  method: z.string(),
  skipPaths: z.string().optional(),
  resource: z.string().optional(),
  auth0: ProviderSchema.optional(),
  keycloak: ProviderSchema.optional(),
  google: ProviderSchema.optional(),
})

const ConfigSchema = z.looseObject({
  port: z.union([z.string(), z.number()]).default(3000),
  pollIntervalMs: z.union([z.string(), z.number()]).default(60000),
  auth: AuthSchema.optional(),
  servers: z
    .array(ServerSchema)
    .min(1)
    .superRefine((list, ctx) => {
      const seen = new Set<string>()
      const dups = new Set<string>()
      for (const s of list) (seen.has(s.name) ? dups : seen).add(s.name)
      if (dups.size) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate server names: ${[...dups].join(', ')} (they namespace the tools)`,
        })
      }
    }),
})

export type Config = z.infer<typeof ConfigSchema>
export type ServerConfig = z.infer<typeof ServerSchema>
export type AuthConfig = z.infer<typeof AuthSchema>

/** Replaces ${ENV_VAR} placeholders so secrets stay out of the file. */
function expandEnv(raw: string): string {
  return raw.replace(/\$\{(\w+)\}/g, (_, name) => {
    const v = process.env[name]
    if (v === undefined) throw new Error(`Environment variable ${name} is not set`)
    // JSON-escape the value and drop the surrounding quotes added by JSON.stringify.
    return JSON.stringify(v).slice(1, -1)
  })
}

export function loadConfig(path = process.env.CONFIG_PATH ?? 'config.json'): Config {
  const raw = expandEnv(readFileSync(path, 'utf8'))
  return ConfigSchema.parse(JSON.parse(raw))
}

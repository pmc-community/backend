import { readFileSync } from 'node:fs'
import { z } from 'zod'

const ServerSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]+$/, 'letters, digits, _ and - only'),
  url: z.url(),
  headers: z.record(z.string(), z.string()).optional(),
  timeoutMs: z.number().int().positive().default(10_000),
})

// Client -> gateway auth is no longer configured here. It comes from .env
// (AUTH_METHOD and its variables) and is loaded by loadAuthConfig() in auth.ts.
// Unknown keys are stripped by zod, so a leftover "auth" block in config.json is ignored.
const ConfigSchema = z.object({
  port: z.union([z.string(), z.number()]).default(3000),
  pollIntervalMs: z.union([z.string(), z.number()]).default(60000),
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

/** Replaces ${ENV_VAR} placeholders so secrets stay out of the file. */
function expandEnv(raw: string): string {
  return raw.replace(/\$\{(\w+)\}/g, (_, name) => {
    const v = process.env[name]
    if (v === undefined) throw new Error(`Environment variable ${name} is not set`)
    return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  })
}

export function loadConfig(path = process.env.CONFIG_PATH ?? 'config.json'): Config {
  const raw = expandEnv(readFileSync(path, 'utf8'))
  return ConfigSchema.parse(JSON.parse(raw))
}
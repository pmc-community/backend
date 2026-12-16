import { createHash } from 'node:crypto'
import type { ServerConfig } from './config'
import { getTimestamp } from './helpers/utilities'
import { setAuditMcpRouteForCurrentRequest } from './middleware/auditLogger'

/** Shape each API server returns from GET {url}/mcp/tools */
export interface UpstreamTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  /** How the gateway should call it. Defaults to POST /mcp/tools/{name} */
  endpoint?: {
    method?: string
    path?: string
    request?: {
      /** Maps input names to path placeholders. */
      pathParameters?: Record<string, string>
      /** Maps outgoing header names to input names. */
      headers?: Record<string, string>
      /** Maps outgoing query names to input names. */
      queryParameters?: Record<string, string>
      /** Maps outgoing body fields to input names. */
      body?: { contentType?: string; mapping?: Record<string, string> }
    }
  }
}

export interface GatewayTool {
  name: string // unique name exposed to the LLM
  description: string // always states server + method + path
  server: ServerConfig
  upstream: UpstreamTool
  method: string
  path: string
}

export interface CallResult {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

/** Node's fetch() only says "fetch failed"; the real reason is in error.cause. */
function describeError(e: unknown): string {
  const err = e as { message?: string; cause?: { code?: string; message?: string } }
  const cause = err?.cause ? ` [${err.cause.code ?? ''} ${err.cause.message ?? ''}]`.replace('[ ', '[') : ''
  return `${err?.message ?? String(e)}${cause}`
}

const MAX_NAME = 64 // Claude/OpenAI tool-name limit
const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_')
const shortHash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 8)

export class ToolRegistry {
  private perServer = new Map<string, UpstreamTool[]>()
  private tools = new Map<string, GatewayTool>()
  private timer?: NodeJS.Timeout
  private refreshing = false

  constructor(
    private servers: ServerConfig[],
    private intervalMs: number,
  ) {}

  async start() {
    await this.refresh()
    this.timer = setInterval(() => void this.refresh(), this.intervalMs)
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
  }

  list(): GatewayTool[] {
    return [...this.tools.values()]
  }

  /** Declared upstream route of a gateway tool (used by the audit logger). */
  describe(name: string): { method: string; path: string } | undefined {
    const t = this.tools.get(name)
    return t ? { method: t.method, path: t.path } : undefined
  }

  /** Polls every server in parallel; a failing server keeps its last known tools. */
  async refresh() {
    if (this.refreshing) return
    this.refreshing = true
    try {
      const results = await Promise.allSettled(this.servers.map((s) => this.fetchTools(s)))
      results.forEach((r, i) => {
        const server = this.servers[i]
        if (r.status === 'fulfilled') this.perServer.set(server.name, r.value)
        else console.error(`[registry] ${server.name} (${server.url}): ${describeError(r.reason)} (keeping previous tools)`)
      })
      this.rebuild()
      console.log(`[registry] ${getTimestamp()}/auto-refresh: ${this.tools.size} tools from ${this.perServer.size}/${this.servers.length} servers`)
    } finally {
      this.refreshing = false
    }
  }

  private async fetchTools(server: ServerConfig): Promise<UpstreamTool[]> {
    const res = await fetch(`${server.url.replace(/\/$/, '')}/mcp/tools`, {
      headers: { accept: 'application/json', ...server.headers },
      signal: AbortSignal.timeout(server.timeoutMs),
    })
    if (!res.ok) throw new Error(`GET /mcp/tools -> HTTP ${res.status}`)
    const body = (await res.json()) as unknown
    const list = Array.isArray(body) ? body : (body as { tools?: unknown })?.tools
    if (!Array.isArray(list)) throw new Error('response is not an array or { tools: [] }')
    return list.filter((t): t is UpstreamTool => typeof t?.name === 'string')
  }

  /**
   * Builds the consolidated list. Every tool is namespaced as "<server>__<tool>", so identical
   * routes on different servers stay distinct and each name maps to exactly one server.
   * Names are deterministic (stable across polls); a hash suffix is only added when needed.
   */
  private rebuild() {
    const next = new Map<string, GatewayTool>()
    for (const server of this.servers) {
      for (const upstream of this.perServer.get(server.name) ?? []) {
        const method = (upstream.endpoint?.method ?? 'POST').toUpperCase()
        const path = upstream.endpoint?.path ?? `/mcp/tools/${encodeURIComponent(upstream.name)}`

        const base = sanitize(`${server.name}__${upstream.name}`)
        const room = MAX_NAME - 9 // "_" + 8 hex chars
        let name = base
        if (name.length > MAX_NAME) name = `${base.slice(0, room)}_${shortHash(`${server.name}\0${upstream.name}`)}`
        if (next.has(name)) {
          // Same server exposing the same (or sanitize-equal) name with a different route
          name = `${base.slice(0, room)}_${shortHash(`${server.name}\0${upstream.name}\0${method} ${path}`)}`
          if (next.has(name)) {
            console.warn(`[registry] ${server.name}: exact duplicate of ${method} ${path} ignored`)
            continue
          }
        }

        next.set(name, {
          name,
          description: `[${server.name}] ${method} ${path}${upstream.description ? ` - ${upstream.description}` : ''}`,
          server,
          upstream,
          method,
          path,
        })
      }
    }
    this.tools = next
  }

  /** Executes the tool against its API server. Returns undefined if the tool is unknown. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<CallResult | undefined> {
    const tool = this.tools.get(name)
    if (!tool) return undefined
    try {
      const request = tool.upstream.endpoint?.request
      const rest = { ...args }
      // Substitute {id} or :id path parameters from the configured input mapping.
      const path = tool.path.replace(/\{(\w+)\}|:(\w+)/g, (_m, a, b) => {
        const pathName = (a ?? b) as string
        const key = request?.pathParameters?.[pathName] ?? pathName
        if (!(key in rest)) throw new Error(`Missing path parameter "${key}"`)
        const v = rest[key]
        delete rest[key]
        return encodeURIComponent(String(v))
      })

      const url = new URL(tool.server.url.replace(/\/$/, '') + path)
      const headers: Record<string, string> = { accept: 'application/json', ...tool.server.headers }
      for (const [header, inputName] of Object.entries(request?.headers ?? {})) {
        if (!(inputName in rest) || rest[inputName] == null) continue
        headers[header] = String(rest[inputName])
        delete rest[inputName]
      }
      const init: RequestInit = {
        method: tool.method,
        headers,
        signal: AbortSignal.timeout(tool.server.timeoutMs),
      }

      if (request?.queryParameters) {
        for (const [queryName, inputName] of Object.entries(request.queryParameters)) {
          if (!(inputName in rest)) continue
          const value = rest[inputName]
          if (value !== undefined && value !== null) {
            url.searchParams.set(queryName, typeof value === 'object' ? JSON.stringify(value) : String(value))
          }
          delete rest[inputName]
        }
      } else if (['GET', 'DELETE', 'HEAD'].includes(tool.method)) {
        for (const [k, v] of Object.entries(rest)) {
          if (v === undefined || v === null) continue
          url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v))
          delete rest[k]
        }
      }

      if (request?.body) {
        const body: Record<string, unknown> = {}
        for (const [bodyName, inputName] of Object.entries(request.body.mapping ?? {})) {
          if (!(inputName in rest)) continue
          body[bodyName] = rest[inputName]
          delete rest[inputName]
        }
        init.body = JSON.stringify(body)
        if (request.body.contentType) headers['content-type'] = request.body.contentType
      } else if (!['GET', 'DELETE', 'HEAD'].includes(tool.method)) {
        init.body = JSON.stringify(rest)
        headers['content-type'] = 'application/json'
      }

      const res = await fetch(url, init)

      // Report the real upstream call to the audit log (status, resolved path, response headers).
      // Returns false when there is no request context; the logger then falls back to
      // the declared route from describe(), so `http` is still filled.
      setAuditMcpRouteForCurrentRequest({
        tool: name, // gateway tool name, exactly as the MCP client sent it
        method: tool.method,
        path: tool.path, // template, e.g. /test/proute/{param1}
        resolvedPath: url.pathname + url.search, // only logged when logMcpArguments is on
        url: url.href, // full URL; credentials/hash stripped and secrets redacted by the logger
        status: res.status,
        requestId: res.headers.get('x-request-id') ?? undefined, // lookup is case-insensitive
        responseTimeStamp: res.headers.get('date') ?? undefined,
      })

      const text = await res.text()
      let out = text
      try {
        out = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        /* not JSON, return raw text */
      }
      return {
        content: [{ type: 'text', text: res.ok ? out : `HTTP ${res.status}: ${out}` }],
        isError: !res.ok,
      }
    } catch (e) {
      return { content: [{ type: 'text', text: `Gateway error: ${(e as Error).message}` }], isError: true }
    }
  }
}
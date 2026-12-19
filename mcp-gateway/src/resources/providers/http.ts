import { lookup } from 'node:dns/promises'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { promisify } from 'node:util'
import { brotliDecompress, gunzip, inflate } from 'node:zlib'
import type { ResourcePage, ResourceProvider } from '../../types/types'
import { MAX_BYTES, invalid, notFound, readLimited, toContents } from '../../helpers/utilities'

type Resource = ResourcePage['resources'][number]

const TIMEOUT_MS = parseInt(process.env.TIMEOUT_MS ?? '15000', 10)

const MAX_REDIRECTS = parseInt(process.env.MAX_REDIRECTS ?? '5', 10)
const PAGE_SIZE = parseInt(process.env.PAGE_SIZE ?? '100', 10)
const INDEX_TTL_MS = parseInt(process.env.INDEX_TTL_MS ?? '300000', 10)
const INDEX_RETRY_MS = parseInt(process.env.INDEX_RETRY_MS ?? '30000', 10)

const DECODERS = {
  gzip: promisify(gunzip),
  deflate: promisify(inflate),
  br: promisify(brotliDecompress),
}

// ---- SSRF protection: only publicly routable addresses may be contacted ----

const blocked4 = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked4.addSubnet(net, bits, 'ipv4')
blocked4.addAddress('168.63.129.16', 'ipv4') // Azure platform endpoint

// IPv6 is allow-listed: global unicast, minus tunnelling and documentation ranges.
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
const blocked6 = new BlockList()
blocked6.addSubnet('2001::', 23, 'ipv6')
blocked6.addSubnet('2001:db8::', 32, 'ipv6')
blocked6.addSubnet('2002::', 16, 'ipv6')

export function isPublicIp(ip: string): boolean {
  if (isIP(ip) === 4) return !blocked4.check(ip, 'ipv4')
  if (isIP(ip) === 6) return global6.check(ip, 'ipv6') && !blocked6.check(ip, 'ipv6')
  return false
}

export interface HttpOptions {
  /** If non-empty, only these hostnames (and their subdomains) can be fetched. */
  allowedHosts?: string[]
  /**
   * URLs advertised in resources/list.
   * Entries ending in `.json` are treated as indexes and expanded
   * (array of `{ title, description, md_url }`); anything else is listed as-is.
   */
  pinned?: string[]
}

/** One entry of mcp-index.json. */
interface IndexEntry {
  title?: string
  description?: string
  md_url?: string
}

export class HttpProvider implements ResourceProvider {
  readonly name = 'http'
  readonly schemes = ['http', 'https']
  readonly templates = [
    {
      uriTemplate: 'https://{+url}',
      name: 'Public web page',
      description: 'Fetch a publicly reachable URL',
    },
  ]

  private cache?: { at: number; resources: Resource[] }
  private pending?: Promise<Resource[]>

  constructor(private readonly options: HttpOptions = {}) {}

  async list(cursor?: string): Promise<ResourcePage> {
    const all = await this.allResources()
    const start = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0
    const next = start + PAGE_SIZE
    return {
      resources: all.slice(start, next),
      ...(next < all.length ? { nextCursor: String(next) } : {}),
    }
  }

  async read(uri: string) {
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    let url = this.validate(uri)

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await this.get(url, signal)
      const status = response.statusCode ?? 0

      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        response.destroy()
        // Every hop goes through the same checks as the original URL.
        url = this.validate(new URL(response.headers.location, url).href)
        continue
      }
      if (status < 200 || status >= 300) {
        response.destroy()
        if (status === 404 || status === 410) throw notFound(uri)
        throw invalid(`Upstream returned HTTP ${status}`)
      }

      let bytes: Buffer = await readLimited(response)
      const encoding = response.headers['content-encoding']?.toLowerCase()
      if (encoding && encoding !== 'identity') {
        if (!Object.hasOwn(DECODERS, encoding)) throw invalid(`Unsupported encoding: ${encoding}`)
        const decode = DECODERS[encoding as keyof typeof DECODERS]
        bytes = await decode(bytes, { maxOutputLength: MAX_BYTES })
      }
      const mimeType =
        response.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ||
        'application/octet-stream'
      return toContents(uri, bytes, mimeType)
    }
    throw invalid('Too many redirects')
  }

  // ---- Listing: pinned URLs + expanded indexes, cached ----

  private allResources(): Promise<Resource[]> {
    if (this.cache && Date.now() - this.cache.at < INDEX_TTL_MS) {
      return Promise.resolve(this.cache.resources)
    }
    // Concurrent callers share one in-flight refresh.
    this.pending ??= this.refresh().finally(() => {
      this.pending = undefined
    })
    return this.pending
  }

  private async refresh(): Promise<Resource[]> {
    const seen = new Set<string>()
    const out: Resource[] = []
    const add = (r: Resource) => {
      if (!seen.has(r.uri)) {
        seen.add(r.uri)
        out.push(r)
      }
    }

    let failed = false
    for (const url of this.options.pinned ?? []) {
      if (!url.endsWith('.json')) {
        add({ uri: url, name: url })
        continue
      }
      try {
        for (const r of await this.loadIndex(url)) add(r)
      } catch {
        failed = true // one broken index must not break resources/list
      }
    }

    // If an index failed and we have an older good list, keep serving it and retry soon.
    if (failed && this.cache) {
      this.cache = {
        at: Date.now() - INDEX_TTL_MS + INDEX_RETRY_MS,
        resources: this.cache.resources,
      }
      return this.cache.resources
    }

    this.cache = {
      at: failed ? Date.now() - INDEX_TTL_MS + INDEX_RETRY_MS : Date.now(),
      resources: out,
    }
    return out
  }

  /** Fetches an index through read(), so SSRF checks, host allow-list and size limits apply. */
  private async loadIndex(indexUrl: string): Promise<Resource[]> {
    const [content] = await this.read(indexUrl)
    if (!content) throw invalid(`Empty index: ${indexUrl}`)

    let text = ''
    if ('text' in content && typeof content.text === 'string') {
      text = content.text
    } else if ('blob' in content && typeof content.blob === 'string') {
      text = Buffer.from(content.blob, 'base64').toString('utf8')
    }

    const entries = JSON.parse(text) as unknown
    if (!Array.isArray(entries)) throw invalid(`Index is not an array: ${indexUrl}`)

    const out: Resource[] = []
    for (const e of entries as IndexEntry[]) {
      if (typeof e?.md_url !== 'string') continue
      if (/_404\.html\.md$/.test(e.md_url)) continue // error page, no value as a resource
      try {
        this.validate(e.md_url) // only list what read() would accept
      } catch {
        continue
      }
      out.push({
        uri: e.md_url,
        name: e.title || e.md_url,
        mimeType: 'text/markdown',
        ...(e.description ? { description: e.description } : {}),
      })
    }
    return out
  }

  // ---- Request validation and transport ----

  private validate(raw: string): URL {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      throw invalid(`Invalid URL: ${raw}`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid('Only http(s) is allowed')
    if (url.username || url.password) throw invalid('Credentials in URLs are not allowed')
    if (url.port) throw invalid('Only the default ports 80 and 443 are allowed')

    const allowed = this.options.allowedHosts ?? []
    const host = url.hostname
    if (allowed.length && !allowed.some((h) => host === h || host.endsWith(`.${h}`))) {
      throw invalid(`Host is not allowed: ${host}`)
    }
    return url
  }

  /** Resolves once, validates, then connects to that exact IP (prevents DNS rebinding). */
  private async get(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    const addresses = isIP(hostname)
      ? [{ address: hostname, family: isIP(hostname) }]
      : await lookup(hostname, { all: true })

    if (!addresses.length || !addresses.every((a) => isPublicIp(a.address))) {
      throw invalid(`Host does not resolve to a public address: ${hostname}`)
    }
    const target = addresses.find((a) => a.family === 4) ?? addresses[0]!
    const secure = url.protocol === 'https:'

    return new Promise((resolve, reject) => {
      const request = (secure ? https : http).request(
        {
          host: target.address,
          port: secure ? 443 : 80,
          path: url.pathname + url.search,
          // TLS certificate is still verified against the hostname, not the IP.
          servername: isIP(hostname) ? undefined : hostname,
          headers: {
            host: url.host,
            'user-agent': 'mcp-gateway/1.0',
            'accept-encoding': 'identity',
          },
          agent: false,
          signal,
        },
        resolve,
      )
      request.on('error', reject)
      request.end()
    })
  }
}
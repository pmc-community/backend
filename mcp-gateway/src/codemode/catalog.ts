import type { ToolRegistry } from '../registry'

type RegistryTool = ReturnType<ToolRegistry['list']>[number]
type Schema = Record<string, any>

export interface CatalogEntry {
  /** JavaScript identifier used inside the sandbox. */
  alias: string
  name: string
  description: string
  input: Schema
  output?: Schema
}

export function buildCatalog(tools: RegistryTool[]): CatalogEntry[] {
  const used = new Set<string>(['then'])
  // Sorted so aliases are identical across the stateless search and execute requests.
  return [...tools]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((tool) => {
      const base = tool.name.replace(/[^A-Za-z0-9_$]/g, '_').replace(/^(?=\d)/, '_')
      let alias = base
      for (let i = 2; used.has(alias); i++) alias = `${base}_${i}`
      used.add(alias)
      const upstream = tool.upstream as { inputSchema?: Schema; outputSchema?: Schema }
      return {
        alias,
        name: tool.name,
        description: (tool.description ?? '').replace(/\s+/g, ' ').trim(),
        input: upstream.inputSchema ?? { type: 'object' },
        output: upstream.outputSchema,
      }
    })
}

/** Prefixes of `ns__tool`, `ns.tool` or `ns/tool` names. Adjust to your gateway's convention. */
export function namespaces(names: string[]): string[] {
  const found = names.flatMap((n) => /^(.+?)(?:__|\.|\/)/.exec(n)?.[1] ?? [])
  return [...new Set(found)].sort().slice(0, 20)
}

const words = (value: string): string[] =>
  value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w))

function score(entry: CatalogEntry, query: string, terms: string[]): number {
  if (query === entry.alias || query === entry.name) return 1000
  const name = words(entry.name)
  const description = words(entry.description)
  const params = Object.keys(entry.input.properties ?? {}).flatMap(words)
  const hit = (list: string[], term: string) =>
    list.some((w) => w === term || (term.length > 2 && w.startsWith(term)))
  return terms.reduce(
    (sum, term) =>
      sum + (hit(name, term) ? 5 : 0) + (hit(description, term) ? 2 : 0) + (hit(params, term) ? 1 : 0),
    0,
  )
}

export function searchCatalog(
  catalog: CatalogEntry[],
  query: string,
  { limit = 5, detail = false }: { limit?: number; detail?: boolean } = {},
): string {
  const terms = words(query)
  const matches = catalog
    .map((entry) => ({ entry, score: score(entry, query.trim(), terms) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score)

  if (!matches.length) {
    const sample = catalog.slice(0, 40).map((e) => e.alias).join(', ')
    const more = catalog.length > 40 ? ', ...' : ''
    return `No match. ${catalog.length} tools: ${sample}${more}`
  }

  const max = Math.min(Math.max(Math.trunc(limit), 1), 20)
  const shown = matches.slice(0, max).map((m) => signature(m.entry, detail))
  if (matches.length > max) shown.push(`// ${matches.length - max} more matches: refine the query`)
  return shown.join('\n\n')
}

function signature(entry: CatalogEntry, detail: boolean): string {
  const doc = detail ? entry.description : firstSentence(entry.description)
  const optional = entry.input.required?.length ? '' : '?'
  const input = toType(entry.input, entry.input, detail)
  const output = entry.output ? toType(entry.output, entry.output, detail) : 'unknown'
  const comment = doc ? `// ${doc}\n` : ''
  const params = input === '{}' ? '' : `args${optional}: ${input}`
  return `${comment}codemode.${entry.alias}(${params}): Promise<${output}>`
}

function firstSentence(value: string): string {
  const sentence = /^.*?[.!?](?=\s|$)/.exec(value)?.[0] ?? value
  return sentence.length > 120 ? `${sentence.slice(0, 117)}...` : sentence
}

/** Compact JSON Schema -> TypeScript. Anything unsupported degrades to `unknown`. */
function toType(schema: any, root: Schema, docs: boolean, depth = 0): string {
  if (!schema || typeof schema !== 'object' || depth > 5) return 'unknown'
  const next = (s: any) => toType(s, root, docs, depth + 1)

  if (typeof schema.$ref === 'string') {
    const [, bag, key] = /^#\/(\$defs|definitions)\/(.+)$/.exec(schema.$ref) ?? []
    return bag && key ? next(root[bag]?.[key]) : 'unknown'
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const)
  if (Array.isArray(schema.enum)) return schema.enum.map((v: unknown) => JSON.stringify(v)).join(' | ')
  const union = schema.anyOf ?? schema.oneOf
  if (union) return union.map(next).join(' | ')
  if (schema.allOf) return schema.allOf.map(next).join(' & ')
  if (Array.isArray(schema.type)) {
    return schema.type.map((type: string) => next({ ...schema, type })).join(' | ')
  }

  switch (schema.type) {
    case 'string':
    case 'boolean':
    case 'null':
      return schema.type
    case 'number':
    case 'integer':
      return 'number'
    case 'array': {
      const item = next(schema.items)
      return /[|&]/.test(item) ? `(${item})[]` : `${item}[]`
    }
  }

  if (schema.properties) {
    const required = new Set<string>(schema.required ?? [])
    const fields = Object.entries<any>(schema.properties).map(([key, value]) => {
      const name = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)
      const note =
        docs && value?.description
          ? `/** ${String(value.description).replace(/\*\//g, '* /').replace(/\s+/g, ' ')} */ `
          : ''
      return `${note}${name}${required.has(key) ? '' : '?'}: ${next(value)}`
    })
    return fields.length ? `{ ${fields.join('; ')} }` : '{}'
  }
  return schema.type === 'object' ? 'Record<string, unknown>' : 'unknown'
}
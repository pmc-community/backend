import { createHash, randomBytes } from 'node:crypto'
import { createApiKeyProvider, isManageable } from './index'

const USAGE = `usage:
  create <clientId> [days]     new key, printed once
  import <clientId> <sha256>   register an existing digest
  list
  revoke <clientId | hash-prefix>`

async function main() {
  const [cmd, arg, extra] = process.argv.slice(2)
  const store = createApiKeyProvider()
  if (!isManageable(store)) throw new Error(`provider "${store.name}" is read-only`)
  await store.init()

  const clientId = () => {
    const id = arg?.toLowerCase()
    if (!id || !/^[a-z0-9_-]{1,64}$/.test(id)) throw new Error(USAGE)
    return id
  }
  const createdAt = new Date().toISOString()

  switch (cmd) {
    case 'create': {
      const days = extra === undefined ? undefined : Number(extra)
      if (days !== undefined && !(days > 0)) throw new Error('days must be a positive number')
      const token = `mcpk_${randomBytes(32).toString('base64url')}`
      await store.add({
        sha256: createHash('sha256').update(token).digest('hex'),
        clientId: clientId(),
        createdAt,
        expiresAt: days ? new Date(Date.now() + days * 86_400_000).toISOString() : undefined,
      })
      console.log(`key for ${clientId()} (shown only once):\n${token}`)
      break
    }
    case 'import':
      await store.add({ sha256: (extra ?? '').toLowerCase(), clientId: clientId(), createdAt })
      console.log(`imported key for ${clientId()}`)
      break
    case 'list':
      console.table(
        (await store.list()).map((k) => ({
          client: k.clientId,
          hash: k.sha256.slice(0, 12),
          created: k.createdAt,
          expires: k.expiresAt ?? 'never',
        })),
      )
      break
    case 'revoke': {
      if (!arg) throw new Error(USAGE)
      const q = arg.toLowerCase()
      const all = await store.list()
      let hits = all.filter((k) => k.clientId === q)
      if (!hits.length && q.length >= 8) {
        hits = all.filter((k) => k.sha256.startsWith(q))
      }
      if (!hits.length) throw new Error(`no key matches "${arg}"`)
      for (const k of hits) await store.remove(k.sha256)
      console.log(`revoked ${hits.length} key(s)`)
      break
    }
    default:
      throw new Error(USAGE)
  }
}

main().catch((err) => {
  console.error((err as Error).message)
  process.exit(1)
})
/** What the gateway knows about one key. The plaintext key is never stored. */
export interface ApiKeyRecord {
  /** Caller identity (audit log, concurrency limit). Several keys may share it, for rotation. */
  clientId: string
  createdAt: string
  /** ISO date; omit for a key that never expires */
  expiresAt?: string
}

export interface StoredApiKey extends ApiKeyRecord {
  sha256: string
}

/** Everything the auth middleware needs. A read-only backend only implements this. */
export interface ApiKeyProvider {
  readonly name: string
  /** Fail fast at boot (missing directory, unreachable backend...) */
  init(): Promise<void>
  /** undefined = unknown key. Throw only if the backend itself failed. */
  findByHash(sha256: string): Promise<ApiKeyRecord | undefined>
}

/** Optional management side, used by the CLI. */
export interface ManageableApiKeyProvider extends ApiKeyProvider {
  add(key: StoredApiKey): Promise<void>
  list(): Promise<StoredApiKey[]>
  remove(sha256: string): Promise<void>
}

export const isManageable = (p: ApiKeyProvider): p is ManageableApiKeyProvider =>
  'add' in p && 'list' in p && 'remove' in p
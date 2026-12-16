import { FileApiKeyProvider } from './fileProvider'
import type { ApiKeyProvider } from './types'

export * from './types'   // this line exports ApiKeyRecord

/** To add a backend: implement ApiKeyProvider and register a factory here. */
const providers: Record<string, () => ApiKeyProvider> = {
  file: () => new FileApiKeyProvider(process.env.APIKEY_DIR?.trim() || 'data/apikeys'),
}

export function createApiKeyProvider(
  name = process.env.APIKEY_PROVIDER?.trim().toLowerCase() || 'file',
): ApiKeyProvider {
  if (!Object.hasOwn(providers, name)) {
    throw new Error(`APIKEY_PROVIDER must be one of: ${Object.keys(providers).join(', ')} (got "${name}")`)
  }
  return providers[name]()
}
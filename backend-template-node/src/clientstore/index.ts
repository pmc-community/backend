import type { ClientSecretProvider } from './types';
import { createFsProvider } from './providers/fsProvider';

/** To add a provider: implement ClientSecretProvider, then register it here. */
const providers: Record<string, () => ClientSecretProvider> = {
  fs: () => createFsProvider(process.env.CLIENTSTORE_PATH || './clientstore.json'),
};

let instance: ClientSecretProvider | undefined;

// Created on first use, so .env is already loaded by then
export function getClientSecretProvider(): ClientSecretProvider {
  if (!instance) {
    const source = process.env.DATA_SOURCE ?? '';
    const factory = Object.hasOwn(providers, source) ? providers[source] : undefined;

    if (!factory) {
      throw new Error(
        `Unsupported DATA_SOURCE "${source}". Available: ${Object.keys(providers).join(', ')}`,
      );
    }
    instance = factory();
  }
  return instance;
}

/** Plugs directly into signedRequestProtection. */
export async function getSigningSecret(
  _c: unknown,
  clientId: string,
): Promise<string | undefined> {
  const client = await getClientSecretProvider().findByClientId(clientId);
  return client?.secret;
}

export type { ClientRecord, ClientSecretProvider } from './types';
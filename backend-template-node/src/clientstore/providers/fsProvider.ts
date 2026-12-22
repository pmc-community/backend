import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { ClientRecord, ClientSecretProvider } from '../types';

const storeSchema = z.record(
  z.string(),
  z.object({
    name: z.string().min(1),
    secret: z.string().min(1),
  }),
);

function parseStore(raw: string, path: string): Map<string, ClientRecord> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    // The native parse error can quote file content, which would leak secrets into logs
    throw new Error(`Client store is not valid JSON: ${path}`);
  }

  const parsed = storeSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Client store has an invalid structure: ${path}`);
  }

  const clients = new Map<string, ClientRecord>();
  for (const [id, { name, secret }] of Object.entries(parsed.data)) {
    if (clients.has(name)) {
      throw new Error(`Duplicate client name "${name}" in ${path}`);
    }
    clients.set(name, { id, name, secret });
  }
  return clients;
}

export function createFsProvider(filePath: string): ClientSecretProvider {
  const path = resolve(filePath); // relative paths resolve from process.cwd()
  let cache: { version: string; clients: Map<string, ClientRecord> } | undefined;

  // Re-reads only when the file changes, so added or rotated secrets need no restart
  async function load(): Promise<Map<string, ClientRecord>> {
    const { mtimeMs, size } = await stat(path);
    const version = `${mtimeMs}:${size}`;

    if (cache?.version !== version) {
      const clients = parseStore(await readFile(path, 'utf8'), path);
      cache = { version, clients };
    }
    return cache.clients;
  }

  return {
    async findByClientId(clientId) {
      return (await load()).get(clientId);
    },
  };
}
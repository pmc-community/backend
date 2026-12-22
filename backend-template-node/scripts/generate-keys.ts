// Usage: npx tsx generate-keys.ts [keyId]     (Node 20+)
// For Postman and server-side clients. Browsers use browser-signing.js instead.
import { writeFile } from 'node:fs/promises';
import { randomUUID, webcrypto } from 'node:crypto';

const { subtle } = webcrypto;

async function saveKey(file: string, key: webcrypto.CryptoKey, mode: number): Promise<void> {
    const jwk = await subtle.exportKey('jwk', key);
    // 'wx' refuses to overwrite an existing key
    await writeFile(file, JSON.stringify(jwk), { mode, flag: 'wx' });
}

async function main(): Promise<void> {
    const keyId: string = process.argv[2] ?? randomUUID();

    // Same format the middleware accepts; also keeps the file name safe
    if (!/^[\w-]{1,64}$/.test(keyId)) {
        throw new Error('keyId: use 1-64 letters, digits, "_" or "-"');
    }

    const keys = await subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );

    await saveKey(`${keyId}.private.jwk.json`, keys.privateKey, 0o600); // client only, never commit
    await saveKey(`${keyId}.public.jwk.json`, keys.publicKey, 0o644); // register on the server
    console.log(`Key ID: ${keyId}`);
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
});
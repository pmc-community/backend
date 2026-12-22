// scripts/generate-key.ts
//
// Usage: generate-key.ts <clientName>
import crypto from 'node:crypto';

function randomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString('hex');
}

function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

const clientName = process.argv[2];

if (!clientName) {
  console.error('Usage: generate-key.ts <clientName>');
  process.exit(1);
}

const clientId = randomHex(12); // public identifier
const clientSecret = `cs_${randomHex(32)}`;

console.log('Give these to the consumer (secret is shown only once):');
console.log(`Client ID:     ${clientId}`);
console.log(`Client secret: ${clientSecret}`);
console.log('\nRecord to store:');
console.log(JSON.stringify({ name: clientName, clientId, secretHash: hashSecret(clientSecret) }, null, 2));
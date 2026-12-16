# Generate apiKeys
npx tsx --env-file=.env src/apiKeys/cli.ts create <client-name>
npx tsx --env-file=.env src/apikeys/cli.ts create <client-name> nn (expires in nn days)

# List apiKeys
npx tsx --env-file=.env src/apiKeys/cli.ts list

# Revoke apiKey
npx tsx --env-file=.env src/apiKeys/cli.ts revoke <client-name>
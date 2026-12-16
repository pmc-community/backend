# Test the local API servers

Assuming that:
- node server listen on 3000
- py server listen on 3100
- API Key is `see settings for each server`

# List the available tools
## Node server
curl -i https://localhost:3000/mcp/tools -H 'X-Api-Key:Bearer <server-api-key>'

## PY server
curl -i https://localhost:3100/mcp/tools -H 'X-Api-Key:Bearer <server-api-key>'
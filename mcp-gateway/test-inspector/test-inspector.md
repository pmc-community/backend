# How to test
1. start node and py API servers
2. start the mcp gateway with `npm run dev` or `npm run start` from the project root
3. run npx @modelcontextprotocol/inspector or `./test.inspect.sh` from project root
4. add the mcp-gateway (http://localhost:4000/mcp) and connect to it
5. inspect and execute the available tools

# Authentication
1. Setup the MCP server in inspector:
    - Server ID: mcp-gateway
    - Transport: streamable-http
    - URL: http://localhost:4000/mcp (or whatever you have in .env MCP_URL)
2. Depending on your authentication method (AUTH_METHOD = auth0, keycloak or apikey)
    - For ApiKey set a `Custom Header`: `Authorization = Bearer <your_api_key>`
    - For Oauth set the values in `OAuth Settings`
 
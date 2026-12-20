# IMPORTANT
`Cloudflare tunnesl may be setup slow sometimes. Launch it and test it with dig. If dig does not return some IP(s), wait for 5-20 minutes and test again.`

======================================================================================================================================
This test works only with ApiKey as authentication method. 
The reason is that the server url is dynamically generated and cannot be set in OAuth settings, thus audience parameter cannot be set
`See ./config.json`

Set AUTH_METHOD=apikey in .env before running this test.
======================================================================================================================================

# How to test
For a short while, and only for testing purposes, the mcp-gateway can be made public to be accessible directly as `custom plugin` or mcp from Claude or OpenAI.

On macOS:

1. if not installed, install cloudfalred

brew install cloudflared

2. Open a terminal in the mcp-gateway project root and run:

cloudflared tunnel --url http://localhost:4000

or

cloudflared tunnel --url http://localhost:4000 --protocol http2 --edge-ip-version 4

3. Locate:

    +--------------------------------------------------------------------------------------------+
    | Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):   |
    | 2026-12-08T16:50:30Z INF |  https://..............                                         |
    | 2026-12-08T16:50:30Z INF                                                                   |
    +--------------------------------------------------------------------------------------------+

4. Use the URL provided as custom connector or MCP link in Claude or OpenAI as:

    <url>/mcp

5. Testing cloudflared

dig @1.1.1.1 <hostname from url> +short 

or

dig @1.1.1.1 <hostname from url> 

Should return the IP(s) of the tunnel. If does not return anything, the tunnel was not set.

# IMPORTANT
The url is single-use. Once clouddflared is stopped, the url does not exists anymore and must be removed from the LLMs.
When testing again, re-execute steps 1-4
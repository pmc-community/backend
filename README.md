# Intro
This repo contains the code for production-ready backend servers. The code is for a node based Hono API server, an FastAPI server and a Hono based MCP server that can connect to API servers and publish their requests as tools.

# API Servers: Middlewares
The backend servers contains all important middleware plugins necessary to deploy your server(s) in production

# API Servers: How it works
Download, edit your particular data (in .env), add routes to `\routes` folder as per the examples, test and deploy.

# API Servers: Routes
To configure a new route, simply write its code in `\routes` as shown in the examples. Then restart the server(s), that's all.

# MCP Server
Configure your environment and launch it. Check if your connected API servers implements `/mcp/tools` route because the MCP server will request the list. If not, create the route as per the example. The MCP server will automatically pick new routes, no need to restart it. Test the MCP with Claude or OpenAI API (test.claude.sh or test.openai.sh) or add it as custom connector in Claude.ai or ChatGPT (use cloudflared tunnel before). 

# More info

- See the generated [documentation](https://deepwiki.com/pmc-community/backend)
- use https://gitmcp.io/pmc-community/backend as MCP connector in Claude.ai or (similar) in ChatGPT to get answers to specific questions

# Collaboration
This repo does not accept pull requests. Whoever may be interested for collaborating to further develop the backend templates should contact me at office@pmc-expert.com to get access to the source code base.

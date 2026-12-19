The website(s) should be accessible for the mcp server.

# Recommended approach
The best case is when the websites are prepared for MCP integration and publish the md version of thei pages and an index of these in a format like

```json
[
  {
    "title": "Algolia",
    "description": "",
    "url": "https://docaroo.innohub.space/integrations/algolia/",
    "path": "doc-md/_integrations_algolia_.md",
    "md_url": "https://docaroo.innohub.space/doc-md/_integrations_algolia_.md"
  },
  {
    "title": "Set appearance",
    "description": "",
    "url": "https://docaroo.innohub.space/go-live/appearance/",
    "path": "doc-md/_go-live_appearance_.md",
    "md_url": "https://docaroo.innohub.space/doc-md/_go-live_appearance_.md"
  },
  .....
]
```

# Configure .env
Example:
HTTP_ENABLED=true
HTTP_ALLOWED_HOSTS=docaroo.innohub.space
HTTP_RESOURCES=https://docaroo.innohub.space/mcp-index.json

Multiple HOSTS and RESOURCES are allowed, just add them comma separated

# Test
- ./test.inspect.sh
- Go to `Resources` tab and load resources, you should see the files there. 
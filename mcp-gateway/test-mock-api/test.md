# Terminal 1 
node test/mock-api.mjs crm 4001

# Terminal 2: 
node test/mock-api.mjs billing 4002

# Terminal 3: 
CONFIG_PATH=test-mock-api/config.local.json npm run dev

# Terminal 4

## List all tools
curl -i http://localhost:4000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

## Reach billing mock only
curl -s http://localhost:4000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"billing__get_customer","arguments":{"id":"42"}}}'

# Stop mocks
## MacOS
pkill -f mock-api.mjs

## Powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*mock-api.mjs*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
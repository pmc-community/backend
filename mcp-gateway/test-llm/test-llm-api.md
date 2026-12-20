# Important
This test works only with ApiKey as authentication method. 
Set AUTH_METHOD=apikey in .env before running this test.

# How to test
1. npm i -D @anthropic-ai/sdk
2. export ANTHROPIC_API_KEY=sk-ant-...
3. node test/llm-client-claude.mjs "<prompt>"

Get Claude API Key: https://platform.claude.com/
Get OpenAI API Key: https://platform.openai.com

Example
node test-llm/llm-client-claude.mjs "show me who am i but use only the python api server"

node test-llm/llm-client-openai.mjs "show me who am i but use only the python api server"
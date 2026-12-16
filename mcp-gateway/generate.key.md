KEY="mcpk_$(openssl rand -hex 24)"
echo "$KEY"
printf %s "$KEY" | sha256sum | cut -d' ' -f1
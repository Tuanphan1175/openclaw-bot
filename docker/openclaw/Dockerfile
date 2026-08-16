FROM node:22-slim

RUN apt-get update && apt-get install -y git curl python3 && rm -rf /var/lib/apt/lists/*

ARG OPENCLAW_VER="openclaw@latest"
ARG CACHE_BUST=""
RUN echo "CACHE_BUST=$CACHE_BUST" && npm install -g $OPENCLAW_VER 
RUN node -e "const fs=require('fs');const path=require('path');const dir='/usr/local/lib/node_modules/openclaw/dist';const from='\t\t\t\t\tonAgentRunStart: (runId) => {';const to='\t\t\t\t\ttimeoutOverrideSeconds: Math.max(1, Math.ceil(timeoutMs / 1e3)),\n\t\t\t\t\tonAgentRunStart: (runId) => {';const files=fs.readdirSync(dir).filter(n=>/\.js$/.test(n));let patched=0;for(const file of files){const p=path.join(dir,file);let s='';try{s=fs.readFileSync(p,'utf8');}catch{continue;}if(s.includes(to)||!s.includes(from))continue;s=s.replace(from,to);fs.writeFileSync(p,s);patched++;}if(!patched){process.exit(0);}"

COPY entrypoint.sh /usr/local/bin/openclaw-entrypoint.sh
RUN chmod +x /usr/local/bin/openclaw-entrypoint.sh
WORKDIR /home/node/project

EXPOSE 18793

CMD ["/bin/sh", "/usr/local/bin/openclaw-entrypoint.sh"]
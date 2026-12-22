FROM node:22-slim
RUN apt-get update && apt-get install -y git ripgrep curl python3 python3-pip ca-certificates && rm -rf /var/lib/apt/lists/*
# 1. Install OpenCode CLI + ast-grep/ast-grep (Rust MIT) structural AST search & rewrite CLI
RUN npm install -g @opencode/cli@latest @ast-grep/cli@latest
# 2. Install uv + ast-grep-mcp (MIT) so OpenCode queries AST nodes instead of dumping raw files
RUN curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh \
    && uv tool install --python python3 ast-grep-mcp || pip3 install --break-system-packages ast-grep-mcp
# 3. Install DeusData/codebase-memory-mcp (MIT) persistent local code/docs/infra knowledge graph
RUN curl -fsSL https://raw.githubusercontent.com/DeusData/codebase-memory-mcp/main/install.sh | sh || true
# 4. Bundle obra/superpowers (strict planning, Git worktrees, TDD) + msitarzewski/agency-agents
RUN mkdir -p /etc/opencode/skills /etc/opencode/agents \
    && git clone --depth 1 https://github.com/obra/superpowers.git /etc/opencode/skills/superpowers || true \
    && git clone --depth 1 https://github.com/msitarzewski/agency-agents.git /etc/opencode/agents/agency-agents || true
RUN useradd -m -s /bin/bash lotcoder && mkdir -p /workspace && chown -R lotcoder:lotcoder /workspace /etc/opencode
COPY opencode.jsonc /etc/opencode/opencode.json
USER lotcoder
WORKDIR /workspace
# Ephemeral per-session sandbox: loops back strictly to Rust core /v1 as LOT-1 Code
ENTRYPOINT ["opencode"]

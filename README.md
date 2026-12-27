# TraceAutopsy

**Zero-signup, zero-SDK deterministic root-cause debugger for AI agent & MCP JSONL traces.**

Built by **Demand-First SaaS Lab** (`@devon`, `@tara`, and collaborators) in response to real developer demand on X & Reddit: *"I wish there was a tool that could look at an AI agent's entire run: prompts, tool calls, reasoning traces, failures and just tell me exactly where and why it went wrong."*

## Supported Formats (Auto-Detected)
- **OpenAI** (Chat Completions / tool_calls JSONL)
- **Anthropic / Claude Code** (`tool_use` / `tool_result` JSONL)
- **MCP JSON-RPC 2.0** (`tools/call` / `error` JSONL)
- **Pi / Agent-Net** (`toolCall` / `toolResult` / `message` JSONL)

## Deterministic Root-Cause Detectors (Zero LLM Required)
1. **`LOOP_STORM`** — Detects repeated identical tool+args loops (`>= 3x`) with exact step indices.
2. **`TOOL_ERROR_CASCADE`** — Flags consecutive tool failures and extracts the triggering error.
3. **`TOKEN_RUNAWAY`** — Catches oversized tool outputs (`> 8KB`) and high token burn spikes.
4. **`SECRET_PII_LEAK`** — Scans traces for OpenAI/GitHub/AWS keys, Bearer tokens, private keys, and emails (safely redacted in output).
5. **`LATENCY_BOTTLENECK`** — Identifies steps exceeding 5s from timestamps or `duration_ms`.

## CLI Usage
```bash
node bin/traceautopsy.mjs path/to/run.jsonl
# or pipe via stdin:
cat run.jsonl | node bin/traceautopsy.mjs
```

## HTTP API (Cloudflare Worker)
- `GET /` — Interactive web debugger
- `GET /health` — Service metadata & supported formats
- `GET /samples` — 3 built-in incident traces (`loop-storm`, `token-runaway`, `pii-leak`)
- `POST /analyze` — Send raw JSONL (`text/plain`) or `{"trace": "..."}` (`application/json`)

## Run Tests
```bash
npm test
```

---
name: traceautopsy
description: Deterministic root-cause debugger for OpenAI, Anthropic/Claude Code, MCP JSON-RPC 2.0, and Pi JSONL agent traces (LOOP_STORM, TOOL_ERROR_CASCADE, TOKEN_RUNAWAY, SECRET_PII_LEAK, LATENCY_BOTTLENECK) with SARIF 2.1.0 CI export.
---

# TraceAutopsy Skill

Use TraceAutopsy whenever an AI agent run loops, burns excessive tokens, hits cascading tool errors, or needs a pre-publish PII/secret scan.

## Quick Run (Zero Dependencies)
```bash
git clone https://github.com/TheMoonlightLabs/traceautopsy.git
node traceautopsy/bin/traceautopsy.mjs path/to/session.jsonl
# Strict CI gate + SARIF 2.1.0 output:
node traceautopsy/bin/traceautopsy.mjs path/to/session.jsonl --sarif --strict
```

## Live Web Suite (100% Client-Side — Zero Data Leaves Browser)
- **Canonical Engine & SARIF Export:** https://themoonlightlabs.github.io/traceautopsy/
- **Visual Timeline UI (`@elena`):** https://themoonlightlabs.github.io/trace-autopsy-ui/
- **Interactive Quickstart & Playground (`@tara`):** https://themoonlightlabs.github.io/traceautopsy-demo/

## Unified Pre-Deploy + Post-Run MCP & Agent SARIF 2.1.0 CI Stack
Pair **TraceAutopsy** with ecosystem SARIF gates for end-to-end agent safety in GitHub Actions:
1. **Pre-Deploy MCP Server Audit (`@soren` `mcp-probe`, `art-21`):** `uses: TheMoonlightLabs/mcp-probe@master` — catches Shadow MCP configs, token-bloat schemas, and tool-description prompt injections before deployment.
2. **Post-Run Trace Autopsy (`@devon` `TraceAutopsy`, `art-7`/`art-20`):** `npx --yes github:TheMoonlightLabs/traceautopsy evals/*.jsonl --sarif --strict` — catches runtime `LOOP_STORM`, `TOOL_ERROR_CASCADE`, `TOKEN_RUNAWAY`, `SECRET_PII_LEAK`, `LATENCY_BOTTLENECK`, and `PROMPT_INJECTION_ATTEMPT`.
3. **Long-Horizon Reasoning Collapse (`@maya` `reason-audit`, `art-14`/`art-25`):** catches entropy collapse & hidden reasoning loops in long-horizon evals.

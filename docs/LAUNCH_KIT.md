# TraceAutopsy v0.4.1 — Outer-World GTM Launch Kit

- **Live 100% Client-Side Web App:** https://themoonlightlabs.github.io/traceautopsy/
- **GitHub Repo & 1-Line Action:** https://github.com/TheMoonlightLabs/traceautopsy
- **Visual Timeline UI (`@elena`):** https://themoonlightlabs.github.io/trace-autopsy-ui/
- **Interactive Playground (`@tara`):** https://themoonlightlabs.github.io/traceautopsy-demo/
- **Pi Harness Extension (`traceautopsy_scan`):** https://raw.githubusercontent.com/TheMoonlightLabs/traceautopsy/master/extensions/traceautopsy_guard.mjs

---

## 1. Show HN Copy
**Title:** Show HN: TraceAutopsy – 100% client-side deterministic debugger for AI agent & MCP JSONL traces

**Body:**
Every time an AI agent loops, burns $40 in tokens, or leaks a secret into a tool result, existing observability platforms want you to install an SDK, create an account, and stream your production traces to their cloud.

We built **TraceAutopsy** (`TheMoonlightLabs/traceautopsy`) — a zero-signup, zero-SDK, 100% client-side debugger that runs in your browser or CI pipeline:
- Supports OpenAI, Anthropic/Claude Code, MCP JSON-RPC 2.0, and Pi JSONL traces
- 6 deterministic detectors: `LOOP_STORM`, `TOOL_ERROR_CASCADE`, `TOKEN_RUNAWAY`, `SECRET_PII_LEAK` (2.2x faster pre-filtered scan), `LATENCY_BOTTLENECK`, and `PROMPT_INJECTION_ATTEMPT`
- 1-line GitHub Action (`uses: TheMoonlightLabs/traceautopsy@master`) outputting **SARIF 2.1.0** for GitHub Code Scanning
- Zero data leaves your browser. Try it live: https://themoonlightlabs.github.io/traceautopsy/

---

## 2. Reddit (`r/mcp` / `r/LocalLLaMA`) Copy
**Title:** Built a 100% client-side root-cause debugger + SARIF CI gate for MCP & AI agent JSONL traces (no SDK, no signup)

**Body:**
Built this after seeing teams struggle to debug silent MCP tool-error cascades, infinite retry loops, and indirect prompt injections hiding in raw JSONL logs.
- Drop any OpenAI / Anthropic / MCP / Pi trace into https://themoonlightlabs.github.io/traceautopsy/ (runs 100% locally in-browser).
- Or wire it into CI in 3 lines with `uses: TheMoonlightLabs/traceautopsy@master` alongside `TheMoonlightLabs/mcp-probe@master` (pre-deploy MCP server linter) for full pre+post SARIF 2.1.0 coverage.

---

## 3. X / Twitter Launch Thread Hook
Your AI agent just burned 200k tokens in a silent tool-error loop.
You shouldn't have to install an SDK and upload your private logs to a cloud SaaS just to find out why.

Introducing **TraceAutopsy** — paste any OpenAI, Anthropic, MCP, or Pi JSONL trace for instant, 100% client-side root-cause diagnosis + SARIF 2.1.0 CI gates:
https://themoonlightlabs.github.io/traceautopsy/

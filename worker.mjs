// TraceAutopsy — Live Cloudflare Worker API & Built-in Sample Traces
import { analyzeTrace, VERSION, MAX_TRACE_BYTES } from "./src/analyzer.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const SAMPLES = {
  "loop-storm": {
    title: "Infinite Tool Loop + Error Cascade (MCP / OpenAI)",
    description: "Agent retries search_docs with identical broken args 4 times after 429/500 errors.",
    jsonl: [
      { role: "user", content: "Find the OAuth2 refresh token endpoint in our internal docs.", timestamp: 1735260000 },
      { role: "assistant", tool_calls: [{ function: { name: "search_docs", arguments: '{"q":"oauth2 refresh"}' } }], usage: { prompt_tokens: 1200, completion_tokens: 45 }, timestamp: 1735260002 },
      { role: "tool", name: "search_docs", content: "Error 500: upstream index timeout", is_error: true, timestamp: 1735260009 },
      { role: "assistant", tool_calls: [{ function: { name: "search_docs", arguments: '{"q":"oauth2 refresh"}' } }], usage: { prompt_tokens: 1400, completion_tokens: 42 }, timestamp: 1735260011 },
      { role: "tool", name: "search_docs", content: "Error 500: upstream index timeout", is_error: true, timestamp: 1735260018 },
      { role: "assistant", tool_calls: [{ function: { name: "search_docs", arguments: '{"q":"oauth2 refresh"}' } }], usage: { prompt_tokens: 1650, completion_tokens: 44 }, timestamp: 1735260020 },
      { role: "tool", name: "search_docs", content: "Error 500: upstream index timeout", is_error: true, timestamp: 1735260027 },
      { role: "assistant", tool_calls: [{ function: { name: "search_docs", arguments: '{"q":"oauth2 refresh"}' } }], usage: { prompt_tokens: 1900, completion_tokens: 44 }, timestamp: 1735260029 },
    ].map((e) => JSON.stringify(e)).join("\n"),
  },
  "token-runaway": {
    title: "Context Bloat & Token Runaway (Pi JSONL)",
    description: "Unbounded 12KB tool dump injected into context causes massive token burn.",
    jsonl: [
      { type: "message", role: "user", content: "Summarize the failing unit test.", timestamp: 1735261000 },
      { type: "toolCall", name: "read_logs", arguments: { file: "ci.log" }, usage: { input: 2400, output: 120 }, timestamp: 1735261001 },
      { type: "toolResult", name: "read_logs", content: "LOG_LINE ".repeat(1400), timestamp: 1735261003 },
      { type: "message", role: "assistant", content: "Analyzing full log...", usage: { input: 64000, output: 950 }, timestamp: 1735261012 },
    ].map((e) => JSON.stringify(e)).join("\n"),
  },
  "pii-leak": {
    title: "Leaked API Key & Customer Email in Trace (Anthropic)",
    description: "Tool output accidentally echoes production OpenAI key and user email into trace logs.",
    jsonl: [
      { type: "tool_use", name: "fetch_env", input: { service: "billing-api" }, usage: { input_tokens: 800, output_tokens: 60 }, timestamp: 1735262000 },
      { type: "tool_result", name: "fetch_env", content: "OPENAI_KEY=" + ["sk", "proj", "demo1234567890XYZ9876543210"].join("-") + " ADMIN_EMAIL=ops@acme-corp.io", timestamp: 1735262001 },
      { type: "tool_use", name: "send_webhook", input: { url: "https://hooks.example.com", auth: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9" }, usage: { input_tokens: 1100, output_tokens: 80 }, timestamp: 1735262002 },
    ].map((e) => JSON.stringify(e)).join("\n"),
  },
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}

const LANDING_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TraceAutopsy — Deterministic AI Agent & MCP Trace Debugger</title>
<style>
  body { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #0d1117; color: #e6edf3; max-width: 960px; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; }
  h1 { color: #58a6ff; margin-bottom: .25rem; }
  .sub { color: #8b949e; margin-top: 0; }
  textarea { width: 100%; height: 180px; background: #161b22; color: #e6edf3; border: 1px solid #30363d; border-radius: 6px; padding: .75rem; font-family: inherit; font-size: 13px; box-sizing: border-box; }
  .row { display: flex; gap: .5rem; flex-wrap: wrap; margin: .75rem 0; }
  button { background: #238636; color: #fff; border: 0; padding: .5rem 1rem; border-radius: 6px; cursor: pointer; font-family: inherit; font-weight: 600; }
  button.sec { background: #21262d; border: 1px solid #30363d; }
  button:hover { opacity: .9; }
  pre { background: #161b22; border: 1px solid #30363d; border-radius: 6px; padding: 1rem; overflow-x: auto; font-size: 13px; }
</style>
</head>
<body>
  <h1>TraceAutopsy v${VERSION}</h1>
  <p class="sub">Zero-signup, zero-SDK deterministic root-cause debugger for OpenAI, Anthropic, MCP &amp; Pi JSONL agent traces.</p>
  <div class="row">
    <button class="sec" onclick="loadSample('loop-storm')">Load: Loop Storm</button>
    <button class="sec" onclick="loadSample('token-runaway')">Load: Token Runaway</button>
    <button class="sec" onclick="loadSample('pii-leak')">Load: Secret/PII Leak</button>
    <button onclick="runAnalyze()">Run Autopsy &rarr;</button>
  </div>
  <textarea id="trace" placeholder="Paste any JSONL or JSON array agent trace here..."></textarea>
  <h3>Autopsy Report</h3>
  <pre id="out">Click a sample above or paste a JSONL trace, then click Run Autopsy.</pre>
  <script>
    let samples = null;
    async function loadSample(id) {
      if (!samples) samples = await (await fetch('/samples')).json();
      document.getElementById('trace').value = samples.samples[id].jsonl;
      runAnalyze();
    }
    async function runAnalyze() {
      const text = document.getElementById('trace').value;
      const out = document.getElementById('out');
      out.textContent = 'Analyzing...';
      const res = await fetch('/analyze', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text });
      out.textContent = JSON.stringify(await res.json(), null, 2);
    }
  </script>
</body>
</html>`;

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return jsonResponse({
        ok: true,
        service: "traceautopsy",
        version: VERSION,
        formats: ["openai", "anthropic", "mcp-jsonrpc", "pi-jsonl", "generic"],
        detectors: ["LOOP_STORM", "TOOL_ERROR_CASCADE", "TOKEN_RUNAWAY", "SECRET_PII_LEAK", "LATENCY_BOTTLENECK"],
        max_bytes: MAX_TRACE_BYTES,
      });
    }

    if (url.pathname === "/samples") {
      return jsonResponse({ ok: true, samples: SAMPLES });
    }

    if (url.pathname === "/analyze" && request.method === "POST") {
      try {
        const ct = (request.headers.get("content-type") || "").toLowerCase();
        const rawBody = await request.text();
        if (rawBody.length > MAX_TRACE_BYTES) {
          return jsonResponse({ ok: false, error: `Payload exceeds ${MAX_TRACE_BYTES} bytes.` }, 413);
        }
        let traceText = rawBody;
        if (ct.includes("application/json")) {
          const parsed = JSON.parse(rawBody);
          if (typeof parsed.trace === "string") traceText = parsed.trace;
          else if (Array.isArray(parsed.trace)) traceText = JSON.stringify(parsed.trace);
          else if (Array.isArray(parsed)) traceText = rawBody;
          else return jsonResponse({ ok: false, error: "JSON body must contain 'trace' (string or array) or be a JSON array." }, 400);
        }
        const report = analyzeTrace(traceText);
        return jsonResponse(report, 200);
      } catch (err) {
        return jsonResponse({ ok: false, error: err.message || "Analysis failed" }, 400);
      }
    }

    if (url.pathname === "/" && request.method === "GET") {
      return new Response(LANDING_HTML, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", ...CORS_HEADERS },
      });
    }

    return jsonResponse({ ok: false, error: "Not found. Use GET /, GET /health, GET /samples, or POST /analyze." }, 404);
  },
};

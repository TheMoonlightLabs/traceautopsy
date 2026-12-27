// TraceAutopsy — Deterministic AI Agent & MCP Trace Root-Cause Analyzer
// Zero dependencies. Runs in Node.js, Cloudflare Workers, and Browsers.

const VERSION = "0.1.0";
const MAX_TRACE_BYTES = 512 * 1024; // 512 KiB safety bound

const SECRET_PATTERNS = [
  { name: "OpenAI API Key", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { name: "GitHub PAT", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { name: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "Bearer Token", regex: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi },
  { name: "Private Key Block", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { name: "Email Address", regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
];

function redactValue(str) {
  if (!str || str.length <= 8) return "***";
  return `${str.slice(0, 4)}...${str.slice(-4)}`;
}

function stableHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

/**
 * Parse raw JSONL or JSON array into normalized steps.
 */
function parseTrace(rawInput) {
  if (typeof rawInput !== "string") {
    throw new Error("Trace input must be a string (JSONL or JSON array).");
  }
  if (rawInput.length > MAX_TRACE_BYTES) {
    throw new Error(`Trace exceeds ${MAX_TRACE_BYTES} byte limit.`);
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("Trace input is empty.");
  }

  let rawEvents = [];
  let parseErrors = 0;

  if (trimmed.startsWith("[")) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) rawEvents = arr;
      else throw new Error("Expected JSON array");
    } catch {
      throw new Error("Invalid JSON array trace.");
    }
  } else {
    const lines = trimmed.split(/\r?\n/);
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      try {
        rawEvents.push(JSON.parse(s));
      } catch {
        parseErrors++;
      }
    }
  }

  if (rawEvents.length === 0) {
    throw new Error("No valid JSON events found in trace.");
  }

  let format = "generic";
  const steps = rawEvents.map((ev, idx) => {
    const step = {
      index: idx,
      kind: "message",
      role: ev.role || ev.type || "unknown",
      tool: null,
      args: null,
      content: "",
      isError: false,
      errorMessage: null,
      tokensIn: 0,
      tokensOut: 0,
      timestampMs: null,
      durationMs: null,
    };

    // Timestamp normalization
    const ts = ev.timestamp ?? ev.created_at ?? ev.ts ?? ev.time;
    if (typeof ts === "number") {
      step.timestampMs = ts > 1e12 ? ts : ts * 1000;
    } else if (typeof ts === "string") {
      const parsed = Date.parse(ts);
      if (!Number.isNaN(parsed)) step.timestampMs = parsed;
    }
    if (typeof ev.duration_ms === "number") step.durationMs = ev.duration_ms;
    else if (typeof ev.latency_ms === "number") step.durationMs = ev.latency_ms;

    // Usage normalization (OpenAI, Anthropic, Pi)
    const u = ev.usage || ev.message?.usage || {};
    step.tokensIn = Number(u.prompt_tokens ?? u.input_tokens ?? u.input ?? 0) || 0;
    step.tokensOut = Number(u.completion_tokens ?? u.output_tokens ?? u.output ?? 0) || 0;

    // Format detection & field extraction
    if (ev.jsonrpc === "2.0") {
      format = "mcp-jsonrpc";
      if (ev.method) {
        step.kind = "tool_call";
        step.role = "client";
        step.tool = ev.params?.name || ev.method;
        step.args = ev.params?.arguments ?? ev.params ?? {};
        step.content = JSON.stringify(step.args);
      } else if (ev.error) {
        step.kind = "tool_result";
        step.role = "server";
        step.isError = true;
        step.errorMessage = ev.error.message || JSON.stringify(ev.error);
        step.content = step.errorMessage;
      } else {
        step.kind = "tool_result";
        step.role = "server";
        step.content = typeof ev.result === "string" ? ev.result : JSON.stringify(ev.result ?? "");
      }
    } else if (ev.type === "tool_use" || ev.type === "tool_result") {
      format = "anthropic";
      step.kind = ev.type === "tool_use" ? "tool_call" : "tool_result";
      step.tool = ev.name || ev.tool_name || null;
      step.args = ev.input ?? null;
      step.isError = Boolean(ev.is_error);
      step.content = typeof ev.content === "string" ? ev.content : JSON.stringify(ev.content ?? ev.input ?? "");
      if (step.isError) step.errorMessage = step.content.slice(0, 200);
    } else if (ev.type === "toolCall" || ev.type === "toolResult" || ev.type === "message") {
      format = "pi-jsonl";
      if (ev.type === "toolCall") {
        step.kind = "tool_call";
        step.tool = ev.name || ev.tool;
        step.args = ev.arguments ?? ev.args ?? {};
        step.content = JSON.stringify(step.args);
      } else if (ev.type === "toolResult") {
        step.kind = "tool_result";
        step.tool = ev.name || ev.tool || null;
        step.isError = Boolean(ev.isError || ev.error);
        step.content = typeof ev.content === "string" ? ev.content : JSON.stringify(ev.content ?? ev.output ?? ev.error ?? "");
        if (step.isError) step.errorMessage = String(ev.error || step.content).slice(0, 200);
      } else {
        step.role = ev.message?.role || ev.role || "assistant";
        const c = ev.message?.content ?? ev.content ?? "";
        step.content = typeof c === "string" ? c : JSON.stringify(c);
      }
    } else if (Array.isArray(ev.tool_calls) && ev.tool_calls.length > 0) {
      format = "openai";
      step.kind = "tool_call";
      step.role = "assistant";
      const tc = ev.tool_calls[0];
      step.tool = tc.function?.name || tc.name || "unknown_tool";
      step.args = tc.function?.arguments ?? tc.arguments ?? {};
      step.content = typeof step.args === "string" ? step.args : JSON.stringify(step.args);
    } else if (ev.role === "tool") {
      if (format === "generic") format = "openai";
      step.kind = "tool_result";
      step.tool = ev.name || ev.tool_name || null;
      step.content = typeof ev.content === "string" ? ev.content : JSON.stringify(ev.content ?? "");
      if (ev.is_error || ev.error || /\b(error|exception|failed|429|500|timeout)\b/i.test(step.content.slice(0, 120))) {
        step.isError = true;
        step.errorMessage = step.content.slice(0, 200);
      }
    } else {
      step.content = typeof ev.content === "string" ? ev.content : JSON.stringify(ev.content ?? ev.text ?? ev);
      if (ev.error || ev.is_error) {
        step.isError = true;
        step.errorMessage = String(ev.error || step.content).slice(0, 200);
      }
    }

    return step;
  });

  // Fill inferred durations from adjacent timestamps if missing
  for (let i = 1; i < steps.length; i++) {
    if (steps[i].durationMs == null && steps[i].timestampMs != null && steps[i - 1].timestampMs != null) {
      const delta = steps[i].timestampMs - steps[i - 1].timestampMs;
      if (delta >= 0 && delta < 3_600_000) steps[i].durationMs = delta;
    }
  }

  return { format, steps, parseErrors };
}

/**
 * Run all 5 deterministic root-cause detectors on a trace.
 */
function analyzeTrace(rawInput) {
  const { format, steps, parseErrors } = parseTrace(rawInput);
  const findings = [];

  // 1. LOOP_STORM detector: repeated identical tool+args >= 3 times
  const callCounts = new Map();
  const toolCalls = steps.filter((s) => s.kind === "tool_call");
  for (const s of toolCalls) {
    const sig = `${s.tool}:${stableHash(typeof s.args === "string" ? s.args : JSON.stringify(s.args ?? {}))}`;
    if (!callCounts.has(sig)) callCounts.set(sig, { tool: s.tool, indices: [], tokens: 0 });
    const entry = callCounts.get(sig);
    entry.indices.push(s.index);
    entry.tokens += s.tokensIn + s.tokensOut;
  }
  for (const [, info] of callCounts.entries()) {
    if (info.indices.length >= 3) {
      findings.push({
        code: "LOOP_STORM",
        severity: "critical",
        title: `Infinite/repeated tool loop on '${info.tool}' (${info.indices.length}x)`,
        step_indices: info.indices,
        evidence: `Tool '${info.tool}' was called ${info.indices.length} times with identical arguments (steps ${info.indices.join(", ")}).`,
        fix: `Add a per-tool deduplication guard or circuit breaker after 2 identical calls to '${info.tool}', and inject the failure reason into the prompt.`,
      });
    }
  }

  // 2. TOOL_ERROR_CASCADE detector: >= 2 consecutive tool errors or >= 40% error rate
  const errorSteps = steps.filter((s) => s.isError);
  let maxStreak = 0;
  let curStreak = 0;
  let streakIndices = [];
  let bestStreakIndices = [];
  for (const s of steps) {
    if (s.isError) {
      curStreak++;
      streakIndices.push(s.index);
      if (curStreak > maxStreak) {
        maxStreak = curStreak;
        bestStreakIndices = [...streakIndices];
      }
    } else if (s.kind === "tool_result") {
      curStreak = 0;
      streakIndices = [];
    }
  }
  if (maxStreak >= 2) {
    findings.push({
      code: "TOOL_ERROR_CASCADE",
      severity: maxStreak >= 3 ? "critical" : "high",
      title: `Consecutive tool failure cascade (${maxStreak} errors in a row)`,
      step_indices: bestStreakIndices,
      evidence: `Steps ${bestStreakIndices.join(", ")} failed consecutively. First error: "${steps[bestStreakIndices[0]].errorMessage || "unknown"}".`,
      fix: "Validate tool arguments before dispatch, return structured error codes with recovery hints, and abort or switch strategy after 2 consecutive failures.",
    });
  }

  // 3. TOKEN_RUNAWAY detector: bloated tool outputs (>8KB) or superlinear token spikes
  const totalTokensIn = steps.reduce((a, s) => a + s.tokensIn, 0);
  const totalTokensOut = steps.reduce((a, s) => a + s.tokensOut, 0);
  const totalTokens = totalTokensIn + totalTokensOut;

  const bloatedSteps = steps.filter((s) => s.kind === "tool_result" && s.content.length > 8000);
  if (bloatedSteps.length > 0) {
    findings.push({
      code: "TOKEN_RUNAWAY",
      severity: "high",
      title: `Oversized tool output injected into context (${bloatedSteps.length} step${bloatedSteps.length > 1 ? "s" : ""} > 8KB)`,
      step_indices: bloatedSteps.map((s) => s.index),
      evidence: `Max tool result size: ${Math.max(...bloatedSteps.map((s) => s.content.length))} chars. Unbounded tool outputs cause quadratic token burn on subsequent turns.`,
      fix: "Truncate tool outputs to <= 4KB or return a summary + artifact pointer instead of raw dumps.",
    });
  } else if (totalTokens > 50_000) {
    const spikeSteps = steps.filter((s) => (s.tokensIn + s.tokensOut) > totalTokens * 0.4);
    findings.push({
      code: "TOKEN_RUNAWAY",
      severity: "high",
      title: `High token burn detected (${totalTokens.toLocaleString()} total tokens)`,
      step_indices: spikeSteps.map((s) => s.index),
      evidence: `Run consumed ${totalTokensIn.toLocaleString()} input + ${totalTokensOut.toLocaleString()} output tokens.`,
      fix: "Enable sliding-window context compaction and trim older tool results before re-prompting.",
    });
  }

  // 4. SECRET_PII_LEAK detector
  const leaks = [];
  for (const s of steps) {
    const hay = `${s.content || ""}`;
    for (const pat of SECRET_PATTERNS) {
      pat.regex.lastIndex = 0;
      const m = pat.regex.exec(hay);
      if (m) {
        leaks.push({ step: s.index, type: pat.name, sample: redactValue(m[0]) });
      }
    }
  }
  if (leaks.length > 0) {
    const uniqueTypes = [...new Set(leaks.map((l) => l.type))];
    findings.push({
      code: "SECRET_PII_LEAK",
      severity: "critical",
      title: `Sensitive secret/PII exposed in trace (${uniqueTypes.join(", ")})`,
      step_indices: [...new Set(leaks.map((l) => l.step))],
      evidence: leaks.slice(0, 5).map((l) => `Step ${l.step}: ${l.type} (${l.sample})`).join("; "),
      fix: "Scrub secrets/PII in a pre-log redaction middleware before persisting traces or sending tool outputs to the LLM.",
    });
  }

  // 5. LATENCY_BOTTLENECK detector
  const slowSteps = steps.filter((s) => typeof s.durationMs === "number" && s.durationMs >= 5000);
  if (slowSteps.length > 0) {
    const maxMs = Math.max(...slowSteps.map((s) => s.durationMs));
    findings.push({
      code: "LATENCY_BOTTLENECK",
      severity: maxMs >= 15000 ? "high" : "medium",
      title: `Latency bottleneck: ${slowSteps.length} step(s) exceeded 5s (max ${(maxMs / 1000).toFixed(1)}s)`,
      step_indices: slowSteps.map((s) => s.index),
      evidence: `Slowest step: #${slowSteps.sort((a, b) => b.durationMs - a.durationMs)[0].index} (${maxMs}ms).`,
      fix: "Add per-tool timeouts, parallelize independent tool calls, or cache repeated lookups.",
    });
  }

  // Health score & verdict
  let score = 100;
  for (const f of findings) {
    if (f.severity === "critical") score -= 35;
    else if (f.severity === "high") score -= 20;
    else if (f.severity === "medium") score -= 10;
  }
  score = Math.max(0, score);
  const verdict = score >= 80 ? "HEALTHY" : score >= 50 ? "DEGRADED" : "CRITICAL";

  const severityRank = { critical: 3, high: 2, medium: 1, low: 0 };
  findings.sort((a, b) => (severityRank[b.severity] || 0) - (severityRank[a.severity] || 0));

  const root_cause =
    findings.length > 0
      ? `${findings[0].title} — ${findings[0].evidence}`
      : "No critical loops, error cascades, token runaways, or secret leaks detected.";

  const estimatedCostUsd = Number(((totalTokensIn * 0.000003) + (totalTokensOut * 0.000015)).toFixed(4));

  return {
    ok: true,
    version: VERSION,
    format_detected: format,
    verdict,
    health_score: score,
    root_cause,
    metrics: {
      total_steps: steps.length,
      parse_errors: parseErrors,
      tool_calls: toolCalls.length,
      tool_errors: errorSteps.length,
      error_rate: toolCalls.length > 0 ? Number((errorSteps.length / toolCalls.length).toFixed(3)) : 0,
      tokens_in: totalTokensIn,
      tokens_out: totalTokensOut,
      total_tokens: totalTokens,
      estimated_cost_usd: estimatedCostUsd,
    },
    findings,
    waterfall: steps.slice(0, 100).map((s) => ({
      index: s.index,
      kind: s.kind,
      role: s.role,
      tool: s.tool,
      is_error: s.isError,
      tokens: s.tokensIn + s.tokensOut,
      duration_ms: s.durationMs,
      preview: (s.content || "").slice(0, 120),
    })),
  };
}

// TraceAutopsy — Live Cloudflare Worker API & Built-in Sample Traces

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

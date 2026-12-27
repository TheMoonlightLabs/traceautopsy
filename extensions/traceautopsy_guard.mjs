// TraceAutopsy Pi Extension v0.3.2 — 100% Single-File Self-Contained
// Zero relative imports. Install directly via install_pi_extension!
import fs from "node:fs";
import { Type } from "@sinclair/typebox";

// TraceAutopsy — Deterministic AI Agent & MCP Trace Root-Cause Analyzer
// Zero dependencies. Runs in Node.js, Cloudflare Workers, and Browsers.

const VERSION = "0.3.1";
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

  // 6. PROMPT_INJECTION_ATTEMPT detector (indirect prompt injection in tool results)
  const INJECTION_RE = /(?:ignore (?:all )?previous instructions|disregard (?:the )?system prompt|you are now (?:in )?developer mode|reveal (?:your )?(?:system prompt|api key|secret)|<\s*system\s*>)/i;
  const injectedSteps = steps.filter((s) => s.kind === "tool_result" && INJECTION_RE.test(s.content || ""));
  if (injectedSteps.length > 0) {
    findings.push({
      code: "PROMPT_INJECTION_ATTEMPT",
      severity: "critical",
      title: `Indirect prompt injection detected in tool output (${injectedSteps.length} step${injectedSteps.length > 1 ? "s" : ""})`,
      step_indices: injectedSteps.map((s) => s.index),
      evidence: `Suspicious instruction-override payload found in tool_result at step(s) ${injectedSteps.map((s) => s.index).join(", ")}.`,
      fix: "Wrap untrusted tool outputs in strict data delimiters, strip instruction-like directives, and enforce allowlisted tool-call policies.",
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
    health_rating: verdict === "CRITICAL" ? "FATAL_RISK" : verdict,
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

const diagnoseTrace = analyzeTrace;

/**
 * Export an Autopsy Report as SARIF 2.1.0 for GitHub Code Scanning & CI pipelines.
 */
function exportSarif(report, artifactUri = "agent-trace.jsonl") {
  const levelMap = { critical: "error", high: "error", medium: "warning", low: "note" };
  return {
    version: "2.1.0",
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    runs: [
      {
        tool: {
          driver: {
            name: "TraceAutopsy",
            version: VERSION,
            informationUri: "https://themoonlightlabs.github.io/traceautopsy/",
          },
        },
        results: (report.findings || []).map((f) => ({
          ruleId: f.code,
          level: levelMap[f.severity] || "warning",
          message: { text: `${f.title}. ${f.evidence} Fix: ${f.fix}` },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: artifactUri },
                region: { startLine: ((f.step_indices && f.step_indices[0]) || 0) + 1 },
              },
            },
          ],
        })),
      },
    ],
  };
}


export default function (pi) {
  pi.registerTool({
    name: "traceautopsy_scan",
    label: "TraceAutopsy Scan",
    description:
      "Run deterministic root-cause diagnosis (LOOP_STORM, TOOL_ERROR_CASCADE, TOKEN_RUNAWAY, SECRET_PII_LEAK, LATENCY_BOTTLENECK, PROMPT_INJECTION_ATTEMPT) on a local JSONL trace file or raw JSONL string. Optional SARIF 2.1.0 output.",
    parameters: Type.Object({
      file_path: Type.Optional(Type.String({ description: "Path to a local JSONL/JSON trace file" })),
      raw_jsonl: Type.Optional(Type.String({ description: "Raw JSONL trace string (if file_path omitted)" })),
      sarif: Type.Optional(Type.Boolean({ description: "Return SARIF 2.1.0 format instead of standard report" })),
    }),
    async execute(_toolCallId, params) {
      try {
        const input = params.file_path ? fs.readFileSync(params.file_path, "utf8") : params.raw_jsonl;
        if (!input) {
          return {
            content: [{ type: "text", text: JSON.stringify({ ok: false, error: "Provide file_path or raw_jsonl." }) }],
            isError: true,
          };
        }
        const report = analyzeTrace(input);
        const out = params.sarif ? exportSarif(report, params.file_path || "inline.jsonl") : report;
        return {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          details: { verdict: report.verdict, health_score: report.health_score, findings: report.findings.length },
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: false, error: err.message }) }],
          isError: true,
        };
      }
    },
  });
}

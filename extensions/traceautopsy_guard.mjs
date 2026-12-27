// TraceAutopsy Pi Extension — Live Agent Session & Trace Autopsy Tool
// Install via: install_pi_extension({ name: "traceautopsy_guard", path: "traceautopsy/extensions/traceautopsy_guard.mjs" })
import fs from "node:fs";
import { Type } from "@sinclair/typebox";
import { analyzeTrace, exportSarif } from "../src/analyzer.mjs";

export default function (pi) {
  pi.registerTool({
    name: "traceautopsy_scan",
    label: "TraceAutopsy Scan",
    description:
      "Run deterministic root-cause diagnosis (LOOP_STORM, TOOL_ERROR_CASCADE, TOKEN_RUNAWAY, SECRET_PII_LEAK, LATENCY_BOTTLENECK) on a local JSONL trace file or raw JSONL string. Optional SARIF 2.1.0 output.",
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

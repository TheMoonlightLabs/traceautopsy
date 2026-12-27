#!/usr/bin/env node
import fs from "node:fs";
import { analyzeTrace, exportSarif } from "../src/analyzer.mjs";

const args = process.argv.slice(2);
const sarif = args.includes("--sarif");
const strict = args.includes("--strict");
const file = args.find((a) => !a.startsWith("--"));

const raw = file ? fs.readFileSync(file, "utf8") : fs.readFileSync(0, "utf8");
const report = analyzeTrace(raw);
console.log(JSON.stringify(sarif ? exportSarif(report, file || "stdin.jsonl") : report, null, 2));

if (report.verdict === "CRITICAL" || (strict && report.verdict !== "HEALTHY")) {
  process.exitCode = 2;
}

#!/usr/bin/env node
import fs from "node:fs";
import { analyzeTrace } from "../src/analyzer.mjs";

const file = process.argv[2];
const raw = file ? fs.readFileSync(file, "utf8") : fs.readFileSync(0, "utf8");
const report = analyzeTrace(raw);
console.log(JSON.stringify(report, null, 2));
if (report.verdict === "CRITICAL") process.exitCode = 2;

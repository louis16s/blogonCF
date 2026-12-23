import { spawnSync } from "node:child_process";
import { evaluateAuditReport, parseAuditExecution } from "./audit-policy.mjs";

const audit = spawnSync("pnpm", ["audit", "--json"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
let report;
try { report = parseAuditExecution(audit); }
catch (reason) {
  console.error(reason instanceof Error ? reason.message : "Dependency audit failed");
  process.exit(1);
}

const failures = evaluateAuditReport(report);

if (failures.length) {
  console.error(`High or critical dependency vulnerabilities:\n${failures.join("\n")}`);
  process.exit(1);
}
const { low, moderate } = report.metadata.vulnerabilities;
console.log(`Dependency audit passed (low: ${low}, moderate: ${moderate}, high: 0, critical: 0).`);

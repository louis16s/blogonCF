export function parseAuditExecution(execution) {
  if (execution.error) throw new Error(`Dependency audit could not start: ${execution.error.message}`);
  if (execution.signal) throw new Error(`Dependency audit was terminated by ${execution.signal}`);
  if (!Number.isInteger(execution.status)) throw new Error("Dependency audit did not return an exit status");
  if (typeof execution.stdout !== "string" || !execution.stdout.trim()) {
    throw new Error(execution.stderr?.trim() || "Dependency audit returned no report");
  }
  let report;
  try { report = JSON.parse(execution.stdout); }
  catch { throw new Error(execution.stderr?.trim() || "Dependency audit did not return valid JSON"); }
  if (report?.error) throw new Error(`Dependency audit failed: ${report.error.summary || report.error.message || "unknown error"}`);
  if (!report || typeof report !== "object" || Array.isArray(report)
    || !report.advisories || typeof report.advisories !== "object" || Array.isArray(report.advisories)
    || !report.metadata?.vulnerabilities || typeof report.metadata.vulnerabilities !== "object") {
    throw new Error("Dependency audit report has an unexpected schema");
  }
  const advisoryCount = Object.keys(report.advisories).length;
  const counts = report.metadata.vulnerabilities;
  if (![counts.high, counts.critical].every(n => Number.isSafeInteger(n) && n >= 0) ||
      Object.values(report.advisories).some(a => !["info", "low", "moderate", "high", "critical"].includes(a?.severity))) {
    throw new Error("Dependency audit report has invalid severity data");
  }
  if (execution.status !== 0 && !(execution.status === 1 && advisoryCount > 0)) {
    throw new Error(`Dependency audit exited with status ${execution.status}`);
  }
  return report;
}

export function evaluateAuditReport(report) {
  const failures = Object.values(report.advisories)
    .filter(a => ["high", "critical"].includes(a.severity))
    .map(a => `${a.severity.toUpperCase()} ${a.module_name}: ${a.url || a.title}`);
  const { high, critical } = report.metadata.vulnerabilities;
  if (!failures.length && (high || critical)) failures.push("High or critical findings missing from advisory details");
  return failures;
}

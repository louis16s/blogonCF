import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAuditReport, parseAuditExecution } from "../scripts/audit-policy.mjs";

const report = (advisories = {}) => ({ advisories, metadata: { vulnerabilities: { high: 0, critical: 0 } } });
const execution = (value, status = 0) => ({ status, signal: null, stdout: JSON.stringify(value), stderr: "" });

test("dependency audit policy fails closed on execution and report errors", () => {
  assert.throws(() => parseAuditExecution({ error: new Error("ENOENT"), status: null, signal: null, stdout: "", stderr: "" }), /could not start/);
  assert.throws(() => parseAuditExecution({ status: 2, signal: null, stdout: "", stderr: "network unavailable" }), /network unavailable/);
  assert.throws(() => parseAuditExecution(execution({ error: { summary: "registry unavailable" } }, 1)), /registry unavailable/);
  assert.throws(() => parseAuditExecution(execution({}, 0)), /unexpected schema/);
  assert.throws(() => parseAuditExecution(execution(report(), 2)), /status 2/);
});

test("all high and critical findings block CI, including formerly exempt packages", () => {
  for (const severity of ["high", "critical"]) {
    const finding = { severity, module_name: "sharp", url: "https://github.com/advisories/GHSA-f88m-g3jw-g9cj" };
    const parsed = parseAuditExecution(execution(report({ 1: finding }), 1));
    assert.deepEqual(evaluateAuditReport(parsed), [`${severity.toUpperCase()} sharp: ${finding.url}`]);
  }
  assert.deepEqual(evaluateAuditReport(report({ 1: { severity: "moderate" } })), []);
});

test("a blocked transitive dependency identifies the affected versions, paths and fix", () => {
  const finding = {
    severity: "high", module_name: "js-yaml", patched_versions: ">=4.3.3",
    url: "https://github.com/advisories/GHSA-2xrw-5p2q-h55j",
    findings: [
      { version: "4.3.2", paths: [".>eslint-config-next>eslint>@eslint/eslintrc>js-yaml", ".>eslint>@eslint/eslintrc>js-yaml"] },
      { version: "4.3.1", paths: [".>other>js-yaml"] },
      { version: "4.2.0", paths: null },
    ],
  };
  const [message] = evaluateAuditReport(parseAuditExecution(execution(report({ 1: finding }), 1)));
  assert.match(message, /HIGH js-yaml: https:\/\/github\.com\/advisories\//);
  assert.match(message, /Patched versions: >=4\.3\.3/);
  assert.match(message, /4\.3\.2 via eslint > @eslint\/eslintrc > js-yaml/);
  assert.match(message, /4\.3\.1 via other > js-yaml/);
  assert.doesNotMatch(message, /eslint-config-next/);
});

test("missing advisory details and invalid severity data cannot produce a clean audit", () => {
  const partial = report();
  partial.metadata.vulnerabilities.high = 1;
  assert.equal(evaluateAuditReport(parseAuditExecution(execution(partial))).length, 1);
  assert.throws(() => parseAuditExecution(execution(report({ 1: {} }))), /severity/);
  assert.throws(() => parseAuditExecution(execution(report({ 1: null }))), /severity/);
  partial.metadata.vulnerabilities.high = "0";
  assert.throws(() => parseAuditExecution(execution(partial)), /severity/);
});

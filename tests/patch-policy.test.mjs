import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { completeCI, eligible, patchLock, patchNames, verifiedPatch } from "../scripts/patch-policy.mjs";

test("only pinned, stable, patch-only manifests qualify", () => {
  const base = { dependencies: { a: "1.2.3" }, devDependencies: { b: "0.1.1" } };
  const head = { dependencies: { a: "1.2.5" }, devDependencies: { b: "0.1.2" } };
  assert.deepEqual(patchNames(base, head), ["a", "b"]);
  for (const version of ["1.3.0", "2.2.3", "1.2.2", "1.2.4-beta", "^1.2.5", "file:x"]) {
    assert.deepEqual(patchNames(base, { ...head, dependencies: { a: version } }), []);
  }
  for (const changes of [{ scripts: { test: "changed" } }, { dependencies: {} }, { dependencies: { extra: "1.0.0" } }]) {
    assert.deepEqual(patchNames(base, { ...head, ...changes }), []);
  }
});

test("the current lock schema supports patches but blocks new minor lines and prereleases", () => {
  const lock = readFileSync("pnpm-lock.yaml", "utf8");
  const add = version => lock.replace("\npackages:\n", "\npackages:\n  probe@" + version + ":\n");
  assert.ok(patchLock(add("1.2.3"), add("1.2.4")));
  for (const version of ["1.3.0", "2.0.0", "1.2.1", "1.2.4-beta"]) {
    assert.ok(!patchLock(add("1.2.3"), add(version)));
  }
  assert.ok(!patchLock(lock, "unknown"));
});

test("CI must include every required command and no skipped or failed steps", () => {
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  const steps = [...ci.matchAll(/- run: (.+)/g)].map(([, cmd]) => ({ name: "Run " + cmd, conclusion: "success" }));
  const job = { name: "verify", conclusion: "success", steps };
  assert.ok(completeCI([job]));
  for (const conclusion of ["skipped", "failure", "cancelled"]) {
    assert.ok(!completeCI([{ ...job, steps: [...steps, { conclusion }] }]));
  }
  assert.ok(!completeCI([{ ...job, steps: steps.slice(0, -1) }]));
});

test("only a signed Dependabot commit on the tested base and head can merge", () => {
  const repo = { full_name: "owner/repo" };
  const user = { login: "dependabot[bot]" };
  const base = { ref: "main", sha: "main-tip", repo };
  const head = { ref: "dependabot/npm_and_yarn/group", sha: "head-tip", repo };
  const pr = { number: 1, base, head, user, state: "open", draft: false, commits: 1, changed_files: 2 };
  const run = { path: ".github/workflows/ci.yml", event: "pull_request", conclusion: "success",
    head_repository: repo, head_branch: head.ref, head_sha: head.sha, pull_requests: [pr] };
  assert.ok(eligible(run, pr, repo.full_name, base.sha));
  assert.ok(!eligible(run, pr, repo.full_name, "new-base"));
  for (const change of [{ draft: true }, { user: { login: "someone" } }, { commits: 2 },
    { head: { ...head, sha: "changed" } }, { head: { ...head, repo: null } }]) {
    assert.ok(!eligible(run, { ...pr, ...change }, repo.full_name, base.sha));
  }
  const commit = { sha: head.sha, parents: [base], author: user, commit: { verification: { verified: true } },
    files: ["package.json", "pnpm-lock.yaml"].map(filename => ({ filename, status: "modified" })) };
  assert.ok(verifiedPatch(commit, base.sha, head.sha));
  commit.files[1].filename = "scripts/other.mjs";
  assert.ok(!verifiedPatch(commit, base.sha, head.sha));
});

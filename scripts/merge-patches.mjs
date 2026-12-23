import { readFile } from "node:fs/promises";
import { completeCI, patchLock, eligible, patchNames, verifiedPatch } from "./patch-policy.mjs";

const { GITHUB_TOKEN, GITHUB_REPOSITORY: repo, GITHUB_SHA: base, GITHUB_EVENT_PATH } = process.env;
const { workflow_run: run } = JSON.parse(await readFile(GITHUB_EVENT_PATH, "utf8"));

async function github(path, body) {
  const response = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
    method: body ? "PUT" : "GET",
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status}`);
  return response.json();
}

async function merge() {
  const number = run.pull_requests?.[0]?.number;
  if (!Number.isSafeInteger(number)) return "No associated PR";
  const path = `pulls/${number}`;
  const pr = await github(path);
  if (!eligible(run, pr, repo, base)) return "PR requires review or a fresh CI run";
  const sha = run.head_sha;
  const commit = await github(`commits/${sha}`);
  if (!verifiedPatch(commit, base, sha)) return "Unexpected commit provenance or files";

  const jobs = await github(`actions/runs/${run.id}/jobs`);
  if (!completeCI(jobs.jobs)) return "Incomplete CI";

  const manifest = await github(`contents/package.json?ref=${sha}`);
  const head = JSON.parse(Buffer.from(manifest.content, "base64").toString());
  const names = patchNames(JSON.parse(await readFile("package.json", "utf8")), head);
  if (!names.length) return "Not exclusively pinned patch upgrades";

  const lock = await github(`contents/pnpm-lock.yaml?ref=${sha}`);
  if (!patchLock(await readFile("pnpm-lock.yaml", "utf8"), Buffer.from(lock.content, "base64").toString())) {
    return "Lockfile requires review";
  }

  const current = await github(path);
  if (!eligible(run, current, repo, base) || current.mergeable_state !== "clean" ||
      (await github("git/ref/heads/main")).object.sha !== base) return "PR is blocked or outdated";
  const result = await github(`${path}/merge`, { sha, merge_method: "squash" });
  if (!result.merged) throw new Error("GitHub declined the merge");
  return `Merged PR #${number} (${names.length} patch updates)`;
}

console.log(await merge());
